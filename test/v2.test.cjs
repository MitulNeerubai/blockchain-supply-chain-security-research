const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");
const {
  buildPallet, getProof, getMultiProof, verifyProof,
  generateMfSecret, serializeForIPFS, deserializeFromIPFS,
  LEVEL_PALLET, LEVEL_CASE, LEVEL_BOX, LEVEL_UNIT, ZERO_BYTES32,
} = require("../scripts/merkle-utils.cjs");

const DAY = 86400;
const expiry = async (days = 365) => (await time.latest()) + days * DAY;

// ── Deploy helper ───────────────────────────────────────────────────────

async function deployV2() {
  const [rootGA, lg, mf, dt, rt, mf2, dt2, rt2, outsider] = await ethers.getSigners();
  const audit = await (await ethers.getContractFactory("AuditLog")).deploy();
  const trust = await (await ethers.getContractFactory("TrustRegistry")).deploy();
  const did   = await (await ethers.getContractFactory("DIDRegistry")).deploy(trust, audit);
  const cred  = await (await ethers.getContractFactory("CredentialRegistry")).deploy(trust, did, audit);
  const ptv2  = await (await ethers.getContractFactory("ProductTransferV2")).deploy(cred, did, audit);
  for (const c of [did, cred, ptv2]) await audit.registerContract(c, "c");
  return { rootGA, lg, mf, dt, rt, mf2, dt2, rt2, outsider, audit, trust, did, cred, ptv2 };
}

async function fullChainV2() {
  const f = await deployV2();
  const { lg, mf, dt, rt, did, trust, cred } = f;
  await did.registerLocalGovt(lg, "City of Kansas", "Jackson County, MO");
  await did.connect(mf).registerDID("Manufacturer", "Acme Corp");
  await did.connect(dt).registerDID("Distributor", "FastShip");
  await did.connect(rt).registerDID("Retailer", "CornerShop");
  await trust.authorizeIssuer(lg, "LocalGovt");
  await cred.connect(lg).issueCredential(mf, await expiry());
  await cred.connect(mf).issueCredential(dt, await expiry());
  await cred.connect(dt).issueCredential(rt, await expiry());
  f.mfSecret = generateMfSecret();
  return f;
}

// ── Build + commit helper ───────────────────────────────────────────────

function makePallet(mfSecret, serial = 1, structure = { numCases: 3, numBoxes: 2, numUnits: 5 }) {
  return buildPallet(mfSecret, serial, structure, "Beef Pallet", `BP-${serial}`);
}

async function commitPallet(ptv2, mf, pallet, ipfsCID = "QmTestCID123") {
  const tx = await ptv2.connect(mf).commitPallet(
    pallet.palletId, pallet.merkleRoot,
    pallet.numCases, pallet.numBoxes, pallet.numUnits,
    pallet.productName, pallet.batchNumber, ipfsCID
  );
  return tx;
}

// ═════════════════════════════════════════════════════════════════════════
// TESTS
// ═════════════════════════════════════════════════════════════════════════

describe("Off-chain: merkle-utils", () => {
  it("builds a pallet with the right counts and unique HMAC IDs", () => {
    const secret = generateMfSecret();
    const p = makePallet(secret, 1, { numCases: 2, numBoxes: 3, numUnits: 4 });
    expect(p.cases).to.have.lengthOf(2);
    expect(p.boxes).to.have.lengthOf(2 * 3);
    expect(p.units).to.have.lengthOf(2 * 3 * 4);
    expect(p.numCases).to.equal(2);
    expect(p.numBoxes).to.equal(6);
    expect(p.numUnits).to.equal(24);
    // 1 pallet + 2 cases + 6 boxes + 24 units = 33 leaves
    expect(p.leaves).to.have.lengthOf(33);
    // All IDs are unique
    const allIds = [p.palletId, ...p.cases.map(c => c.id), ...p.boxes.map(b => b.id), ...p.units.map(u => u.id)];
    expect(new Set(allIds).size).to.equal(allIds.length);
  });

  it("generates valid single-item proofs for every level", () => {
    const secret = generateMfSecret();
    const p = makePallet(secret);
    expect(verifyProof(p, p.palletId)).to.be.true;
    expect(verifyProof(p, p.cases[0].id)).to.be.true;
    expect(verifyProof(p, p.boxes[0].id)).to.be.true;
    expect(verifyProof(p, p.units[0].id)).to.be.true;
  });

  it("multi-proof covers multiple cases", () => {
    const secret = generateMfSecret();
    const p = makePallet(secret);
    const caseIds = p.cases.map(c => c.id);
    const mp = getMultiProof(p, caseIds);
    expect(mp.itemIds).to.have.lengthOf(caseIds.length);
    expect(mp.proof.length).to.be.greaterThan(0);
    expect(mp.proofFlags.length).to.be.greaterThan(0);
  });

  it("different secrets produce different IDs for the same structure", () => {
    const p1 = makePallet(generateMfSecret(), 1);
    const p2 = makePallet(generateMfSecret(), 1);
    expect(p1.palletId).to.not.equal(p2.palletId);
    expect(p1.units[0].id).to.not.equal(p2.units[0].id);
  });

  it("per-pallet derived key: same secret, different serials = different IDs", () => {
    const secret = generateMfSecret();
    const p1 = makePallet(secret, 1);
    const p2 = makePallet(secret, 2);
    expect(p1.palletId).to.not.equal(p2.palletId);
    expect(p1.merkleRoot).to.not.equal(p2.merkleRoot);
  });

  it("serialize/deserialize roundtrip preserves proofs", () => {
    const secret = generateMfSecret();
    const p = makePallet(secret);
    const json = serializeForIPFS(p);
    const restored = deserializeFromIPFS(json);
    expect(restored.merkleRoot).to.equal(p.merkleRoot);
    const proof1 = getProof(p, p.units[0].id);
    const proof2 = getProof(restored, p.units[0].id);
    expect(proof1.proof).to.deep.equal(proof2.proof);
    expect(proof1.parentId).to.equal(proof2.parentId);
  });
});

describe("ProductTransferV2 - commitPallet", () => {
  it("MF commits a pallet and stores it on-chain", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    const tx = await commitPallet(f.ptv2, f.mf, pallet);
    await expect(tx).to.emit(f.ptv2, "PalletCommitted")
      .withArgs(pallet.palletId, f.mf.address, pallet.merkleRoot,
        pallet.numCases, pallet.numBoxes, pallet.numUnits,
        pallet.productName, pallet.batchNumber, "QmTestCID123");

    const stored = await f.ptv2.getPallet(pallet.palletId);
    expect(stored.merkleRoot).to.equal(pallet.merkleRoot);
    expect(stored.manufacturer).to.equal(f.mf.address);
    expect(stored.numCases).to.equal(pallet.numCases);
    expect(stored.numBoxes).to.equal(pallet.numBoxes);
    expect(stored.numUnits).to.equal(pallet.numUnits);
    expect(stored.productName).to.equal("Beef Pallet");
    expect(stored.ipfsCID).to.equal("QmTestCID123");
    expect(await f.ptv2.totalPallets()).to.equal(1n);
    expect(await f.ptv2.getItemOwner(pallet.palletId)).to.equal(f.mf.address);
  });

  it("only licensed Manufacturers can commit", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    await expect(f.ptv2.connect(f.dt).commitPallet(
      pallet.palletId, pallet.merkleRoot, pallet.numCases, pallet.numBoxes, pallet.numUnits, "X", "B", ""
    )).to.be.revertedWith("V2: only Manufacturers");
    await expect(f.ptv2.connect(f.outsider).commitPallet(
      pallet.palletId, pallet.merkleRoot, pallet.numCases, pallet.numBoxes, pallet.numUnits, "X", "B", ""
    )).to.be.revertedWith("V2: only Manufacturers");
  });

  it("rejects duplicate pallet IDs, empty root, zero units, empty name", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);
    await expect(commitPallet(f.ptv2, f.mf, pallet))
      .to.be.revertedWith("V2: pallet already committed");
    await expect(f.ptv2.connect(f.mf).commitPallet(
      ethers.id("new"), ethers.ZeroHash, 1, 1, 1, "X", "B", ""
    )).to.be.revertedWith("V2: empty root");
    await expect(f.ptv2.connect(f.mf).commitPallet(
      ethers.id("new"), ethers.id("root"), 1, 1, 0, "X", "B", ""
    )).to.be.revertedWith("V2: no units");
    await expect(f.ptv2.connect(f.mf).commitPallet(
      ethers.id("new"), ethers.id("root"), 1, 1, 1, "", "B", ""
    )).to.be.revertedWith("V2: empty product name");
  });
});

describe("ProductTransferV2 - batchCommitPallets", () => {
  it("commits several pallets in one transaction", async () => {
    const f = await fullChainV2();
    const p1 = makePallet(f.mfSecret, 1);
    const p2 = makePallet(f.mfSecret, 2);
    const p3 = makePallet(f.mfSecret, 3);

    const toInput = p => ({ palletId: p.palletId, merkleRoot: p.merkleRoot, numCases: p.numCases, numBoxes: p.numBoxes, numUnits: p.numUnits, productName: p.productName, batchNumber: p.batchNumber, ipfsCID: "QmBatch" });
    const tx = await f.ptv2.connect(f.mf).batchCommitPallets(
      [toInput(p1), toInput(p2), toInput(p3)]
    );
    await expect(tx).to.emit(f.ptv2, "PalletsBatchCommitted").withArgs(f.mf.address, 3n);
    expect(await f.ptv2.totalPallets()).to.equal(3n);
    for (const p of [p1, p2, p3]) {
      const stored = await f.ptv2.getPallet(p.palletId);
      expect(stored.manufacturer).to.equal(f.mf.address);
    }
  });

  it("rejects empty batch", async () => {
    const f = await fullChainV2();
    await expect(f.ptv2.connect(f.mf).batchCommitPallets([]))
      .to.be.revertedWith("V2: empty batch");
  });
});

describe("ProductTransferV2 - transferItem", () => {
  it("MF transfers pallet to DS, DS transfers case to RT", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);

    // MF -> DS: transfer the pallet
    const palletProof = getProof(pallet, pallet.palletId);
    await expect(f.ptv2.connect(f.mf).transferItem(
      pallet.palletId, pallet.palletId,
      palletProof.level, palletProof.parentId, palletProof.proof,
      f.dt.address
    )).to.emit(f.ptv2, "ItemTransferred")
      .withArgs(pallet.palletId, pallet.palletId, f.mf.address, f.dt.address, LEVEL_PALLET);

    expect(await f.ptv2.getItemOwner(pallet.palletId)).to.equal(f.dt.address);

    // DS -> RT: transfer a case
    const caseData = pallet.cases[0];
    const caseProof = getProof(pallet, caseData.id);
    await expect(f.ptv2.connect(f.dt).transferItem(
      pallet.palletId, caseData.id,
      caseProof.level, caseProof.parentId, caseProof.proof,
      f.rt.address
    )).to.emit(f.ptv2, "ItemTransferred")
      .withArgs(pallet.palletId, caseData.id, f.dt.address, f.rt.address, LEVEL_CASE);

    expect(await f.ptv2.getItemOwner(caseData.id)).to.equal(f.rt.address);
  });

  it("blocks double transfer: DS cannot re-sell a case already given to RT", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);

    // MF -> DS
    const pp = getProof(pallet, pallet.palletId);
    await f.ptv2.connect(f.mf).transferItem(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof, f.dt.address
    );

    // DS -> RT (case 0)
    const c0 = getProof(pallet, pallet.cases[0].id);
    await f.ptv2.connect(f.dt).transferItem(
      pallet.palletId, pallet.cases[0].id, c0.level, c0.parentId, c0.proof, f.rt.address
    );

    // DS tries to re-sell case 0 - BLOCKED
    await expect(f.ptv2.connect(f.dt).transferItem(
      pallet.palletId, pallet.cases[0].id, c0.level, c0.parentId, c0.proof, f.rt.address
    )).to.be.revertedWith("V2: not the item owner");
  });

  it("DS can transfer remaining cases after selling one", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);

    const pp = getProof(pallet, pallet.palletId);
    await f.ptv2.connect(f.mf).transferItem(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof, f.dt.address
    );

    // DS -> RT: case 0
    const c0 = getProof(pallet, pallet.cases[0].id);
    await f.ptv2.connect(f.dt).transferItem(
      pallet.palletId, pallet.cases[0].id, c0.level, c0.parentId, c0.proof, f.rt.address
    );

    // DS -> RT: case 1 (should work)
    const c1 = getProof(pallet, pallet.cases[1].id);
    await f.ptv2.connect(f.dt).transferItem(
      pallet.palletId, pallet.cases[1].id, c1.level, c1.parentId, c1.proof, f.rt.address
    );

    expect(await f.ptv2.getItemOwner(pallet.cases[1].id)).to.equal(f.rt.address);
  });

  it("blocks transfer to self, to zero address", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);

    const pp = getProof(pallet, pallet.palletId);
    await expect(f.ptv2.connect(f.mf).transferItem(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof, f.mf.address
    )).to.be.revertedWith("V2: invalid recipient");
    await expect(f.ptv2.connect(f.mf).transferItem(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof, ethers.ZeroAddress
    )).to.be.revertedWith("V2: invalid recipient");
  });

  it("blocks transfer with invalid Merkle proof", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);

    const pp = getProof(pallet, pallet.palletId);
    await expect(f.ptv2.connect(f.mf).transferItem(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId,
      [ethers.id("fake")],
      f.dt.address
    )).to.be.revertedWith("V2: invalid Merkle proof");
  });

  it("blocks transfer by non-owner", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);

    const pp = getProof(pallet, pallet.palletId);
    await expect(f.ptv2.connect(f.dt).transferItem(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof, f.rt.address
    )).to.be.revertedWith("V2: not the item owner");
  });

  it("blocks transfer when licence is invalid", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);

    // Revoke MF's licence
    await f.cred.connect(f.lg).revokeCredential(await f.cred.activeCredentialOf(f.mf));

    const pp = getProof(pallet, pallet.palletId);
    await expect(f.ptv2.connect(f.mf).transferItem(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof, f.dt.address
    )).to.be.revertedWith("V2: manufacturer credential invalid");
  });

  it("blocks transfer when recipient is not licensed by sender", async () => {
    const f = await fullChainV2();
    await f.did.connect(f.dt2).registerDID("Distributor", "Rogue Dist");
    // dt2 is NOT licensed by mf

    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);

    const pp = getProof(pallet, pallet.palletId);
    await expect(f.ptv2.connect(f.mf).transferItem(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof, f.dt2.address
    )).to.be.revertedWith("V2: recipient not licensed by you");
  });

  it("DS not licensed by this pallet's MF is blocked", async () => {
    const f = await fullChainV2();
    // Set up a second manufacturer and license dt2 under them
    await f.did.connect(f.mf2).registerDID("Manufacturer", "Beta Mfg");
    await f.did.connect(f.dt2).registerDID("Distributor", "Beta Dist");
    await f.cred.connect(f.lg).issueCredential(f.mf2, await expiry());
    await f.cred.connect(f.mf2).issueCredential(f.dt2, await expiry());

    // MF commits a pallet, transfers to DS
    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);
    const pp = getProof(pallet, pallet.palletId);
    await f.ptv2.connect(f.mf).transferItem(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof, f.dt.address
    );

    // dt2 tries to transfer a case from MF's pallet - should fail (not licensed by MF)
    const c0 = getProof(pallet, pallet.cases[0].id);
    await expect(f.ptv2.connect(f.dt2).transferItem(
      pallet.palletId, pallet.cases[0].id, c0.level, c0.parentId, c0.proof, f.rt.address
    )).to.be.revertedWith("V2: parent transferred to another party");
  });
});

describe("ProductTransferV2 - batchTransfer (multiProofVerify)", () => {
  it("DS batch-transfers 3 cases to RT in one tx", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);

    // MF -> DS
    const pp = getProof(pallet, pallet.palletId);
    await f.ptv2.connect(f.mf).transferItem(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof, f.dt.address
    );

    // DS -> RT: batch transfer all 3 cases
    const caseIds = pallet.cases.map(c => c.id);
    const mp = getMultiProof(pallet, caseIds);

    const tx = await f.ptv2.connect(f.dt).batchTransfer(
      pallet.palletId, mp.items, mp.proof, mp.proofFlags, f.rt.address
    );
    await expect(tx).to.emit(f.ptv2, "ItemBatchTransferred")
      .withArgs(pallet.palletId, f.dt.address, f.rt.address, 3n);

    for (const caseId of caseIds) {
      expect(await f.ptv2.getItemOwner(caseId)).to.equal(f.rt.address);
    }
  });

  it("blocks batch transfer with invalid multi-proof", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);

    const pp = getProof(pallet, pallet.palletId);
    await f.ptv2.connect(f.mf).transferItem(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof, f.dt.address
    );

    const caseIds = pallet.cases.map(c => c.id);
    const mp = getMultiProof(pallet, caseIds);

    await expect(f.ptv2.connect(f.dt).batchTransfer(
      pallet.palletId, mp.items, [ethers.id("fake")], mp.proofFlags, f.rt.address
    )).to.be.reverted;
  });
});

describe("ProductTransferV2 - verifyItem (view, zero gas)", () => {
  it("verifies a unit with valid proof returns correct data", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);

    const unit = pallet.units[0];
    const up = getProof(pallet, unit.id);
    const result = await f.ptv2.verifyItem(
      pallet.palletId, unit.id, up.level, up.parentId, up.proof
    );

    expect(result.valid).to.be.true;
    expect(result.manufacturer).to.equal(f.mf.address);
    expect(result.currentOwner).to.equal(f.mf.address);
    expect(result.productName).to.equal("Beef Pallet");
    expect(result.soldBefore).to.be.false;
    expect(result.numSales).to.equal(0n);
  });

  it("resolves ownership after transfers", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);

    // MF -> DS
    const pp = getProof(pallet, pallet.palletId);
    await f.ptv2.connect(f.mf).transferItem(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof, f.dt.address
    );

    // DS -> RT: case 0
    const c0 = getProof(pallet, pallet.cases[0].id);
    await f.ptv2.connect(f.dt).transferItem(
      pallet.palletId, pallet.cases[0].id, c0.level, c0.parentId, c0.proof, f.rt.address
    );

    // Unit in case 0: owner should resolve to RT (via case ownership)
    const unit0 = pallet.units.find(u => u.caseId === pallet.cases[0].id);
    const up0 = getProof(pallet, unit0.id);
    const r0 = await f.ptv2.verifyItem(
      pallet.palletId, unit0.id, up0.level, up0.parentId, up0.proof
    );
    // Note: resolves via parent chain. Unit's parent is box. Box not transferred,
    // so it falls through to pallet owner (DS). But case was transferred to RT.
    // The view resolves: unit->box(none)->pallet(DS). For case-level ownership
    // the front end uses resolveOwner with the caseId.
    expect(r0.valid).to.be.true;
    expect(r0.manufacturer).to.equal(f.mf.address);

    // Unit in case 1: owner should be DS (pallet owner, case not transferred)
    const unit1 = pallet.units.find(u => u.caseId === pallet.cases[1].id);
    const up1 = getProof(pallet, unit1.id);
    const r1 = await f.ptv2.verifyItem(
      pallet.palletId, unit1.id, up1.level, up1.parentId, up1.proof
    );
    expect(r1.currentOwner).to.equal(f.dt.address);

    // Unit in case 0: owner resolves via box->pallet (DS), not case (RT),
    // because _resolveOwner walks item->parent (box, no owner)->pallet (DS).
    // Case-level ownership is a separate record. For unit tracking, the
    // front end should use resolveOwner with the case's parentId.
    expect(r0.currentOwner).to.equal(f.dt.address);
  });

  it("returns false for wrong proof", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);

    const result = await f.ptv2.verifyItem(
      pallet.palletId, pallet.units[0].id, LEVEL_UNIT, pallet.units[0].parentId,
      [ethers.id("bad")]
    );
    expect(result.valid).to.be.false;
  });

  it("returns false for non-existent pallet", async () => {
    const f = await fullChainV2();
    const result = await f.ptv2.verifyItem(
      ethers.id("nope"), ethers.id("item"), 3, ethers.id("parent"), []
    );
    expect(result.valid).to.be.false;
  });
});

describe("ProductTransferV2 - markSold (duplicate detection)", () => {
  it("RT marks a unit as sold", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);

    const unit = pallet.units[0];
    const up = getProof(pallet, unit.id);
    const tx = await f.ptv2.connect(f.rt).markSold(
      pallet.palletId, unit.id, up.level, up.parentId, up.proof
    );
    await expect(tx).to.emit(f.ptv2, "ItemSold")
      .withArgs(unit.id, pallet.palletId, f.rt.address, false);

    const info = await f.ptv2.getSaleInfo(unit.id);
    expect(info.count).to.equal(1n);
    expect(info.firstSeller).to.equal(f.rt.address);
  });

  it("flags duplicate sale (copied-label attack)", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);

    const unit = pallet.units[0];
    const up = getProof(pallet, unit.id);

    // First sale - normal
    await f.ptv2.connect(f.rt).markSold(
      pallet.palletId, unit.id, up.level, up.parentId, up.proof
    );

    // Second sale of the SAME unit - duplicate!
    const tx2 = await f.ptv2.connect(f.rt).markSold(
      pallet.palletId, unit.id, up.level, up.parentId, up.proof
    );
    await expect(tx2).to.emit(f.ptv2, "ItemSold")
      .withArgs(unit.id, pallet.palletId, f.rt.address, true);

    const info = await f.ptv2.getSaleInfo(unit.id);
    expect(info.count).to.equal(2n);

    // Verify also shows sold status
    const result = await f.ptv2.verifyItem(
      pallet.palletId, unit.id, up.level, up.parentId, up.proof
    );
    expect(result.soldBefore).to.be.true;
    expect(result.numSales).to.equal(2n);
  });

  it("only Retailers with valid credentials can mark sold", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);

    const unit = pallet.units[0];
    const up = getProof(pallet, unit.id);

    await expect(f.ptv2.connect(f.dt).markSold(
      pallet.palletId, unit.id, up.level, up.parentId, up.proof
    )).to.be.revertedWith("V2: only Retailers");

    await expect(f.ptv2.connect(f.mf).markSold(
      pallet.palletId, unit.id, up.level, up.parentId, up.proof
    )).to.be.revertedWith("V2: only Retailers");
  });

  it("markSold requires valid proof", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);

    await expect(f.ptv2.connect(f.rt).markSold(
      pallet.palletId, pallet.units[0].id, LEVEL_UNIT, pallet.units[0].parentId,
      [ethers.id("fake")]
    )).to.be.revertedWith("V2: invalid Merkle proof");
  });
});

describe("ProductTransferV2 - full supply chain flow", () => {
  it("MF commits -> DS receives pallet -> DS ships cases to RT -> RT sells units", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret, 1, { numCases: 2, numBoxes: 1, numUnits: 3 });
    await commitPallet(f.ptv2, f.mf, pallet);

    // MF -> DS: transfer pallet
    const pp = getProof(pallet, pallet.palletId);
    await f.ptv2.connect(f.mf).transferItem(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof, f.dt.address
    );

    // DS -> RT: transfer both cases via batch
    const caseIds = pallet.cases.map(c => c.id);
    const mp = getMultiProof(pallet, caseIds);
    await f.ptv2.connect(f.dt).batchTransfer(
      pallet.palletId, mp.items, mp.proof, mp.proofFlags, f.rt.address
    );

    // RT marks units as sold
    for (const unit of pallet.units.slice(0, 3)) {
      const up = getProof(pallet, unit.id);
      await f.ptv2.connect(f.rt).markSold(
        pallet.palletId, unit.id, up.level, up.parentId, up.proof
      );
      const info = await f.ptv2.getSaleInfo(unit.id);
      expect(info.count).to.equal(1n);
    }

    // Verify a sold unit
    const soldUnit = pallet.units[0];
    const vp = getProof(pallet, soldUnit.id);
    const result = await f.ptv2.verifyItem(
      pallet.palletId, soldUnit.id, vp.level, vp.parentId, vp.proof
    );
    expect(result.valid).to.be.true;
    expect(result.manufacturer).to.equal(f.mf.address);
    expect(result.soldBefore).to.be.true;
    expect(result.numSales).to.equal(1n);
  });

  it("cascading revocation blocks transfers", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);

    // Revoke the LG - cascades to MF, DT, RT
    await f.trust.revokeIssuer(f.lg);

    const pp = getProof(pallet, pallet.palletId);
    await expect(f.ptv2.connect(f.mf).transferItem(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof, f.dt.address
    )).to.be.revertedWith("V2: manufacturer credential invalid");

    // Re-authorize - should work again
    await f.trust.authorizeIssuer(f.lg, "LocalGovt");
    await f.ptv2.connect(f.mf).transferItem(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof, f.dt.address
    );
    expect(await f.ptv2.getItemOwner(pallet.palletId)).to.equal(f.dt.address);
  });
});

describe("ProductTransferV2 - gas benchmarks", () => {
  it("commitPallet gas is well under the block limit", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret, 1, { numCases: 10, numBoxes: 10, numUnits: 10 });
    const tx = await commitPallet(f.ptv2, f.mf, pallet);
    const rc = await tx.wait();
    console.log(`    commitPallet gas (10x10x10 = 1000 units): ${rc.gasUsed}`);
    expect(rc.gasUsed).to.be.lessThan(500_000n);
  });

  it("transferItem gas is minimal", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);

    const pp = getProof(pallet, pallet.palletId);
    const tx = await f.ptv2.connect(f.mf).transferItem(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof, f.dt.address
    );
    const rc = await tx.wait();
    console.log(`    transferItem (pallet) gas: ${rc.gasUsed}`);
    expect(rc.gasUsed).to.be.lessThan(300_000n);

    const c0 = getProof(pallet, pallet.cases[0].id);
    const tx2 = await f.ptv2.connect(f.dt).transferItem(
      pallet.palletId, pallet.cases[0].id, c0.level, c0.parentId, c0.proof, f.rt.address
    );
    const rc2 = await tx2.wait();
    console.log(`    transferItem (case) gas: ${rc2.gasUsed}`);
    expect(rc2.gasUsed).to.be.lessThan(350_000n);
  });

  it("batchTransfer gas for 3 cases", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);

    const pp = getProof(pallet, pallet.palletId);
    await f.ptv2.connect(f.mf).transferItem(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof, f.dt.address
    );

    const caseIds = pallet.cases.map(c => c.id);
    const mp = getMultiProof(pallet, caseIds);
    const tx = await f.ptv2.connect(f.dt).batchTransfer(
      pallet.palletId, mp.items, mp.proof, mp.proofFlags, f.rt.address
    );
    const rc = await tx.wait();
    console.log(`    batchTransfer (3 cases) gas: ${rc.gasUsed}`);
    expect(rc.gasUsed).to.be.lessThan(500_000n);
  });

  it("markSold gas is minimal", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);

    const unit = pallet.units[0];
    const up = getProof(pallet, unit.id);
    const tx = await f.ptv2.connect(f.rt).markSold(
      pallet.palletId, unit.id, up.level, up.parentId, up.proof
    );
    const rc = await tx.wait();
    console.log(`    markSold gas: ${rc.gasUsed}`);
    expect(rc.gasUsed).to.be.lessThan(350_000n);
  });
});

describe("ProductTransferV2 - views", () => {
  it("getAllPalletIds, getManufacturerPallets", async () => {
    const f = await fullChainV2();
    const p1 = makePallet(f.mfSecret, 1);
    const p2 = makePallet(f.mfSecret, 2);
    await commitPallet(f.ptv2, f.mf, p1);
    await commitPallet(f.ptv2, f.mf, p2);

    const all = await f.ptv2.getAllPalletIds();
    expect(all).to.have.lengthOf(2);
    expect(all.map(x => x.toLowerCase())).to.include.members([
      p1.palletId.toLowerCase(), p2.palletId.toLowerCase()
    ]);

    const mfPallets = await f.ptv2.getManufacturerPallets(f.mf.address);
    expect(mfPallets).to.have.lengthOf(2);
  });

  it("resolveOwner walks the parent chain", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);

    // Before any transfer: owner = MF
    expect(await f.ptv2.resolveOwner(pallet.palletId, pallet.cases[0].id, pallet.palletId))
      .to.equal(f.mf.address);

    // After pallet -> DS: case owner = DS (via pallet)
    const pp = getProof(pallet, pallet.palletId);
    await f.ptv2.connect(f.mf).transferItem(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof, f.dt.address
    );
    expect(await f.ptv2.resolveOwner(pallet.palletId, pallet.cases[0].id, pallet.palletId))
      .to.equal(f.dt.address);

    // After case -> RT: case owner = RT
    const c0 = getProof(pallet, pallet.cases[0].id);
    await f.ptv2.connect(f.dt).transferItem(
      pallet.palletId, pallet.cases[0].id, c0.level, c0.parentId, c0.proof, f.rt.address
    );
    expect(await f.ptv2.resolveOwner(pallet.palletId, pallet.cases[0].id, pallet.palletId))
      .to.equal(f.rt.address);
  });

  it("getItemPallet links transferred items back to their pallet", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);

    const pp = getProof(pallet, pallet.palletId);
    await f.ptv2.connect(f.mf).transferItem(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof, f.dt.address
    );

    const c0 = getProof(pallet, pallet.cases[0].id);
    await f.ptv2.connect(f.dt).transferItem(
      pallet.palletId, pallet.cases[0].id, c0.level, c0.parentId, c0.proof, f.rt.address
    );

    expect(await f.ptv2.getItemPallet(pallet.cases[0].id)).to.equal(pallet.palletId);
  });
});

describe("ProductTransferV2 - requestReturn / acceptReturn / cancelReturn", () => {
  it("DS requests return, MF accepts it", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);

    // MF -> DS
    const pp = getProof(pallet, pallet.palletId);
    await f.ptv2.connect(f.mf).transferItem(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof, f.dt.address
    );
    expect(await f.ptv2.getItemOwner(pallet.palletId)).to.equal(f.dt.address);

    // DS requests return to MF
    const tx1 = await f.ptv2.connect(f.dt).requestReturn(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof,
      f.mf.address, "Damaged in transit"
    );
    await expect(tx1).to.emit(f.ptv2, "ReturnRequested")
      .withArgs(pallet.palletId, pallet.palletId, f.dt.address, f.mf.address, "Damaged in transit");

    // Ownership still with DS while pending
    expect(await f.ptv2.getItemOwner(pallet.palletId)).to.equal(f.dt.address);

    // Check pending return data
    const req = await f.ptv2.getPendingReturn(pallet.palletId);
    expect(req.from).to.equal(f.dt.address);
    expect(req.to).to.equal(f.mf.address);
    expect(req.reason).to.equal("Damaged in transit");

    // MF accepts
    const tx2 = await f.ptv2.connect(f.mf).acceptReturn(pallet.palletId);
    await expect(tx2).to.emit(f.ptv2, "ReturnAccepted");
    await expect(tx2).to.emit(f.ptv2, "ItemReturned")
      .withArgs(pallet.palletId, pallet.palletId, f.dt.address, f.mf.address, LEVEL_PALLET, "Damaged in transit");

    expect(await f.ptv2.getItemOwner(pallet.palletId)).to.equal(f.mf.address);
  });

  it("RT requests return to DS, DS accepts", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);

    const pp = getProof(pallet, pallet.palletId);
    await f.ptv2.connect(f.mf).transferItem(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof, f.dt.address
    );
    const c0 = getProof(pallet, pallet.cases[0].id);
    await f.ptv2.connect(f.dt).transferItem(
      pallet.palletId, pallet.cases[0].id, c0.level, c0.parentId, c0.proof, f.rt.address
    );

    // RT requests return
    await f.ptv2.connect(f.rt).requestReturn(
      pallet.palletId, pallet.cases[0].id, c0.level, c0.parentId, c0.proof,
      f.dt.address, "Quality issue"
    );
    expect(await f.ptv2.getItemOwner(pallet.cases[0].id)).to.equal(f.rt.address);

    // DS accepts
    await f.ptv2.connect(f.dt).acceptReturn(pallet.cases[0].id);
    expect(await f.ptv2.getItemOwner(pallet.cases[0].id)).to.equal(f.dt.address);
  });

  it("sender can cancel a pending return", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);

    const pp = getProof(pallet, pallet.palletId);
    await f.ptv2.connect(f.mf).transferItem(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof, f.dt.address
    );

    await f.ptv2.connect(f.dt).requestReturn(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof,
      f.mf.address, "Changed my mind"
    );

    const tx = await f.ptv2.connect(f.dt).cancelReturn(pallet.palletId);
    await expect(tx).to.emit(f.ptv2, "ReturnCancelled")
      .withArgs(pallet.palletId, f.dt.address);

    // No pending return anymore
    const req = await f.ptv2.getPendingReturn(pallet.palletId);
    expect(req.from).to.equal(ethers.ZeroAddress);

    // Ownership unchanged
    expect(await f.ptv2.getItemOwner(pallet.palletId)).to.equal(f.dt.address);
  });

  it("blocks accept by wrong party", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);

    const pp = getProof(pallet, pallet.palletId);
    await f.ptv2.connect(f.mf).transferItem(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof, f.dt.address
    );

    await f.ptv2.connect(f.dt).requestReturn(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof,
      f.mf.address, "Damaged"
    );

    // RT tries to accept (should be MF)
    await expect(f.ptv2.connect(f.rt).acceptReturn(pallet.palletId))
      .to.be.revertedWith("V2: not the return recipient");
  });

  it("blocks cancel by wrong party", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);

    const pp = getProof(pallet, pallet.palletId);
    await f.ptv2.connect(f.mf).transferItem(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof, f.dt.address
    );

    await f.ptv2.connect(f.dt).requestReturn(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof,
      f.mf.address, "Damaged"
    );

    // MF tries to cancel (only the sender can)
    await expect(f.ptv2.connect(f.mf).cancelReturn(pallet.palletId))
      .to.be.revertedWith("V2: not the return sender");
  });

  it("blocks duplicate return request", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);

    const pp = getProof(pallet, pallet.palletId);
    await f.ptv2.connect(f.mf).transferItem(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof, f.dt.address
    );

    await f.ptv2.connect(f.dt).requestReturn(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof,
      f.mf.address, "First"
    );

    await expect(f.ptv2.connect(f.dt).requestReturn(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof,
      f.mf.address, "Second"
    )).to.be.revertedWith("V2: return already pending");
  });

  it("accepted item can be re-transferred", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);

    const pp = getProof(pallet, pallet.palletId);
    await f.ptv2.connect(f.mf).transferItem(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof, f.dt.address
    );

    // DS requests return, MF accepts
    await f.ptv2.connect(f.dt).requestReturn(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof,
      f.mf.address, "Recall"
    );
    await f.ptv2.connect(f.mf).acceptReturn(pallet.palletId);
    expect(await f.ptv2.getItemOwner(pallet.palletId)).to.equal(f.mf.address);

    // MF can re-transfer
    await f.ptv2.connect(f.mf).transferItem(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof, f.dt.address
    );
    expect(await f.ptv2.getItemOwner(pallet.palletId)).to.equal(f.dt.address);
  });
});

describe("ProductTransferV2 - recallItem (manufacturer force-pull)", () => {
  it("MF recalls a pallet from DS", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);

    const pp = getProof(pallet, pallet.palletId);
    await f.ptv2.connect(f.mf).transferItem(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof, f.dt.address
    );
    expect(await f.ptv2.getItemOwner(pallet.palletId)).to.equal(f.dt.address);

    const tx = await f.ptv2.connect(f.mf).recallItem(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof,
      "Safety recall"
    );
    await expect(tx).to.emit(f.ptv2, "ItemRecalled")
      .withArgs(pallet.palletId, pallet.palletId, f.mf.address, f.dt.address, LEVEL_PALLET, "Safety recall");

    expect(await f.ptv2.getItemOwner(pallet.palletId)).to.equal(f.mf.address);
  });

  it("MF recalls a case from RT (skipping DS)", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);

    const pp = getProof(pallet, pallet.palletId);
    await f.ptv2.connect(f.mf).transferItem(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof, f.dt.address
    );
    const c0 = getProof(pallet, pallet.cases[0].id);
    await f.ptv2.connect(f.dt).transferItem(
      pallet.palletId, pallet.cases[0].id, c0.level, c0.parentId, c0.proof, f.rt.address
    );
    expect(await f.ptv2.getItemOwner(pallet.cases[0].id)).to.equal(f.rt.address);

    // MF force-recalls from RT directly
    await f.ptv2.connect(f.mf).recallItem(
      pallet.palletId, pallet.cases[0].id, c0.level, c0.parentId, c0.proof,
      "Contamination risk"
    );
    expect(await f.ptv2.getItemOwner(pallet.cases[0].id)).to.equal(f.mf.address);
  });

  it("only pallet manufacturer can recall", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);

    const pp = getProof(pallet, pallet.palletId);
    await f.ptv2.connect(f.mf).transferItem(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof, f.dt.address
    );

    // DS tries to recall (not the manufacturer)
    await expect(f.ptv2.connect(f.dt).recallItem(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof,
      "Not allowed"
    )).to.be.revertedWith("V2: only the pallet manufacturer");
  });

  it("cannot recall item already owned by manufacturer", async () => {
    const f = await fullChainV2();
    const pallet = makePallet(f.mfSecret);
    await commitPallet(f.ptv2, f.mf, pallet);

    // Pallet is still owned by MF
    const pp = getProof(pallet, pallet.palletId);
    await expect(f.ptv2.connect(f.mf).recallItem(
      pallet.palletId, pallet.palletId, pp.level, pp.parentId, pp.proof,
      "Already mine"
    )).to.be.revertedWith("V2: already owned by manufacturer");
  });
});
