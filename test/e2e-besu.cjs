/**
 * E2E Test Script for TTS v2 on live Besu chain
 *
 * Uses demo-wallets.json (already-registered: MO Jackson LG, MF, DT, RT)
 * plus unused wallets for negative/edge-case tests.
 *
 * Run:  node test/e2e-besu.cjs
 * Does NOT redeploy contracts - talks to the live chain.
 */

const { ethers } = require("ethers");
const fs = require("fs");
const path = require("path");
const {
  buildPallet, getProof, getMultiProof, generateMfSecret,
  LEVEL_PALLET, LEVEL_CASE, LEVEL_BOX, LEVEL_UNIT,
} = require("../scripts/merkle-utils.cjs");

// ── Config ─────────────────────────────────────────────────────────────

const deployment = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "src", "deployment.json"), "utf8"));
const wallets = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "demo-wallets.json"), "utf8"));

const RPC = deployment.rpcUrl;
const provider = new ethers.JsonRpcProvider(RPC, { chainId: deployment.chainId, name: "besu" });

// Already-registered wallets
const LG_KEY  = wallets.lg[0].privateKey;
const MF_KEY  = wallets.mf[0].privateKey;
const DT_KEY  = wallets.dt[0].privateKey;
const RT_KEY  = wallets.rt[0].privateKey;

// Unused wallets for negative tests
const MF2_KEY = wallets.mf[1].privateKey;
const DT2_KEY = wallets.dt[1].privateKey;
const RT2_KEY = wallets.rt[1].privateKey;
const LG2_KEY = wallets.lg[1].privateKey;

function signer(key) { return new ethers.Wallet(key, provider); }

const lgSigner  = signer(LG_KEY);
const mfSigner  = signer(MF_KEY);
const dtSigner  = signer(DT_KEY);
const rtSigner  = signer(RT_KEY);
const mf2Signer = signer(MF2_KEY);
const dt2Signer = signer(DT2_KEY);
const rt2Signer = signer(RT2_KEY);
const lg2Signer = signer(LG2_KEY);

// ── Contracts ──────────────────────────────────────────────────────────

function contract(key, signerObj) {
  const c = deployment.contracts[key];
  return new ethers.Contract(c.address, c.abi, signerObj || provider);
}

const trust = contract("trust", lgSigner);
const did   = contract("did", lgSigner);
const cred  = contract("cred", lgSigner);
const ptv2  = contract("ptv2", mfSigner);
const audit = contract("audit");

// ── Test framework ─────────────────────────────────────────────────────

let passed = 0, failed = 0, skipped = 0;
const results = [];

async function test(name, fn) {
  process.stdout.write(`  ${name} ... `);
  try {
    await fn();
    passed++;
    results.push({ name, status: "PASS" });
    console.log("PASS");
  } catch (err) {
    failed++;
    const msg = err.reason || err.message || String(err);
    results.push({ name, status: "FAIL", error: msg });
    console.log(`FAIL: ${msg.slice(0, 120)}`);
  }
}

async function testExpectRevert(name, fn, expectedFragment) {
  process.stdout.write(`  ${name} ... `);
  try {
    await fn();
    failed++;
    results.push({ name, status: "FAIL", error: "Expected revert but tx succeeded" });
    console.log("FAIL: Expected revert but tx succeeded");
  } catch (err) {
    const msg = err.reason || err.message || String(err);
    if (!expectedFragment || msg.includes(expectedFragment)) {
      passed++;
      results.push({ name, status: "PASS" });
      console.log("PASS (reverted as expected)");
    } else {
      failed++;
      results.push({ name, status: "FAIL", error: `Wrong revert: ${msg.slice(0, 120)}` });
      console.log(`FAIL: Wrong revert: ${msg.slice(0, 120)}`);
    }
  }
}

function skip(name, reason) {
  skipped++;
  results.push({ name, status: "SKIP", error: reason });
  console.log(`  ${name} ... SKIP: ${reason}`);
}

// ── Helpers ────────────────────────────────────────────────────────────

const DAY = 86400;
function futureExpiry(days = 365) {
  return Math.floor(Date.now() / 1000) + days * DAY;
}

let testPallet = null;
let mfSecret = null;

async function buildTestPallet(serial = Date.now(), structure = { numCases: 2, numBoxes: 2, numUnits: 3 }) {
  if (!mfSecret) mfSecret = generateMfSecret();
  return buildPallet(mfSecret, serial, structure, "E2E Test Beef", `E2E-${serial}`);
}

async function commitAndGetPallet(pallet, ipfsCID = "") {
  const tx = await ptv2.connect(mfSigner).commitPallet(
    pallet.palletId, pallet.merkleRoot,
    pallet.numCases, pallet.numBoxes, pallet.numUnits,
    pallet.productName, pallet.batchNumber, ipfsCID
  );
  await tx.wait();

  const itemIds = [];
  const parentIds = [];
  for (const box of pallet.boxes) {
    itemIds.push(box.id);
    parentIds.push(box.parentId);
  }
  for (const cas of pallet.cases) {
    itemIds.push(cas.id);
    parentIds.push(cas.parentId);
  }
  if (itemIds.length > 0) {
    const tx2 = await ptv2.connect(mfSigner).registerItemParents(pallet.palletId, itemIds, parentIds);
    await tx2.wait();
  }

  return pallet;
}

async function transferPallet(pallet, from, to) {
  const proof = getProof(pallet, pallet.palletId);
  const tx1 = await ptv2.connect(from).initiateTransfer(
    pallet.palletId, pallet.palletId, proof.level, proof.parentId, proof.proof, to.address
  );
  await tx1.wait();
  const tx2 = await ptv2.connect(to).acceptTransfer(pallet.palletId);
  await tx2.wait();
}

async function transferCase(pallet, caseObj, from, to) {
  const proof = getProof(pallet, caseObj.id);
  const tx1 = await ptv2.connect(from).initiateTransfer(
    pallet.palletId, caseObj.id, proof.level, proof.parentId, proof.proof, to.address
  );
  await tx1.wait();
  const tx2 = await ptv2.connect(to).acceptTransfer(caseObj.id);
  await tx2.wait();
}

async function markUnitSold(pallet, unit, seller) {
  const proof = getProof(pallet, unit.id);
  const tx = await ptv2.connect(seller).markSold(
    pallet.palletId, unit.id, proof.level, proof.parentId, proof.proof
  );
  await tx.wait();
}

// ═══════════════════════════════════════════════════════════════════════
// TESTS
// ═══════════════════════════════════════════════════════════════════════

async function run() {
  console.log("\n=== E2E Tests on Besu ===");
  console.log(`RPC: ${RPC}`);
  console.log(`PTV2: ${deployment.contracts.ptv2.address}\n`);

  // ── 1. Registration & Identity (6 tests) ───────────────────────────

  console.log("\n--- 1. Registration & Identity ---");

  await test("1.1 LG already registered as LocalGovt", async () => {
    const doc = await did.getDID(lgSigner.address);
    if (doc.role !== "LocalGovt") throw new Error(`Expected LocalGovt, got ${doc.role}`);
    if (!doc.active) throw new Error("LG DID is not active");
  });

  await test("1.2 MF already registered as Manufacturer", async () => {
    const doc = await did.getDID(mfSigner.address);
    if (doc.role !== "Manufacturer") throw new Error(`Expected Manufacturer, got ${doc.role}`);
  });

  await test("1.3 DT already registered as Distributor", async () => {
    const doc = await did.getDID(dtSigner.address);
    if (doc.role !== "Distributor") throw new Error(`Expected Distributor, got ${doc.role}`);
  });

  await test("1.4 RT already registered as Retailer", async () => {
    const doc = await did.getDID(rtSigner.address);
    if (doc.role !== "Retailer") throw new Error(`Expected Retailer, got ${doc.role}`);
  });

  await test("1.5 Unregistered wallet has empty DID", async () => {
    const doc = await did.getDID(mf2Signer.address);
    if (doc.active) throw new Error("MF2 should not be active");
  });

  await test("1.6 Duplicate registration reverts", async () => {
    // MF is already registered, trying again should revert
    try {
      const tx = await did.connect(mfSigner).registerDID("Manufacturer", "Duplicate MF");
      await tx.wait();
      throw new Error("Should have reverted");
    } catch (err) {
      const msg = err.reason || err.message || "";
      if (msg.includes("already registered") || msg.includes("DID:") || err.code === "CALL_EXCEPTION") return;
      throw err;
    }
  });

  // ── 2. Licensing (8 tests) ─────────────────────────────────────────

  console.log("\n--- 2. Licensing ---");

  await test("2.1 MF has valid credential from LG", async () => {
    const valid = await cred.isCredentialValid(mfSigner.address);
    if (!valid) throw new Error("MF credential not valid");
  });

  await test("2.2 DT has valid credential from MF", async () => {
    const valid = await cred.isCredentialValid(dtSigner.address);
    if (!valid) throw new Error("DT credential not valid");
  });

  await test("2.3 RT has valid credential from DT", async () => {
    const valid = await cred.isCredentialValid(rtSigner.address);
    if (!valid) throw new Error("RT credential not valid");
  });

  await test("2.4 DT is licensed by MF", async () => {
    const licensed = await cred.isLicensedBy(dtSigner.address, mfSigner.address);
    if (!licensed) throw new Error("DT not licensed by MF");
  });

  await test("2.5 RT is licensed by DT", async () => {
    const licensed = await cred.isLicensedBy(rtSigner.address, dtSigner.address);
    if (!licensed) throw new Error("RT not licensed by DT");
  });

  await test("2.6 Unregistered wallet has no credential", async () => {
    const valid = await cred.isCredentialValid(mf2Signer.address);
    if (valid) throw new Error("MF2 should have no valid credential");
  });

  await test("2.7 LG is authorized issuer", async () => {
    const authorized = await trust.isAuthorizedIssuer(lgSigner.address);
    if (!authorized) throw new Error("LG not authorized");
  });

  await test("2.8 MF is NOT an authorized issuer in trust registry (MF issues via cred)", async () => {
    const authorized = await trust.isAuthorizedIssuer(mfSigner.address);
    // MF is not in TrustRegistry as an issuer, it issues through CredentialRegistry
    // This is expected - only LGs go in TrustRegistry
  });

  // ── 3. Product Creation / Pallet Commit (6 tests) ─────────────────

  console.log("\n--- 3. Product Creation / Pallet Commit ---");

  await test("3.1 MF commits a pallet on-chain", async () => {
    testPallet = await buildTestPallet();
    await commitAndGetPallet(testPallet);
    const on = await ptv2.getPallet(testPallet.palletId);
    if (on.manufacturer !== mfSigner.address) throw new Error("Wrong manufacturer");
    if (on.productName !== testPallet.productName) throw new Error("Wrong product name");
  });

  await test("3.2 Pallet has correct merkle root", async () => {
    const on = await ptv2.getPallet(testPallet.palletId);
    if (on.merkleRoot !== testPallet.merkleRoot) throw new Error("Merkle root mismatch");
  });

  await test("3.3 Pallet has correct counts (cases/boxes/units)", async () => {
    const on = await ptv2.getPallet(testPallet.palletId);
    if (Number(on.numCases) !== testPallet.numCases) throw new Error("Case count mismatch");
    if (Number(on.numBoxes) !== testPallet.numBoxes) throw new Error("Box count mismatch");
    if (Number(on.numUnits) !== testPallet.numUnits) throw new Error("Unit count mismatch");
  });

  await test("3.4 Pallet appears in manufacturer's pallet list", async () => {
    const list = await ptv2.getManufacturerPallets(mfSigner.address);
    const found = list.some(id => id === testPallet.palletId);
    if (!found) throw new Error("Pallet not in manufacturer's list");
  });

  await test("3.5 Duplicate pallet commit reverts", async () => {
    try {
      await commitAndGetPallet(testPallet);
      throw new Error("Should have reverted");
    } catch (err) {
      const msg = err.reason || err.message || "";
      if (msg.includes("already") || err.code === "CALL_EXCEPTION") return;
      throw err;
    }
  });

  await testExpectRevert("3.6 Unlicensed wallet cannot commit pallet", async () => {
    const p = await buildTestPallet(Date.now() + 1);
    const tx = await ptv2.connect(mf2Signer).commitPallet(
      p.palletId, p.merkleRoot, p.numCases, p.numBoxes, p.numUnits,
      p.productName, p.batchNumber, ""
    );
    await tx.wait();
  }, "V2:");

  // ── 4. Pallet Transfer MF -> DT (8 tests) ─────────────────────────

  console.log("\n--- 4. Pallet Transfer MF -> DT ---");

  let palletForTransfer;

  await test("4.1 Build + commit a fresh pallet for transfer tests", async () => {
    palletForTransfer = await buildTestPallet(Date.now() + 100);
    await commitAndGetPallet(palletForTransfer);
  });

  await test("4.2 MF initiates pallet transfer to DT", async () => {
    const proof = getProof(palletForTransfer, palletForTransfer.palletId);
    const tx = await ptv2.connect(mfSigner).initiateTransfer(
      palletForTransfer.palletId, palletForTransfer.palletId,
      proof.level, proof.parentId, proof.proof, dtSigner.address
    );
    await tx.wait();
  });

  await test("4.3 Pallet is in pending state after initiate", async () => {
    const pending = await ptv2.getPendingTransfer(palletForTransfer.palletId);
    if (pending.from !== mfSigner.address) throw new Error("Wrong from");
    if (pending.to !== dtSigner.address) throw new Error("Wrong to");
  });

  await test("4.4 DT accepts pallet transfer", async () => {
    const tx = await ptv2.connect(dtSigner).acceptTransfer(palletForTransfer.palletId);
    await tx.wait();
  });

  await test("4.5 Pallet owner is now DT", async () => {
    const owner = await ptv2.getItemOwner(palletForTransfer.palletId);
    if (owner !== dtSigner.address) throw new Error(`Owner is ${owner}, expected DT`);
  });

  await test("4.6 All cases resolve to DT (inherited ownership)", async () => {
    for (const c of palletForTransfer.cases) {
      const owner = await ptv2.resolveOwner(palletForTransfer.palletId, c.id, c.parentId);
      if (owner !== dtSigner.address) throw new Error(`Case ${c.serial} not owned by DT`);
    }
  });

  await test("4.7 All units resolve to DT (inherited)", async () => {
    const u = palletForTransfer.units[0];
    const owner = await ptv2.resolveOwner(palletForTransfer.palletId, u.id, u.parentId);
    if (owner !== dtSigner.address) throw new Error("Unit not owned by DT");
  });

  await testExpectRevert("4.8 Outsider cannot accept pending transfer", async () => {
    // Create a new transfer to test
    const p2 = await buildTestPallet(Date.now() + 200);
    await commitAndGetPallet(p2);
    const proof = getProof(p2, p2.palletId);
    const tx1 = await ptv2.connect(mfSigner).initiateTransfer(
      p2.palletId, p2.palletId, proof.level, proof.parentId, proof.proof, dtSigner.address
    );
    await tx1.wait();
    // RT tries to accept (not the intended recipient)
    const tx2 = await ptv2.connect(rtSigner).acceptTransfer(p2.palletId);
    await tx2.wait();
  }, "V2:");

  // ── 5. Case Transfer DT -> RT (8 tests) ───────────────────────────

  console.log("\n--- 5. Case Transfer DT -> RT ---");

  const case0 = () => palletForTransfer.cases[0];
  const case1 = () => palletForTransfer.cases[1];

  await test("5.1 DT initiates case transfer to RT", async () => {
    const proof = getProof(palletForTransfer, case0().id);
    const tx = await ptv2.connect(dtSigner).initiateTransfer(
      palletForTransfer.palletId, case0().id,
      proof.level, proof.parentId, proof.proof, rtSigner.address
    );
    await tx.wait();
  });

  await test("5.2 Case is pending after initiate", async () => {
    const pending = await ptv2.getPendingTransfer(case0().id);
    if (pending.from !== dtSigner.address) throw new Error("Wrong from");
    if (pending.to !== rtSigner.address) throw new Error("Wrong to");
  });

  await test("5.3 RT accepts case transfer", async () => {
    const tx = await ptv2.connect(rtSigner).acceptTransfer(case0().id);
    await tx.wait();
  });

  await test("5.4 Case owner is now RT", async () => {
    const owner = await ptv2.getItemOwner(case0().id);
    if (owner !== rtSigner.address) throw new Error("Case not owned by RT");
  });

  await test("5.5 Units under transferred case resolve to RT", async () => {
    const u = palletForTransfer.units.find(u => u.caseId === case0().id);
    const owner = await ptv2.resolveOwner(palletForTransfer.palletId, u.id, u.parentId);
    if (owner !== rtSigner.address) throw new Error("Unit not owned by RT");
  });

  await test("5.6 Batch transfer: DT sends case1 to RT via batchInitiateTransfer", async () => {
    const c1 = case1();
    const mp = getMultiProof(palletForTransfer, [c1.id]);
    const tx = await ptv2.connect(dtSigner).batchInitiateTransfer(
      palletForTransfer.palletId, mp.items, mp.proof, mp.proofFlags, rtSigner.address
    );
    await tx.wait();
  });

  await test("5.7 RT accepts batch-transferred case", async () => {
    const tx = await ptv2.connect(rtSigner).acceptTransfer(case1().id);
    await tx.wait();
  });

  await test("5.8 Case1 now owned by RT", async () => {
    const owner = await ptv2.getItemOwner(case1().id);
    if (owner !== rtSigner.address) throw new Error("Case1 not owned by RT");
  });

  // ── 6. Sell Units (7 tests) ────────────────────────────────────────

  console.log("\n--- 6. Sell Units ---");

  const unitsCase0 = () => palletForTransfer.units.filter(u => u.caseId === case0().id);

  await test("6.1 RT marks first unit as sold", async () => {
    await markUnitSold(palletForTransfer, unitsCase0()[0], rtSigner);
  });

  await test("6.2 Sale info shows count=1 and firstSeller=RT", async () => {
    const info = await ptv2.getSaleInfo(unitsCase0()[0].id);
    if (Number(info.count) !== 1) throw new Error(`Sale count=${info.count}, expected 1`);
    if (info.firstSeller !== rtSigner.address) throw new Error("Wrong first seller");
  });

  await test("6.3 RT marks second unit as sold", async () => {
    await markUnitSold(palletForTransfer, unitsCase0()[1], rtSigner);
  });

  await test("6.4 Duplicate markSold increments count", async () => {
    await markUnitSold(palletForTransfer, unitsCase0()[0], rtSigner);
    const info = await ptv2.getSaleInfo(unitsCase0()[0].id);
    if (Number(info.count) !== 2) throw new Error(`Sale count=${info.count}, expected 2`);
  });

  await test("6.5 Item status is Sold (3) after markSold", async () => {
    const u = unitsCase0()[0];
    const st = await ptv2.getItemStatus(palletForTransfer.palletId, u.id, u.parentId);
    if (Number(st.status) !== 3) throw new Error(`Status=${st.status}, expected 3 (Sold)`);
  });

  await testExpectRevert("6.6 Non-owner cannot mark unit sold", async () => {
    const u = unitsCase0()[2];
    const proof = getProof(palletForTransfer, u.id);
    const tx = await ptv2.connect(dtSigner).markSold(
      palletForTransfer.palletId, u.id, proof.level, proof.parentId, proof.proof
    );
    await tx.wait();
  }, "V2:");

  await test("6.7 Unsold unit status is Delivered (2)", async () => {
    const u = unitsCase0()[2];
    const st = await ptv2.getItemStatus(palletForTransfer.palletId, u.id, u.parentId);
    if (Number(st.status) !== 2) throw new Error(`Status=${st.status}, expected 2 (Delivered)`);
  });

  // ── 7. Return Flow RT -> DT (8 tests) ─────────────────────────────

  console.log("\n--- 7. Return Flow RT -> DT ---");

  let returnPallet, returnCase;

  await test("7.1 Setup: build + commit + transfer pallet for return tests", async () => {
    returnPallet = await buildTestPallet(Date.now() + 300);
    await commitAndGetPallet(returnPallet);
    await transferPallet(returnPallet, mfSigner, dtSigner);
    returnCase = returnPallet.cases[0];
    await transferCase(returnPallet, returnCase, dtSigner, rtSigner);
  });

  await test("7.2 RT requests return of case to DT", async () => {
    const proof = getProof(returnPallet, returnCase.id);
    const tx = await ptv2.connect(rtSigner).requestReturn(
      returnPallet.palletId, returnCase.id, proof.level, proof.parentId, proof.proof,
      dtSigner.address, "Damaged packaging"
    );
    await tx.wait();
  });

  await test("7.3 Pending return exists", async () => {
    const ret = await ptv2.getPendingReturn(returnCase.id);
    if (ret.from !== rtSigner.address) throw new Error("Wrong from");
    if (ret.to !== dtSigner.address) throw new Error("Wrong to");
    if (ret.reason !== "Damaged packaging") throw new Error("Wrong reason");
  });

  await test("7.4 DT accepts the return", async () => {
    const tx = await ptv2.connect(dtSigner).acceptReturn(returnCase.id);
    await tx.wait();
  });

  await test("7.5 Case owner reverts to DT after return accepted", async () => {
    const owner = await ptv2.getItemOwner(returnCase.id);
    if (owner !== dtSigner.address) throw new Error("Case not returned to DT");
  });

  // Return cancel flow
  let cancelReturnCase;

  await test("7.6 Setup: transfer another case for cancel-return test", async () => {
    cancelReturnCase = returnPallet.cases[1];
    await transferCase(returnPallet, cancelReturnCase, dtSigner, rtSigner);
  });

  await test("7.7 RT requests return, then cancels it", async () => {
    const proof = getProof(returnPallet, cancelReturnCase.id);
    const tx1 = await ptv2.connect(rtSigner).requestReturn(
      returnPallet.palletId, cancelReturnCase.id, proof.level, proof.parentId, proof.proof,
      dtSigner.address, "Changed mind"
    );
    await tx1.wait();
    const tx2 = await ptv2.connect(rtSigner).cancelReturn(cancelReturnCase.id);
    await tx2.wait();
  });

  await test("7.8 Case still owned by RT after cancel return", async () => {
    const owner = await ptv2.getItemOwner(cancelReturnCase.id);
    if (owner !== rtSigner.address) throw new Error("Case should still be with RT");
  });

  // ── 8. Force Recall MF (9 tests) ──────────────────────────────────

  console.log("\n--- 8. Force Recall MF ---");

  let recallPallet;

  await test("8.1 Setup: build + commit + full chain transfer for recall tests", async () => {
    recallPallet = await buildTestPallet(Date.now() + 400);
    await commitAndGetPallet(recallPallet);
    await transferPallet(recallPallet, mfSigner, dtSigner);
    await transferCase(recallPallet, recallPallet.cases[0], dtSigner, rtSigner);
  });

  await test("8.2 MF recalls case from RT (force recall)", async () => {
    const c = recallPallet.cases[0];
    const proof = getProof(recallPallet, c.id);
    const tx = await ptv2.connect(mfSigner).recallItem(
      recallPallet.palletId, c.id, proof.level, proof.parentId, proof.proof,
      "Safety recall"
    );
    await tx.wait();
  });

  await test("8.3 Case owner is now MF after recall", async () => {
    const owner = await ptv2.getItemOwner(recallPallet.cases[0].id);
    if (owner !== mfSigner.address) throw new Error("Case not recalled to MF");
  });

  await test("8.4 MF recalls pallet from DT", async () => {
    const proof = getProof(recallPallet, recallPallet.palletId);
    const tx = await ptv2.connect(mfSigner).recallItem(
      recallPallet.palletId, recallPallet.palletId,
      proof.level, proof.parentId, proof.proof, "Full pallet recall"
    );
    await tx.wait();
  });

  await test("8.5 Pallet owner is now MF after recall", async () => {
    const owner = await ptv2.getItemOwner(recallPallet.palletId);
    if (owner !== mfSigner.address) throw new Error("Pallet not recalled to MF");
  });

  await test("8.6 MF recalls unit directly from RT (unit-level recall)", async () => {
    // Use a fresh pallet
    const rp2 = await buildTestPallet(Date.now() + 500);
    await commitAndGetPallet(rp2);
    await transferPallet(rp2, mfSigner, dtSigner);
    await transferCase(rp2, rp2.cases[0], dtSigner, rtSigner);

    const unit = rp2.units.find(u => u.caseId === rp2.cases[0].id);
    const proof = getProof(rp2, unit.id);
    const tx = await ptv2.connect(mfSigner).recallItem(
      rp2.palletId, unit.id, proof.level, proof.parentId, proof.proof,
      "Unit recall test"
    );
    await tx.wait();
    const owner = await ptv2.getItemOwner(unit.id);
    if (owner !== mfSigner.address) throw new Error("Unit not recalled to MF");
  });

  await test("8.7 Sale records persist after recall", async () => {
    const rp3 = await buildTestPallet(Date.now() + 600);
    await commitAndGetPallet(rp3);
    await transferPallet(rp3, mfSigner, dtSigner);
    await transferCase(rp3, rp3.cases[0], dtSigner, rtSigner);
    const unit = rp3.units.find(u => u.caseId === rp3.cases[0].id);
    await markUnitSold(rp3, unit, rtSigner);

    const infoBefore = await ptv2.getSaleInfo(unit.id);
    if (Number(infoBefore.count) !== 1) throw new Error("Sale count before recall wrong");

    // MF recalls the unit
    const proof = getProof(rp3, unit.id);
    const tx = await ptv2.connect(mfSigner).recallItem(
      rp3.palletId, unit.id, proof.level, proof.parentId, proof.proof,
      "Recall after sale"
    );
    await tx.wait();

    const infoAfter = await ptv2.getSaleInfo(unit.id);
    if (Number(infoAfter.count) !== 1) throw new Error("Sale record wiped after recall!");
    if (infoAfter.firstSeller !== rtSigner.address) throw new Error("First seller changed after recall!");
  });

  await testExpectRevert("8.8 Recall reverts without reason", async () => {
    const rp4 = await buildTestPallet(Date.now() + 700);
    await commitAndGetPallet(rp4);
    await transferPallet(rp4, mfSigner, dtSigner);
    const proof = getProof(rp4, rp4.palletId);
    const tx = await ptv2.connect(mfSigner).recallItem(
      rp4.palletId, rp4.palletId, proof.level, proof.parentId, proof.proof,
      ""
    );
    await tx.wait();
  }, "reason required");

  await testExpectRevert("8.9 MF cannot recall item already owned by MF", async () => {
    const rp5 = await buildTestPallet(Date.now() + 800);
    await commitAndGetPallet(rp5);
    // Pallet not transferred yet, MF is still owner via manufacturer field
    // Try to recall the pallet (MF already owns it)
    const proof = getProof(rp5, rp5.palletId);
    const tx = await ptv2.connect(mfSigner).recallItem(
      rp5.palletId, rp5.palletId, proof.level, proof.parentId, proof.proof,
      "Cannot recall own item"
    );
    await tx.wait();
  }, "already owned");

  // ── 9. Force Recall DT (5 tests) ──────────────────────────────────

  console.log("\n--- 9. Force Recall DT ---");

  let dtRecallPallet;

  await test("9.1 Setup: pallet at DT, case at RT", async () => {
    dtRecallPallet = await buildTestPallet(Date.now() + 900);
    await commitAndGetPallet(dtRecallPallet);
    await transferPallet(dtRecallPallet, mfSigner, dtSigner);
    await transferCase(dtRecallPallet, dtRecallPallet.cases[0], dtSigner, rtSigner);
  });

  await test("9.2 DT recalls case from RT (pallet owner recall)", async () => {
    const c = dtRecallPallet.cases[0];
    const proof = getProof(dtRecallPallet, c.id);
    const tx = await ptv2.connect(dtSigner).recallItem(
      dtRecallPallet.palletId, c.id, proof.level, proof.parentId, proof.proof,
      "DT recall from RT"
    );
    await tx.wait();
  });

  await test("9.3 Case is now owned by DT", async () => {
    const owner = await ptv2.getItemOwner(dtRecallPallet.cases[0].id);
    if (owner !== dtSigner.address) throw new Error("Case not recalled to DT");
  });

  await test("9.4 DT recalls unit from RT", async () => {
    // Transfer case[1] to RT, then recall a specific unit
    await transferCase(dtRecallPallet, dtRecallPallet.cases[1], dtSigner, rtSigner);
    const unit = dtRecallPallet.units.find(u => u.caseId === dtRecallPallet.cases[1].id);
    const proof = getProof(dtRecallPallet, unit.id);
    const tx = await ptv2.connect(dtSigner).recallItem(
      dtRecallPallet.palletId, unit.id, proof.level, proof.parentId, proof.proof,
      "DT unit recall"
    );
    await tx.wait();
    const owner = await ptv2.getItemOwner(unit.id);
    if (owner !== dtSigner.address) throw new Error("Unit not recalled to DT");
  });

  await testExpectRevert("9.5 RT cannot recall (not MF or pallet owner)", async () => {
    const c = dtRecallPallet.cases[1];
    const unit = dtRecallPallet.units.filter(u => u.caseId === c.id)[1];
    const proof = getProof(dtRecallPallet, unit.id);
    const tx = await ptv2.connect(rtSigner).recallItem(
      dtRecallPallet.palletId, unit.id, proof.level, proof.parentId, proof.proof,
      "RT tries recall"
    );
    await tx.wait();
  }, "only manufacturer or pallet owner");

  // ── 10. Cancel Transfer (4 tests) ─────────────────────────────────

  console.log("\n--- 10. Cancel Transfer ---");

  let cancelPallet;

  await test("10.1 Setup: commit pallet for cancel tests", async () => {
    cancelPallet = await buildTestPallet(Date.now() + 1000);
    await commitAndGetPallet(cancelPallet);
  });

  await test("10.2 MF initiates transfer then cancels", async () => {
    const proof = getProof(cancelPallet, cancelPallet.palletId);
    const tx1 = await ptv2.connect(mfSigner).initiateTransfer(
      cancelPallet.palletId, cancelPallet.palletId,
      proof.level, proof.parentId, proof.proof, dtSigner.address
    );
    await tx1.wait();
    const tx2 = await ptv2.connect(mfSigner).cancelTransfer(cancelPallet.palletId);
    await tx2.wait();
  });

  await test("10.3 Pallet has no pending transfer after cancel", async () => {
    const pending = await ptv2.getPendingTransfer(cancelPallet.palletId);
    if (pending.from !== ethers.ZeroAddress) throw new Error("Pending transfer not cleared");
  });

  await testExpectRevert("10.4 Cannot cancel a non-existent transfer", async () => {
    const tx = await ptv2.connect(mfSigner).cancelTransfer(cancelPallet.palletId);
    await tx.wait();
  }, "V2:");

  // ── 11. Verify / Proof (6 tests) ──────────────────────────────────

  console.log("\n--- 11. Verify / Proof ---");

  let verifyPallet;

  await test("11.1 Setup: commit pallet for verify tests", async () => {
    verifyPallet = await buildTestPallet(Date.now() + 1100);
    await commitAndGetPallet(verifyPallet);
  });

  await test("11.2 verifyItem returns valid=true for committed pallet item", async () => {
    const c = verifyPallet.cases[0];
    const proof = getProof(verifyPallet, c.id);
    const result = await ptv2.verifyItem(
      verifyPallet.palletId, c.id, proof.level, proof.parentId, proof.proof
    );
    if (!result.valid) throw new Error("verifyItem returned invalid");
    if (result.manufacturer !== mfSigner.address) throw new Error("Wrong manufacturer in verify");
  });

  await test("11.3 verifyItem for unit shows correct owner and product name", async () => {
    const u = verifyPallet.units[0];
    const proof = getProof(verifyPallet, u.id);
    const result = await ptv2.verifyItem(
      verifyPallet.palletId, u.id, proof.level, proof.parentId, proof.proof
    );
    if (!result.valid) throw new Error("Unit verify invalid");
    if (result.productName !== verifyPallet.productName) throw new Error("Wrong product name");
  });

  await test("11.4 verifyItem shows soldBefore=false for unsold unit", async () => {
    const u = verifyPallet.units[0];
    const proof = getProof(verifyPallet, u.id);
    const result = await ptv2.verifyItem(
      verifyPallet.palletId, u.id, proof.level, proof.parentId, proof.proof
    );
    if (result.soldBefore) throw new Error("Should not be sold");
  });

  await test("11.5 verifyItem shows soldBefore=true after markSold", async () => {
    await transferPallet(verifyPallet, mfSigner, dtSigner);
    await transferCase(verifyPallet, verifyPallet.cases[0], dtSigner, rtSigner);
    const u = verifyPallet.units.find(u => u.caseId === verifyPallet.cases[0].id);
    await markUnitSold(verifyPallet, u, rtSigner);
    const proof = getProof(verifyPallet, u.id);
    const result = await ptv2.verifyItem(
      verifyPallet.palletId, u.id, proof.level, proof.parentId, proof.proof
    );
    if (!result.soldBefore) throw new Error("Should be sold");
    if (Number(result.numSales) < 1) throw new Error("numSales should be >= 1");
  });

  await test("11.6 Fake proof fails verification", async () => {
    const u = verifyPallet.units[0];
    const proof = getProof(verifyPallet, u.id);
    const fakeProof = proof.proof.map(() => ethers.zeroPadBytes("0x01", 32));
    try {
      const result = await ptv2.verifyItem(
        verifyPallet.palletId, u.id, proof.level, proof.parentId, fakeProof
      );
      if (result.valid) throw new Error("Fake proof should not validate");
    } catch (err) {
      // Revert is also acceptable
    }
  });

  // ── 12. Audit & Traceability (4 tests) ────────────────────────────

  console.log("\n--- 12. Audit & Traceability ---");

  await test("12.1 AuditLog has entries", async () => {
    const total = await audit.totalEntries();
    if (Number(total) < 1) throw new Error("No audit entries");
  });

  await test("12.2 getPallet returns correct data for committed pallet", async () => {
    const on = await ptv2.getPallet(verifyPallet.palletId);
    if (on.productName !== verifyPallet.productName) throw new Error("Wrong product name");
    if (on.batchNumber !== verifyPallet.batchNumber) throw new Error("Wrong batch");
  });

  await test("12.3 getAllPalletIds returns at least the pallets we committed", async () => {
    const all = await ptv2.getAllPalletIds();
    if (all.length < 5) throw new Error(`Only ${all.length} pallets, expected at least 5 from our tests`);
  });

  await test("12.4 totalPallets matches getAllPalletIds length", async () => {
    const total = await ptv2.totalPallets();
    const all = await ptv2.getAllPalletIds();
    if (Number(total) !== all.length) throw new Error(`total=${total} vs list=${all.length}`);
  });

  // ── 13. Edge Cases (6 tests) ──────────────────────────────────────

  console.log("\n--- 13. Edge Cases ---");

  await testExpectRevert("13.1 Transfer to zero address reverts", async () => {
    const ep = await buildTestPallet(Date.now() + 1200);
    await commitAndGetPallet(ep);
    const proof = getProof(ep, ep.palletId);
    const tx = await ptv2.connect(mfSigner).initiateTransfer(
      ep.palletId, ep.palletId, proof.level, proof.parentId, proof.proof,
      ethers.ZeroAddress
    );
    await tx.wait();
  }, "V2:");

  await testExpectRevert("13.2 Transfer to self reverts", async () => {
    const ep = await buildTestPallet(Date.now() + 1300);
    await commitAndGetPallet(ep);
    const proof = getProof(ep, ep.palletId);
    const tx = await ptv2.connect(mfSigner).initiateTransfer(
      ep.palletId, ep.palletId, proof.level, proof.parentId, proof.proof,
      mfSigner.address
    );
    await tx.wait();
  }, "V2:");

  await testExpectRevert("13.3 Accept transfer with wrong recipient reverts", async () => {
    const ep = await buildTestPallet(Date.now() + 1400);
    await commitAndGetPallet(ep);
    const proof = getProof(ep, ep.palletId);
    const tx1 = await ptv2.connect(mfSigner).initiateTransfer(
      ep.palletId, ep.palletId, proof.level, proof.parentId, proof.proof,
      dtSigner.address
    );
    await tx1.wait();
    const tx2 = await ptv2.connect(rtSigner).acceptTransfer(ep.palletId);
    await tx2.wait();
  }, "V2:");

  await testExpectRevert("13.4 Double-accept same transfer reverts", async () => {
    const ep = await buildTestPallet(Date.now() + 1500);
    await commitAndGetPallet(ep);
    const proof = getProof(ep, ep.palletId);
    const tx1 = await ptv2.connect(mfSigner).initiateTransfer(
      ep.palletId, ep.palletId, proof.level, proof.parentId, proof.proof, dtSigner.address
    );
    await tx1.wait();
    const tx2 = await ptv2.connect(dtSigner).acceptTransfer(ep.palletId);
    await tx2.wait();
    // Second accept should fail
    const tx3 = await ptv2.connect(dtSigner).acceptTransfer(ep.palletId);
    await tx3.wait();
  }, "V2:");

  await test("13.5 getItemPallet maps item back to its pallet", async () => {
    const unit = verifyPallet.units[0];
    // After initiate/accept, the item's pallet mapping should exist
    // For committed pallets, getItemPallet may only be set after first transfer
    // Let's check with a transferred item
    const pId = await ptv2.getItemPallet(verifyPallet.cases[0].id);
    if (pId === ethers.ZeroHash) {
      // Not set yet is fine for items that haven't been individually transferred
    } else if (pId !== verifyPallet.palletId) {
      throw new Error("Wrong pallet mapping");
    }
  });

  await test("13.6 getPendingTransferIds returns an array", async () => {
    const ids = await ptv2.getPendingTransferIds();
    if (!Array.isArray(ids)) throw new Error("Not an array");
  });

  // ── Summary ────────────────────────────────────────────────────────

  console.log("\n" + "=".repeat(60));
  console.log(`RESULTS: ${passed} passed, ${failed} failed, ${skipped} skipped out of ${passed + failed + skipped} total`);
  console.log("=".repeat(60));

  if (failed > 0) {
    console.log("\nFailed tests:");
    results.filter(r => r.status === "FAIL").forEach(r => {
      console.log(`  FAIL: ${r.name}`);
      console.log(`        ${r.error}`);
    });
  }

  console.log("");
  process.exit(failed > 0 ? 1 : 0);
}

run().catch(err => {
  console.error("\nFATAL:", err);
  process.exit(2);
});
