import { ethers } from 'ethers'
import { p256 } from '@noble/curves/p256'

// Hybrid encryption utilities (ECDH P-256 + AES-256-GCM)
//
// Each participant's ECDH keypair is DERIVED from their wallet signature on a
// fixed message.  Same wallet = same signature = same keypair, on any computer.
// Nothing is stored - the private key is re-derived whenever it is needed.
//
// A shared IPFS record is encrypted with a random AES-256 "data encryption
// key" (DEK).  The DEK is then wrapped (encrypted) separately for each
// authorized participant using ECDH key agreement, so any of them can unwrap
// it and decrypt the record without sharing private keys or storing secrets.

const CURVE = { name: 'ECDH', namedCurve: 'P-256' }
const KEY_MSG = address => `DIDLab Encryption Key\nAddress:${address}`
const CACHE_PREFIX = 'enc_'

// ── Deterministic keypair from wallet signature ───────────────────────────

function toB64Url(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/**
 * Derive a P-256 ECDH keypair from the connected wallet.
 * The user signs a fixed message; the keccak256 of that signature becomes the
 * private key scalar.  The public key is computed on the P-256 curve via
 * @noble/curves (already a dependency of ethers).
 */
export async function deriveEncryptionKeyPair(signer) {
  const address = ethers.getAddress(await signer.getAddress())
  const sig = await signer.signMessage(KEY_MSG(address))
  const seed = ethers.getBytes(ethers.keccak256(ethers.getBytes(sig)))

  const pubRaw = p256.getPublicKey(seed, false)
  const x = pubRaw.slice(1, 33)
  const y = pubRaw.slice(33, 65)

  const privJwk = { kty: 'EC', crv: 'P-256', d: toB64Url(seed), x: toB64Url(x), y: toB64Url(y) }
  const pubJwk = { kty: 'EC', crv: 'P-256', x: privJwk.x, y: privJwk.y }
  const privateKey = await crypto.subtle.importKey('jwk', privJwk, CURVE, false, ['deriveKey'])
  const publicKey = await crypto.subtle.importKey('jwk', pubJwk, CURVE, true, [])

  return { privateKey, publicKey, privJwk }
}

export async function exportPublicKey(keyPair) {
  return new Uint8Array(await crypto.subtle.exportKey('raw', keyPair.publicKey))
}

export async function importPublicKey(raw) {
  return crypto.subtle.importKey('raw', raw, CURVE, true, [])
}

// ── Session cache (avoids repeated MetaMask signing popups) ───────────────

function cacheKey(address) {
  return CACHE_PREFIX + address.toLowerCase()
}

export function cacheKeyPair(address, privateJwk) {
  try { localStorage.setItem(cacheKey(address), JSON.stringify(privateJwk)) } catch {}
}

export async function loadCachedPrivateKey(address) {
  const raw = localStorage.getItem(cacheKey(address))
  if (!raw) return null
  try {
    return await crypto.subtle.importKey('jwk', JSON.parse(raw), CURVE, false, ['deriveKey'])
  } catch { return null }
}

export function hasCachedKey(address) {
  return !!localStorage.getItem(cacheKey(address))
}

// ── Random DEK generation ─────────────────────────────────────────────────

export async function generateDEK() {
  return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt'])
}

export async function exportDEK(dek) {
  return new Uint8Array(await crypto.subtle.exportKey('raw', dek))
}

async function importDEK(raw) {
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt'])
}

// ── AES-GCM encrypt / decrypt (the data itself) ──────────────────────────

export async function encryptData(dek, plainBytes) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, dek, plainBytes))
  return { ciphertext: ct, iv }
}

export async function decryptData(dek, ciphertext, iv) {
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, dek, ciphertext))
}

// ── ECDH key wrapping (wrap DEK for a recipient) ─────────────────────────
//
// For each recipient we generate an ephemeral ECDH keypair, derive a shared
// AES-256-GCM key from (ephemeral private + recipient public), and use it
// to encrypt the raw DEK bytes.  The blob stored on-chain is:
//   65 bytes  ephemeral public key (uncompressed P-256)
//   12 bytes  IV
//    N bytes  AES-GCM ciphertext of the 32-byte DEK (32 + 16 tag = 48)
// Total: 125 bytes.

export async function wrapDEK(dek, recipientPubKey) {
  const ephemeral = await crypto.subtle.generateKey(CURVE, true, ['deriveKey'])
  const ephPub = new Uint8Array(await crypto.subtle.exportKey('raw', ephemeral.publicKey))

  const shared = await crypto.subtle.deriveKey(
    { name: 'ECDH', public: recipientPubKey },
    ephemeral.privateKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt'],
  )

  const iv = crypto.getRandomValues(new Uint8Array(12))
  const dekRaw = await exportDEK(dek)
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, shared, dekRaw))

  const blob = new Uint8Array(65 + 12 + ct.length)
  blob.set(ephPub, 0)
  blob.set(iv, 65)
  blob.set(ct, 65 + 12)
  return blob
}

export async function unwrapDEK(blob, recipientPrivateKey) {
  const ephPub = await importPublicKey(blob.slice(0, 65))
  const iv = blob.slice(65, 65 + 12)
  const ct = blob.slice(65 + 12)

  const shared = await crypto.subtle.deriveKey(
    { name: 'ECDH', public: ephPub },
    recipientPrivateKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['decrypt'],
  )

  const dekRaw = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, shared, ct)
  return importDEK(dekRaw)
}

// ── Helpers ───────────────────────────────────────────────────────────────

export function cidHash(cid) {
  return ethers.keccak256(ethers.toUtf8Bytes(cid))
}
