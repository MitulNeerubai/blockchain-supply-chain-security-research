# TTS v2 Design Note - Items 1-4

**Author:** Mitul Neerubai
**Date:** December 7, 2026
**Ref:** Professor Hasan's email (Dec 6, 2026) - TTS v2 improvements for follow-up paper

---

## Overview

The current v1 contract (ProductTransfer.sol) writes every product and every split child as a full on-chain record (ERC-721 token + Product struct). Algorithm 2's per-unit registry loop makes pallet-scale operations impractical under Besu's 4.7M gas-per-block limit.

TTS v2 moves the packaging hierarchy off-chain and replaces per-unit on-chain writes with:

- One **Merkle commitment** per pallet (item 1)
- **Lazy registration** at transfer time only (item 2)
- **Proof-based verification** via Merkle proofs (item 3)
- **HMAC-based unpredictable IDs** (item 4)

---

## Item 1: Merkle Commitment

### Current (v1)
The MF calls `createProduct()` on-chain for each top-level product, then `splitProduct()` for each child. Each call writes a full `Custody.Product` struct to storage and mints an ERC-721 token. For 1 pallet with 10 cases, 100 boxes, and 10,000 units, that is 10,111 on-chain transactions.

### Proposed (v2)

**Off-chain (MF's application layer):**
1. MF generates the full ID hierarchy off-chain using Algorithm 1 (nested loops - item 6):
   - Pallet ID: `idP`
   - Case IDs: `idC_i` for i = 1..nC
   - Box IDs: `idB_ij` for j = 1..nB per case
   - Unit IDs: `idU_ijk` for k = 1..nU per box
2. Each ID is computed via HMAC (item 4 below).
3. MF builds a Merkle tree over the full hierarchy. Leaf nodes are the unit IDs (hashed). Internal nodes follow the packaging structure:
   - Level 0 (leaves): `H(idU_ijk)`
   - Level 1: each box node = `H(idB_ij || H(idU_ij1) || H(idU_ij2) || ...)`
   - Level 2: each case node = `H(idC_i || boxNode_i1 || boxNode_i2 || ...)`
   - Level 3 (root): `H(idP || caseNode_1 || caseNode_2 || ...)`
4. MF stores the full tree and all IDs in its off-chain database (Section 5.2 of the paper).
5. MF prints QR labels for every item at the packing line.

**On-chain (one transaction per pallet):**
```solidity
struct PalletCommitment {
    bytes32 palletId;       // idP
    bytes32 merkleRoot;     // root of the packaging Merkle tree
    uint16  numCases;       // nC
    uint16  numBoxes;       // nB per case
    uint16  numUnits;       // nU per box
    address manufacturer;   // DID_MF
    uint256 committedAt;    // timestamp
}

// One call, one transaction:
function commitPallet(
    bytes32 palletId,
    bytes32 merkleRoot,
    uint16 nC, uint16 nB, uint16 nU
) external;
```

**Gas comparison:**
- v1: ~10,111 transactions for 1 pallet (10 cases x 10 boxes x 100 units)
- v2: 1 transaction for the same pallet

---

## Item 2: Lazy Registration

### Current (v1)
Algorithm 2 (lines 11-15) writes one registry entry per unit on every pallet sale. When MF sells a pallet to DS, every unit inside gets a storage write. This is the main gas bottleneck.

### Proposed (v2)
On-chain writes happen only when an item is physically transferred:

| Event | What goes on-chain |
|---|---|
| MF produces pallet | `commitPallet()` - Merkle root + counts (item 1) |
| MF transfers pallet to DS | `transferPallet(palletId, DS_address)` - ownership change |
| DS opens a case, transfers to RT | `transferItem(caseId, RT_address, merkleProof)` - first on-chain appearance of this case ID |
| RT receives and verifies a unit | Verification only (item 3) - no new storage write needed |

**Key rule:** An item's first on-chain write is its first transfer, not its creation. The Merkle commitment proves it existed from production time.

```solidity
// Transfer at any packaging level:
function transferItem(
    bytes32 itemId,
    address recipient,
    bytes32[] calldata merkleProof,
    bytes32 palletId                    // which commitment it belongs to
) external;
```

The contract verifies the Merkle proof against the stored root before accepting the transfer. This replaces the per-unit loop entirely.

---

## Item 3: Proof-Based Verification

### Current (v1)
Verification looks up the product directly on-chain via `getProduct(productId)`. Every item must exist in storage to be verified.

### Proposed (v2)
Verification uses Merkle proofs - no on-chain storage needed for the item being verified.

**Verification flow (Algorithm 4 replacement):**

1. **Input:** A unit's QR code contains: `unitId`, `palletId`, position in hierarchy (case index, box index, unit index).
2. **MF provides** (via off-chain API or encoded in QR): the Merkle proof (sibling hashes from the unit's leaf up to the root).
3. **Verifier computes** the root from the proof and the unit's hash.
4. **On-chain check:** Compare computed root against `commitments[palletId].merkleRoot`.
5. **Ownership resolution:** Walk up the chain:
   - Unit belongs to box (from hierarchy position)
   - Box belongs to case
   - Case belongs to pallet
   - Check on-chain: who currently owns the pallet? Has the case been transferred to a DS? Has a sub-unit been transferred to an RT?

```solidity
function verifyItem(
    bytes32 itemId,
    bytes32 palletId,
    bytes32[] calldata merkleProof
) external view returns (
    bool valid,              // proof checks out against committed root
    address currentOwner,    // resolved from transfer records
    address manufacturer     // DID_MF from the commitment
);
```

**What the proof guarantees:**
- The item was part of the original hierarchy the MF committed at production time.
- The MF cannot add items after commitment (the root is immutable on-chain).
- A counterfeiter cannot produce a valid proof without knowing the MF's secret (item 4) and the full tree.

---

## Item 4: Unpredictable IDs (HMAC)

### Current (v1)
IDs use a plain hash:
```solidity
// ProductTransfer.sol lines 341-347
function _hashId(address company, uint256 serial) internal pure returns (uint256) {
    return uint256(keccak256(abi.encodePacked(company, serial)));
}
function _hashId(uint256 parentId, uint256 serial) internal pure returns (uint256) {
    return uint256(keccak256(abi.encodePacked(parentId, serial)));
}
```

**Problem:** If an attacker knows the manufacturer's address and that serials are sequential (1, 2, 3...), they can compute every child ID: `keccak256(palletId || 1)` gives case 1, `keccak256(caseId || 1)` gives box 1, and so on. This allows cloning labels with valid-looking IDs.

### Proposed (v2)
Replace with HMAC using a manufacturer-held secret:

```
idP     = HMAC(MF_secret, MF_address || serial)
idC_i   = HMAC(MF_secret, idP || i)
idB_ij  = HMAC(MF_secret, idC_i || j)
idU_ijk = HMAC(MF_secret, idB_ij || k)
```

**Off-chain** (MF's application layer):
- MF generates a secret key (`MF_secret`) at registration time, stored securely off-chain.
- All ID generation uses `HMAC-SHA256(MF_secret, parent || serial)`.
- The secret never goes on-chain and is never shared.

**On-chain:**
- The contract stores only the Merkle root (which commits to the HMAC-generated IDs).
- Verification checks the proof against the root - it does not need to know the secret.
- The HMAC output is the leaf value; the contract only sees the hash of it.

**What this prevents:**
- An attacker cannot derive valid child IDs without `MF_secret`.
- Even knowing `idP` (from a pallet label), the attacker cannot compute `idC_1` without the secret.
- Sequential serials are no longer a vulnerability because HMAC makes the output unpredictable.

**Key management:**
- Each MF holds its own secret.
- If a secret is compromised, only that MF's future products are affected. Past commitments remain valid (roots already on-chain).
- Secret rotation: MF generates a new secret for new production runs. Old secret retained for verification of existing products.

---

## How Items 1-4 Work Together

```
MF Production Line:
  1. Generate all IDs with HMAC(MF_secret, ...) .............. [Item 4]
  2. Build Merkle tree over the full hierarchy ................ [Item 1]
  3. Store one commitment on-chain (root + counts + DID_MF) .. [Item 1]
  4. Print QR labels for every pallet/case/box/unit
  5. Store full tree + IDs in off-chain database

Supply Chain Movement:
  6. MF ships pallet to DS: transferPallet() on-chain ........ [Item 2]
  7. DS opens case, ships to RT: transferItem() + proof ...... [Items 2, 3]
  8. No per-unit writes at any step .......................... [Item 2]

Consumer/Retailer Verification:
  9. Scan QR, get Merkle proof, verify against root .......... [Item 3]
  10. Cannot forge proof without MF_secret ................... [Item 4]
```

---

## Open Questions for Discussion

1. **Merkle tree shape:** Should internal nodes follow the packaging structure (pallet -> cases -> boxes -> units) exactly, or use a standard binary Merkle tree with leaves being all items? The packaging-structured tree makes proof generation clearer but results in a wider, shallower tree.

2. **QR payload:** How much of the Merkle proof should be in the QR code vs. fetched from the MF's off-chain API? A full proof for a deep tree could exceed QR capacity.

3. **Partial transfers:** When DS opens a pallet and ships only some cases, do we need a sub-commitment for the remaining cases, or is the original pallet commitment sufficient with per-case transfer records?

4. **MF secret backup:** If the MF loses `MF_secret`, they can still verify existing products (roots are on-chain, proofs are in their database), but cannot generate new products under the same ID scheme. Should we recommend a backup/escrow mechanism?
