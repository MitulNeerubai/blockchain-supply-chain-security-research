import { StandardMerkleTree } from '@openzeppelin/merkle-tree'

export const LEVEL_PALLET = 0
export const LEVEL_CASE = 1
export const LEVEL_BOX = 2
export const LEVEL_UNIT = 3
const LEAF_TYPES = ['uint8', 'bytes32', 'bytes32']
const ZERO_BYTES32 = '0x' + '0'.repeat(64)
const LEVEL_LABEL = { 0: 'Pallet', 1: 'Case', 2: 'Box', 3: 'Unit' }
export const levelLabel = l => LEVEL_LABEL[l] || `Level ${l}`

function hexToBytes(hex) {
  const h = hex.startsWith('0x') ? hex.slice(2) : hex
  const bytes = new Uint8Array(h.length / 2)
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(h.substr(i * 2, 2), 16)
  return bytes
}

function bytesToHex(bytes) {
  return '0x' + Array.from(bytes).map(b => b.toString(16).padStart(2, '0')).join('')
}

async function hmacSHA256(keyBytes, dataBytes) {
  const cryptoKey = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, dataBytes)
  return new Uint8Array(sig)
}

async function derivePalletKey(mfSecret, palletSerial) {
  const keyBytes = hexToBytes(mfSecret)
  const data = new TextEncoder().encode(String(palletSerial))
  return hmacSHA256(keyBytes, data)
}

async function hmacId(palletKey, parentId, serial) {
  const parentBuf = hexToBytes(parentId)
  const serialBuf = new TextEncoder().encode(String(serial))
  const data = new Uint8Array(parentBuf.length + serialBuf.length)
  data.set(parentBuf)
  data.set(serialBuf, parentBuf.length)
  const result = await hmacSHA256(palletKey, data)
  return bytesToHex(result)
}

export function generateMfSecret() {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return bytesToHex(bytes).slice(2)
}

export async function buildPallet(mfSecret, palletSerial, structure, productName, batchNumber) {
  const { numCases, numBoxes, numUnits } = structure
  const palletKey = await derivePalletKey(mfSecret, palletSerial)
  const palletId = await hmacId(palletKey, ZERO_BYTES32, 0)

  const cases = [], boxes = [], units = [], leaves = []
  leaves.push([LEVEL_PALLET, palletId, ZERO_BYTES32])

  for (let c = 1; c <= numCases; c++) {
    const caseId = await hmacId(palletKey, palletId, c)
    cases.push({ id: caseId, parentId: palletId, serial: c, level: LEVEL_CASE })
    leaves.push([LEVEL_CASE, caseId, palletId])

    for (let b = 1; b <= numBoxes; b++) {
      const boxId = await hmacId(palletKey, caseId, b)
      boxes.push({ id: boxId, parentId: caseId, serial: b, level: LEVEL_BOX, caseId })
      leaves.push([LEVEL_BOX, boxId, caseId])

      for (let u = 1; u <= numUnits; u++) {
        const unitId = await hmacId(palletKey, boxId, u)
        units.push({ id: unitId, parentId: boxId, serial: u, level: LEVEL_UNIT, boxId, caseId })
        leaves.push([LEVEL_UNIT, unitId, boxId])
      }
    }
  }

  const tree = StandardMerkleTree.of(leaves, LEAF_TYPES)
  const idToIndex = {}
  for (const [i, v] of tree.entries()) idToIndex[v[1]] = i

  return {
    palletId, palletKey: bytesToHex(palletKey).slice(2), merkleRoot: tree.root,
    productName, batchNumber,
    numCases, numBoxes: numCases * numBoxes, numUnits: numCases * numBoxes * numUnits,
    cases, boxes, units, leaves, tree, idToIndex,
  }
}

export function getProof(pallet, itemId) {
  const idx = pallet.idToIndex[itemId]
  if (idx === undefined) throw new Error(`Item ${itemId} not found in pallet`)
  const proof = pallet.tree.getProof(idx)
  const leaf = pallet.leaves[idx]
  return { proof, leaf, level: leaf[0], id: leaf[1], parentId: leaf[2] }
}

export function getMultiProof(pallet, itemIds) {
  const indices = itemIds.map(id => {
    const idx = pallet.idToIndex[id]
    if (idx === undefined) throw new Error(`Item ${id} not found in pallet`)
    return idx
  })
  const mp = pallet.tree.getMultiProof(indices)
  const levels = mp.leaves.map(l => l[0])
  const orderedIds = mp.leaves.map(l => l[1])
  const parentIds = mp.leaves.map(l => l[2])
  const items = orderedIds.map((id, i) => ({ itemId: id, level: levels[i], parentId: parentIds[i] }))
  return { proof: mp.proof, proofFlags: mp.proofFlags, leaves: mp.leaves, items }
}

export function serializePallet(pallet) {
  const out = {
    palletId: pallet.palletId, merkleRoot: pallet.merkleRoot,
    productName: pallet.productName, batchNumber: pallet.batchNumber,
    numCases: pallet.numCases, numBoxes: pallet.numBoxes, numUnits: pallet.numUnits,
    treeDump: pallet.tree.dump(),
    cases: pallet.cases.map(c => ({ id: c.id, parentId: c.parentId })),
    boxes: pallet.boxes.map(b => ({ id: b.id, parentId: b.parentId, caseId: b.caseId })),
    units: pallet.units.map(u => ({ id: u.id, parentId: u.parentId, boxId: u.boxId, caseId: u.caseId })),
  }
  if (pallet.productDetails) out.productDetails = pallet.productDetails
  return out
}

export function deserializePallet(record) {
  const tree = StandardMerkleTree.load(record.treeDump)
  const idToIndex = {}, leaves = []
  for (const [i, v] of tree.entries()) { idToIndex[v[1]] = i; leaves[i] = v }
  return { ...record, tree, leaves, idToIndex }
}
