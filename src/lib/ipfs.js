import { ethers } from 'ethers'

// DIDLab Secure IPFS
// Encrypt locally, authorize publication, upload ciphertext,
// and recover the original file using the same wallet.

const UPLOAD_URL =
  'https://blockchain.didlab.org/api/ipfs/add'

export const IPFS_GATEWAY =
  'https://gateway.didlab.org/ipfs/'

const MAX_FILE_SIZE = 25 * 1024 * 1024
const SIGNATURE_TTL = 300

function authMessage(address, timestamp) {
  return `Authorize DIDLab IPFS upload\nAddress:${address}\nTimestamp:${timestamp}`
}

function publishMessage(address, timestamp, sha256, size) {
  return `Authorize DIDLab IPFS publish\nAddress:${address}\nTimestamp:${timestamp}\nSHA256:${sha256}\nSize:${size}`
}

async function deriveKey(signature, usages) {
  const keyBytes = ethers.getBytes(
    ethers.keccak256(ethers.getBytes(signature))
  )
  return crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, usages)
}

function toHex(buf) {
  return [...new Uint8Array(buf)]
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
}

const toB64 = bytes =>
  btoa(String.fromCharCode(...bytes))

const fromB64 = s =>
  Uint8Array.from(atob(s), c => c.charCodeAt(0))

/**
 * Encrypt and upload a file to DIDLab IPFS.
 * @param signer  ethers signer from MetaMask
 * @param bytes   Uint8Array containing the original file
 * @returns Recovery metadata
 */
export async function uploadEncrypted(signer, bytes) {
  if (
    !(bytes instanceof Uint8Array) ||
    bytes.length === 0 ||
    bytes.length > MAX_FILE_SIZE
  ) {
    throw new Error('Select a nonempty file of at most 25 MiB.')
  }

  const address = ethers.getAddress(await signer.getAddress())

  // Signature 1 - encryption authorization (never sent to server)
  const timestamp = Math.floor(Date.now() / 1000)
  const encryptionSignature = await signer.signMessage(
    authMessage(address, timestamp)
  )

  const key = await deriveKey(encryptionSignature, ['encrypt'])
  const iv = crypto.getRandomValues(new Uint8Array(12))

  const enc = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, bytes)
  )

  const sha256 = toHex(await crypto.subtle.digest('SHA-256', enc))

  // Signature 2 - publishing authorization (sent to server)
  const publishTimestamp = Math.floor(Date.now() / 1000)
  const publishSignature = await signer.signMessage(
    publishMessage(address, publishTimestamp, sha256, enc.byteLength)
  )

  if (Math.floor(Date.now() / 1000) - publishTimestamp > SIGNATURE_TTL) {
    throw new Error('Publishing authorization expired. Please authorize again.')
  }

  const form = new FormData()
  form.append(
    'file',
    new Blob([enc], { type: 'application/octet-stream' }),
    `didlab-${crypto.randomUUID()}.bin`
  )
  form.append('pin', 'true')
  form.append('wrapWithDirectory', 'false')
  form.append('address', address)
  form.append('timestamp', String(publishTimestamp))
  form.append('signature', publishSignature)
  form.append('sha256', sha256)
  form.append('sizeBytes', String(bytes.length))

  const res = await fetch(UPLOAD_URL, {
    method: 'POST',
    body: form,
    credentials: 'omit'
  })

  if (!res.ok) {
    const error = await res.text().catch(() => '')
    throw new Error(`IPFS upload failed (${res.status}): ${error}`)
  }

  const data = await res.json()
  const cid = data.cid || data.Hash || data.hash || data.CID
  if (!cid) {
    throw new Error('IPFS upload returned no CID: ' + JSON.stringify(data))
  }

  return {
    cid,
    iv: toB64(iv),
    timestamp,
    address,
    ciphertextSha256: sha256
  }
}

/** Encrypt and upload a JavaScript object as JSON. */
export async function uploadJSON(signer, obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj))
  return uploadEncrypted(signer, bytes)
}

/**
 * Retrieve encrypted content and decrypt locally.
 * Requires the original encryption wallet, CID, IV, and encryption timestamp.
 */
export async function fetchDecrypted(signer, { cid, iv, timestamp, address, ciphertextSha256 }) {
  const connectedAddress = await signer.getAddress()

  if (
    address &&
    ethers.getAddress(address) !== ethers.getAddress(connectedAddress)
  ) {
    throw new Error('Connect the wallet originally used to encrypt this file.')
  }

  const encryptionAddress = address || connectedAddress

  const res = await fetch(IPFS_GATEWAY + cid)
  if (!res.ok) {
    throw new Error(`Gateway fetch failed (${res.status})`)
  }

  const enc = new Uint8Array(await res.arrayBuffer())

  if (ciphertextSha256) {
    const actualSha256 = toHex(await crypto.subtle.digest('SHA-256', enc))
    if (actualSha256 !== ciphertextSha256.toLowerCase()) {
      throw new Error('Ciphertext SHA-256 mismatch.')
    }
  }

  const signature = await signer.signMessage(
    authMessage(encryptionAddress, timestamp)
  )
  const key = await deriveKey(signature, ['decrypt'])

  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromB64(iv) },
    key,
    enc
  )

  return new Uint8Array(plain)
}

/** Retrieve encrypted JSON and return the parsed object. */
export async function fetchDecryptedJSON(signer, ref) {
  const bytes = await fetchDecrypted(signer, ref)
  return JSON.parse(new TextDecoder().decode(bytes))
}
