/**
 * merkle-utils.cjs - Off-chain HMAC ID generation + Merkle tree construction
 *
 * Implements the professor's TTS v2 design:
 *   - HMAC(MF_secret, parent || serial) for unpredictable IDs
 *   - Per-pallet derived key so one leak doesn't expose everything
 *   - StandardMerkleTree (double-hashed leaves, sorted-pair hashing)
 *   - Leaf encoding: (uint8 level, bytes32 id, bytes32 parentId)
 *   - Nested loops (cases inside pallets, boxes inside cases, etc.)
 *
 * Usage:
 *   const { buildPallet, getProof, getMultiProof, verifyProof } = require("./merkle-utils.cjs");
 *   const pallet = buildPallet(mfSecret, palletSerial, { numCases: 10, numBoxes: 10, numUnits: 10 }, "Beef Pallet", "BP-001");
 *   const unitProof = getProof(pallet, pallet.units[0].id);
 */

const crypto = require("crypto");
const { StandardMerkleTree } = require("@openzeppelin/merkle-tree");

const LEVEL_PALLET = 0;
const LEVEL_CASE   = 1;
const LEVEL_BOX    = 2;
const LEVEL_UNIT   = 3;

const LEAF_TYPES = ["uint8", "bytes32", "bytes32"];

const ZERO_BYTES32 = "0x" + "0".repeat(64);

// ── HMAC key derivation and ID generation ───────────────────────────────

/**
 * Derive a per-pallet key from the manufacturer's master secret.
 * palletKey = HMAC-SHA256(mfSecret, palletSerial)
 * Professor: "per-pallet derived key so one leak doesn't expose everything"
 */
function derivePalletKey(mfSecret, palletSerial) {
  const key = typeof mfSecret === "string" ? Buffer.from(mfSecret, "hex") : mfSecret;
  return crypto.createHmac("sha256", key)
    .update(Buffer.from(String(palletSerial)))
    .digest();
}

/**
 * Generate an unpredictable ID using HMAC.
 * id = HMAC-SHA256(palletKey, parentId || serial)
 * Professor: "replace h(parent || serial) with HMAC(MF_secret, parent || serial)"
 * Returns a 0x-prefixed bytes32 hex string.
 */
function hmacId(palletKey, parentId, serial) {
  const key = typeof palletKey === "string" ? Buffer.from(palletKey, "hex") : palletKey;
  const parentBuf = Buffer.from(parentId.replace("0x", ""), "hex");
  const serialBuf = Buffer.from(String(serial));
  const data = Buffer.concat([parentBuf, serialBuf]);
  return "0x" + crypto.createHmac("sha256", key).update(data).digest("hex");
}

// ── Pallet hierarchy builder ────────────────────────────────────────────

/**
 * Build an entire pallet hierarchy with HMAC IDs and a Merkle tree.
 *
 * @param {string|Buffer} mfSecret - Manufacturer's master secret (hex string or Buffer)
 * @param {number}         palletSerial - Sequential pallet serial number
 * @param {object}         structure - { numCases, numBoxes (per case), numUnits (per box) }
 * @param {string}         productName - Human-readable product name
 * @param {string}         batchNumber - Batch identifier
 * @returns {object} Full pallet data: ids, tree, proofs, metadata
 */
function buildPallet(mfSecret, palletSerial, structure, productName, batchNumber) {
  const { numCases, numBoxes, numUnits } = structure;
  const palletKey = derivePalletKey(mfSecret, palletSerial);

  const palletId = hmacId(palletKey, ZERO_BYTES32, 0);

  const cases = [];
  const boxes = [];
  const units = [];

  // Leaves: [level, id, parentId]
  const leaves = [];

  // Pallet leaf
  leaves.push([LEVEL_PALLET, palletId, ZERO_BYTES32]);

  // Nested loops (professor item 6): cases inside pallet, boxes inside cases, units inside boxes
  for (let c = 1; c <= numCases; c++) {
    const caseId = hmacId(palletKey, palletId, c);
    cases.push({ id: caseId, parentId: palletId, serial: c, level: LEVEL_CASE });
    leaves.push([LEVEL_CASE, caseId, palletId]);

    for (let b = 1; b <= numBoxes; b++) {
      const boxId = hmacId(palletKey, caseId, b);
      boxes.push({ id: boxId, parentId: caseId, serial: b, level: LEVEL_BOX, caseId });
      leaves.push([LEVEL_BOX, boxId, caseId]);

      for (let u = 1; u <= numUnits; u++) {
        const unitId = hmacId(palletKey, boxId, u);
        units.push({ id: unitId, parentId: boxId, serial: u, level: LEVEL_UNIT, boxId, caseId });
        leaves.push([LEVEL_UNIT, unitId, boxId]);
      }
    }
  }

  // Build the Merkle tree using OpenZeppelin StandardMerkleTree
  const tree = StandardMerkleTree.of(leaves, LEAF_TYPES);

  // Build a lookup from id to leaf index for fast proof retrieval
  const idToIndex = {};
  for (const [i, v] of tree.entries()) {
    idToIndex[v[1]] = i;
  }

  return {
    palletId,
    palletKey: palletKey.toString("hex"),
    merkleRoot: tree.root,
    productName,
    batchNumber,
    numCases,
    numBoxes:  numCases * numBoxes,
    numUnits:  numCases * numBoxes * numUnits,
    cases,
    boxes,
    units,
    leaves,
    tree,
    idToIndex,
  };
}

// ── Proof retrieval ─────────────────────────────────────────────────────

/**
 * Get a single-item Merkle proof for the given item ID.
 * @param {object} pallet - Return value of buildPallet
 * @param {string} itemId - 0x-prefixed bytes32 hex
 * @returns {{ proof: string[], leaf: [number, string, string], level: number, parentId: string }}
 */
function getProof(pallet, itemId) {
  const idx = pallet.idToIndex[itemId];
  if (idx === undefined) throw new Error(`Item ${itemId} not found in pallet`);
  const proof = pallet.tree.getProof(idx);
  const leaf = pallet.leaves[idx];
  return { proof, leaf, level: leaf[0], id: leaf[1], parentId: leaf[2] };
}

/**
 * Get a multi-proof for several items at once (for batchTransfer).
 * Returns the proof, proofFlags, and the leaf data in tree order.
 * @param {object}   pallet - Return value of buildPallet
 * @param {string[]} itemIds - Array of 0x-prefixed bytes32 hex IDs
 * @returns {{ proof: string[], proofFlags: boolean[], leaves: Array, itemIds: string[], levels: number[], parentIds: string[] }}
 */
function getMultiProof(pallet, itemIds) {
  const indices = itemIds.map(id => {
    const idx = pallet.idToIndex[id];
    if (idx === undefined) throw new Error(`Item ${id} not found in pallet`);
    return idx;
  });

  const mp = pallet.tree.getMultiProof(indices);

  // Extract the structured data in the order the multi-proof expects
  const orderedLeaves = mp.leaves.map(l => l);
  const levels = orderedLeaves.map(l => l[0]);
  const orderedIds = orderedLeaves.map(l => l[1]);
  const parentIds = orderedLeaves.map(l => l[2]);

  const items = orderedIds.map((id, i) => ({
    itemId: id,
    level: levels[i],
    parentId: parentIds[i],
  }));

  return {
    proof: mp.proof,
    proofFlags: mp.proofFlags,
    leaves: orderedLeaves,
    itemIds: orderedIds,
    levels,
    parentIds,
    items,
  };
}

/**
 * Verify a proof off-chain (for testing / debugging).
 * @param {object} pallet - Return value of buildPallet
 * @param {string} itemId - Item to verify
 * @returns {boolean}
 */
function verifyProof(pallet, itemId) {
  const idx = pallet.idToIndex[itemId];
  if (idx === undefined) return false;
  const proof = pallet.tree.getProof(idx);
  return StandardMerkleTree.verify(pallet.merkleRoot, LEAF_TYPES, pallet.leaves[idx], proof);
}

// ── Serialization (for IPFS upload) ─────────────────────────────────────

/**
 * Serialize the pallet data for IPFS storage. Excludes the tree object
 * (which can be rebuilt), keeps everything the verifier app needs.
 * @param {object} pallet - Return value of buildPallet
 * @returns {object} JSON-serializable pallet record
 */
function serializeForIPFS(pallet) {
  return {
    palletId:    pallet.palletId,
    merkleRoot:  pallet.merkleRoot,
    productName: pallet.productName,
    batchNumber: pallet.batchNumber,
    numCases:    pallet.numCases,
    numBoxes:    pallet.numBoxes,
    numUnits:    pallet.numUnits,
    treeDump:    pallet.tree.dump(),
    cases: pallet.cases.map(c => ({ id: c.id, parentId: c.parentId })),
    boxes: pallet.boxes.map(b => ({ id: b.id, parentId: b.parentId, caseId: b.caseId })),
    units: pallet.units.map(u => ({ id: u.id, parentId: u.parentId, boxId: u.boxId, caseId: u.caseId })),
  };
}

/**
 * Restore a pallet from an IPFS record (re-hydrate the tree for proofs).
 * @param {object} record - Return value of serializeForIPFS
 * @returns {object} Pallet with working tree and proof methods
 */
function deserializeFromIPFS(record) {
  const tree = StandardMerkleTree.load(record.treeDump);

  const idToIndex = {};
  const leaves = [];
  for (const [i, v] of tree.entries()) {
    idToIndex[v[1]] = i;
    leaves[i] = v;
  }

  return {
    palletId:    record.palletId,
    merkleRoot:  record.merkleRoot,
    productName: record.productName,
    batchNumber: record.batchNumber,
    numCases:    record.numCases,
    numBoxes:    record.numBoxes,
    numUnits:    record.numUnits,
    cases:       record.cases,
    boxes:       record.boxes,
    units:       record.units,
    tree,
    leaves,
    idToIndex,
  };
}

// ── Key management helpers ──────────────────────────────────────────────

/**
 * Generate a random 256-bit manufacturer secret.
 * In production this would be stored in a KMS/HSM.
 */
function generateMfSecret() {
  return crypto.randomBytes(32).toString("hex");
}

/**
 * Rotate a manufacturer secret: re-derive pallet keys for existing pallets
 * is NOT possible (by design). Rotation means: new pallets use the new
 * secret, old pallets keep working with their already-committed roots.
 * This function just generates a new secret; the caller stores it.
 */
function rotateMfSecret() {
  return generateMfSecret();
}

module.exports = {
  LEVEL_PALLET,
  LEVEL_CASE,
  LEVEL_BOX,
  LEVEL_UNIT,
  LEAF_TYPES,
  ZERO_BYTES32,
  derivePalletKey,
  hmacId,
  buildPallet,
  getProof,
  getMultiProof,
  verifyProof,
  serializeForIPFS,
  deserializeFromIPFS,
  generateMfSecret,
  rotateMfSecret,
};
