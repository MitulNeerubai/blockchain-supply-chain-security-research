import { ethers } from 'ethers'
import deployment from '../deployment.json'
import { ZERO, nowSec } from './format'
import { cacheKeyPair, cidHash, deriveEncryptionKeyPair, importPublicKey, loadCachedPrivateKey, unwrapDEK, wrapDEK } from './crypto'

export const DEPLOYMENT = deployment
export const CHAIN_ID = deployment.chainId
export const RPC_URL = deployment.rpcUrl
export const IS_BESU = CHAIN_ID === 252501
export const CHAIN_NAME = IS_BESU ? 'TrustTrace Besu' : `Local chain ${CHAIN_ID}`
export const EXPLORER = IS_BESU ? 'https://explorer.didlab.org' : null

const C = deployment.contracts

/** Contract instances bound to a runner (signer for writes, provider for reads). */
export function getContracts(runner) {
  const out = {}
  for (const [k, v] of Object.entries(C)) {
    if (v.address === ethers.ZeroAddress) continue
    out[k] = new ethers.Contract(v.address, v.abi, runner)
  }
  return out
}

let _read
export function readProvider() {
  // cacheTimeout -1: never serve a cached read right after a transaction
  if (!_read) _read = new ethers.JsonRpcProvider(RPC_URL, CHAIN_ID, { staticNetwork: true, cacheTimeout: -1, batchMaxCount: 10 })
  return _read
}
export const reader = () => getContracts(readProvider())

// ── Wallet ──────────────────────────────────────────────────────────────────
export const hasWallet = () => typeof window !== 'undefined' && !!window.ethereum

async function ensureChain() {
  const hex = '0x' + CHAIN_ID.toString(16)
  const current = parseInt(await window.ethereum.request({ method: 'eth_chainId' }), 16)
  if (current === CHAIN_ID) return
  try {
    await window.ethereum.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: hex }] })
  } catch (e) {
    if (e?.code === 4902 || /unrecognized chain/i.test(e?.message || '')) {
      await window.ethereum.request({
        method: 'wallet_addEthereumChain',
        params: [{
          chainId: hex,
          chainName: IS_BESU ? 'besu' : CHAIN_NAME,
          rpcUrls: [RPC_URL],
          nativeCurrency: { name: 'TRUST', symbol: 'TRUST', decimals: 18 },
          ...(EXPLORER ? { blockExplorerUrls: [EXPLORER] } : {}),
        }],
      })
    } else if (e?.code === 4001) {
      throw new Error(`Please switch MetaMask to ${CHAIN_NAME} to continue.`)
    } else throw e
  }
}

/** Ask MetaMask for an account; `silent` only reuses an existing permission. */
export async function connectWallet({ silent = false } = {}) {
  if (!hasWallet()) throw new Error('MetaMask was not found. Install the MetaMask extension to continue.')
  const accounts = await window.ethereum.request({ method: silent ? 'eth_accounts' : 'eth_requestAccounts' })
  if (!accounts?.length) return null
  await ensureChain()
  const provider = new ethers.BrowserProvider(window.ethereum, 'any')
  const signer = await provider.getSigner()
  return { signer, address: await signer.getAddress() }
}

// ── Loaders ─────────────────────────────────────────────────────────────────
export async function loadDirectory() {
  const { did } = reader()
  const docs = await did.getAllDIDs()
  const map = new Map()
  for (const d of docs) {
    map.set(d.controller.toLowerCase(), {
      address: d.controller,
      did: d.did,
      role: d.role,
      company: d.companyName,
      createdAt: Number(d.createdAt),
      active: d.active,
      region: d.region || '',
    })
  }
  return map
}

export async function loadIdentity(address) {
  const { trust, did } = reader()
  const [rootGA, doc] = await Promise.all([trust.rootGA(), did.getDID(address)])
  const isRootGA = rootGA.toLowerCase() === address.toLowerCase()
  const registered = doc.did.length > 0
  return {
    rootGA,
    isRootGA,
    registered,
    role: isRootGA ? 'RootGA' : registered ? doc.role : null,
    company: isRootGA ? 'Root Governance Authority' : doc.companyName,
    did: doc.did,
    active: doc.active,
    createdAt: Number(doc.createdAt),
    region: doc.region || '',
  }
}

const CRED_STATE = ['none', 'active', 'revoked', 'expired', 'suspended']
export const credStateName = n => CRED_STATE[Number(n)] || 'none'

function credStatus(c, active) {
  if (c.revoked) return 'revoked'
  if (Number(c.expiresAt) < nowSec()) return 'expired'
  return active ? 'active' : 'suspended'
}

function normCred(c, active) {
  return {
    id: c.id,
    issuer: c.issuer,
    holder: c.holder,
    type: c.credType,
    issuedAt: Number(c.issuedAt),
    expiresAt: Number(c.expiresAt),
    revoked: c.revoked,
    revokedAt: Number(c.revokedAt),
    active,
    status: credStatus(c, active),
  }
}

export async function loadCredentials(ids) {
  const { cred } = reader()
  const unique = [...new Set(ids.map(String))]
  const rows = await batchCall(unique, async id => {
    const [c, active] = await Promise.all([cred.getCredential(id), cred.isCredentialActive(id)])
    return normCred(c, active)
  })
  return rows.sort((a, b) => b.issuedAt - a.issuedAt)
}

/** Keep only the newest credential per issuer→holder pair (the one that decides the relationship). */
export function latestPerPair(creds) {
  const m = new Map()
  for (const c of [...creds].sort((a, b) => b.issuedAt - a.issuedAt)) {
    const k = c.issuer.toLowerCase() + '>' + c.holder.toLowerCase()
    const cur = m.get(k)
    if (!cur || (c.active && !cur.active)) m.set(k, c)
  }
  return [...m.values()]
}

/** All licences this wallet holds - one per issuer (newest / live one). */
export async function loadMyLicences(address) {
  const { cred } = reader()
  const ids = await cred.getCredentialsByHolder(address)
  if (!ids.length) return []
  return latestPerPair(await loadCredentials(ids))
}

export async function loadIssuedBy(address) {
  const { cred } = reader()
  return loadCredentials(await cred.getCredentialsByIssuer(address))
}

/** Addresses currently applying to `issuer` for a licence (pull/apply flow). */
export async function loadRequestsFor(issuer) {
  return reader().cred.getRequests(issuer)
}

/** Public: every credential + LG authorisations - the whole trust network in 3 calls. */
export async function loadNetwork() {
  const { cred, trust } = reader()
  const [[list, active], rootGA, issuers] = await Promise.all([cred.getAllCredentials(), trust.rootGA(), trust.getIssuers()])
  const auth = await batchCall(issuers, a => Promise.all([trust.isAuthorizedIssuer(a), trust.authorizedAt(a)]))
  return {
    rootGA,
    creds: list.map((c, i) => normCred(c, active[i])),
    lg: Object.fromEntries(issuers.map((a, i) => [a.toLowerCase(), { authorized: auth[i][0], since: Number(auth[i][1]) }])),
  }
}

function normRecord(r) {
  return {
    from: r.from, to: r.to, timestamp: Number(r.timestamp),
    confirmed: r.confirmed, cancelled: r.cancelled, kind: Number(r.kind), note: r.note,
  }
}

function normProduct(p, last, parentId) {
  let packagingLevel = null
  try { const o = JSON.parse(p.ipfsCID); if (o?.pkg) packagingLevel = o.pkg } catch {}
  return {
    id: p.id.toString(),
    name: p.name,
    ipfsCID: p.ipfsCID,
    manufacturer: p.manufacturer,
    holder: p.currentHolder,
    pending: p.pendingRecipient === ZERO ? null : p.pendingRecipient,
    status: Number(p.status),
    createdAt: Number(p.createdAt),
    quantity: p.quantity.toString(),
    description: p.description,
    batchNumber: p.batchNumber,
    publicFields: Number(p.publicFields ?? 15),
    last: last && Number(last.timestamp) > 0 ? normRecord(last) : null,
    parent: parentId ? parentId.toString() : null,
    packagingLevel,
  }
}

const CHUNK = 10
async function batchCall(items, fn, size = 5) {
  const out = []
  for (let i = 0; i < items.length; i += size) {
    out.push(...await Promise.all(items.slice(i, i + size).map(fn)))
  }
  return out
}

export async function loadProducts(ids) {
  const unique = [...new Set(ids.map(i => i.toString()))]
  if (!unique.length) return []
  const { pt } = reader()
  if (!pt) return []
  const out = []
  for (let i = 0; i < unique.length; i += CHUNK) {
    const part = unique.slice(i, i + CHUNK)
    const [rows, lasts] = await Promise.all([pt.getProducts(part), pt.getLastRecords(part)])
    const parents = await batchCall(part, id => pt.getParent(id).catch(() => 0n))
    rows.forEach((p, j) => { if (p.id !== 0n) out.push(normProduct(p, lasts[j], parents[j])) })
  }
  return out.sort((a, b) => { const d = BigInt(b.id) - BigInt(a.id); return d > 0n ? 1 : d < 0n ? -1 : 0 })
}

/** Public: every product on the chain (no wallet). */
export async function loadAllProducts() {
  const { pt } = reader()
  if (!pt) return []
  const ids = await pt.getAllProductIds()
  if (!ids.length) return []
  return loadProducts(ids.map(id => id.toString()))
}

export async function loadProduct(id) {
  const { pt } = reader()
  if (!pt) throw new Error('V1 product tracking is not deployed on this chain.')
  const [p, h, parentId, childIds] = await Promise.all([
    pt.getProduct(id), pt.getTransferHistory(id),
    pt.getParent(id).catch(() => 0n),
    pt.getChildren(id).catch(() => []),
  ])
  const children = childIds.map(c => c.toString())
  const history = h.map(normRecord)
  return { ...normProduct(p, h[h.length - 1], parentId), history, children }
}

export async function loadProductLineage(id) {
  const { pt } = reader()
  const ids = []
  let cur = BigInt(id)
  while (cur !== 0n) { ids.push(cur); cur = await pt.getParent(cur).catch(() => 0n); if (ids.length > 50) break }
  return Promise.all(ids.map(async i => {
    const p = await pt.getProduct(i)
    let packagingLevel = null
    try { const o = JSON.parse(p.ipfsCID); if (o?.pkg) packagingLevel = o.pkg } catch {}
    return { id: i.toString(), name: p.name, quantity: p.quantity.toString(), holder: p.currentHolder, status: Number(p.status), packagingLevel }
  }))
}

export async function loadChildren(id) {
  const { pt } = reader()
  const childIds = await pt.getChildren(id).catch(() => [])
  if (!childIds.length) return []
  return loadProducts(childIds.map(c => c.toString()))
}

export async function loadAuditWithLineage(id) {
  const { pt, ta } = reader()
  if (!pt || !ta) throw new Error('V1 product tracking is not deployed on this chain.')
  let audit = await loadAudit(id)
  if (audit.verified) return { audit, inheritedFrom: null }
  let cur = BigInt(id)
  let depth = 0
  while (!audit.verified && depth < 20) {
    cur = await pt.getParent(cur).catch(() => 0n)
    if (cur === 0n) break
    audit = await loadAudit(cur.toString())
    depth++
  }
  return { audit, inheritedFrom: audit.verified && cur !== BigInt(id) ? cur.toString() : null }
}

export async function findParentPointer(product) {
  if (product.parent) {
    const { pt } = reader()
    let pid = BigInt(product.parent)
    for (let i = 0; i < 10 && pid !== 0n; i++) {
      const p = await pt.getProduct(pid)
      try {
        const ptr = JSON.parse(p.ipfsCID)
        if (ptr?.cid) return { cid: ptr.cid, iv: ptr.iv, sha: ptr.sha, v: ptr.v || 2 }
      } catch {}
      pid = await pt.getParent(pid).catch(() => 0n)
    }
  }
  return null
}

/** For each product: can it be called back right now, and why. */
export async function loadReclaimable(products) {
  const { pt } = reader()
  const rows = await batchCall(products, p => pt.reclaimable(p.id).then(([ok, reason]) => [p.id, { ok, reason }]).catch(() => [p.id, { ok: false, reason: '' }]))
  return Object.fromEntries(rows)
}

export async function loadAudit(id) {
  const { ta } = reader()
  const r = await ta.auditProduct(id)
  return {
    verified: r.verified,
    currentlyValid: r.currentlyValid,
    currentNote: r.currentNote,
    failReason: r.failReason,
    productName: r.productName,
    manufacturer: r.manufacturer,
    distributor: r.distributor,
    retailer: r.retailer,
    manufacturedAt: Number(r.manufacturedAt),
    shippedToDistributor: Number(r.shippedToDistributor),
    shippedToRetailer: Number(r.shippedToRetailer),
  }
}

export async function loadAuditLog(limit = 50) {
  const { audit } = reader()
  if (!audit) return []
  const total = Number(await audit.totalEntries())
  if (!total) return []
  const from = Math.max(0, total - limit)
  const rows = await audit.getEntries(from, total)
  return rows.map((e, i) => ({
    index: from + i,
    timestamp: Number(e.timestamp),
    actor: e.actor,
    action: e.action,
    details: e.details,
  })).reverse()
}

// ── KeyStore: hybrid encryption helpers ────────────────────────────────────

export async function getEncPubKey(address) {
  const raw = await reader().ks.getEncPubKey(address)
  if (!raw || raw === '0x') return null
  const bytes = ethers.getBytes(raw)
  return bytes.length === 65 ? bytes : null
}

export async function publishEncPubKey(signer, pubKeyBytes) {
  const { ks } = getContracts(signer)
  const tx = await ks.setEncPubKey(pubKeyBytes)
  await tx.wait()
}

/**
 * Get the ECDH private key: try localStorage cache first, fall back to
 * re-deriving from the wallet signature (one MetaMask popup).
 */
async function ensurePrivateKey(signer) {
  const address = await signer.getAddress()
  const cached = await loadCachedPrivateKey(address)
  if (cached) return cached

  const { privateKey, privJwk } = await deriveEncryptionKeyPair(signer)
  cacheKeyPair(address, privJwk)
  return privateKey
}

/**
 * Grant IPFS decryption access to `recipientAddress` for the record at `cid`.
 * The caller must already hold a wrapped key for this CID (they unwrap their own
 * DEK, then re-wrap it for the recipient).
 */
export async function grantIPFSAccess(signer, cid, recipientAddress) {
  const address = await signer.getAddress()
  const { ks } = getContracts(signer)
  const hash = cidHash(cid)

  const myWrapped = ethers.getBytes(await ks.getWrappedKey(hash, address))
  if (!myWrapped.length) throw new Error('You do not have a decryption key for this IPFS record.')

  const privKey = await ensurePrivateKey(signer)
  const dek = await unwrapDEK(myWrapped, privKey)

  const recipientPubRaw = await getEncPubKey(recipientAddress)
  if (!recipientPubRaw) throw new Error('Recipient has not set up encryption. They need to register with the latest app version.')

  const recipientPub = await importPublicKey(recipientPubRaw)
  const blob = await wrapDEK(dek, recipientPub)

  const tx = await ks.setWrappedKey(hash, recipientAddress, blob)
  await tx.wait()
}

/**
 * Store the caller's own wrapped DEK for a CID (used right after uploading).
 */
export async function storeOwnWrappedKey(signer, cid, dek) {
  const address = await signer.getAddress()

  const pubRaw = await getEncPubKey(address)
  if (!pubRaw) throw new Error('Encryption public key not found on-chain. Register first.')

  const pub = await importPublicKey(pubRaw)
  const blob = await wrapDEK(dek, pub)

  const { ks } = getContracts(signer)
  const tx = await ks.setWrappedKey(cidHash(cid), address, blob)
  await tx.wait()
}

/**
 * Fetch and unwrap the caller's DEK for a given CID.
 */
export async function loadMyDEK(signer, cid) {
  const address = await signer.getAddress()
  const hash = cidHash(cid)
  const raw = ethers.getBytes(await reader().ks.getWrappedKey(hash, address))
  if (!raw.length) return null

  const privKey = await ensurePrivateKey(signer)
  return unwrapDEK(raw, privKey)
}
