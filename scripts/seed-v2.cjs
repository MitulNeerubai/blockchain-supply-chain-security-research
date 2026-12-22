/**
 * Seed script for ProductTransferV2 on live Besu chain.
 *
 * ALL 14 actors are PRE-REGISTERED by user manually:
 *   2 LGs, 4 MFs, 4 DTs, 4 RTs (from demo-wallets.json)
 *
 * This script:
 *   1. Registers all 14 actors (LGs, MFs, DTs, RTs) + authorizes LGs
 *   2. Issues credentials (full licensing chain: LG->MF->DT->RT)
 *   3. Creates 30 pallets showing products at every supply chain stage
 *   4. Multi-MF distributors: DT[0] from MF[0]+MF[1], DT[1] from MF[1]+MF[2],
 *      DT[2] from MF[3], DT[3] from MF[3]
 *
 * Run:  ALLOW_BESU=1 npx hardhat run scripts/seed-v2.cjs --network besu
 */

const fs = require("fs");
const path = require("path");
const hre = require("hardhat");
const { ethers } = hre;
const dep = require("../src/deployment.json");
const keys = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "demo-wallets.json"), "utf8"));
const {
  buildPallet, getProof, getMultiProof, generateMfSecret, serializeForIPFS,
} = require("./merkle-utils.cjs");

const IPFS_UPLOAD_URL = "https://blockchain.didlab.org/api/ipfs/add";

function sha256hex(buf) {
  return require("crypto").createHash("sha256").update(buf).digest("hex");
}

async function uploadPlainToIPFS(wallet, jsonObj) {
  const payload = Buffer.from(JSON.stringify(jsonObj));
  const sha = sha256hex(payload);
  const address = ethers.getAddress(wallet.address);
  const timestamp = Math.floor(Date.now() / 1000);
  const msg = `Authorize DIDLab IPFS publish\nAddress:${address}\nTimestamp:${timestamp}\nSHA256:${sha}\nSize:${payload.length}`;
  const signature = await wallet.signMessage(msg);

  const form = new FormData();
  form.append("file", new Blob([payload], { type: "application/octet-stream" }), `pallet-${Date.now()}.json`);
  form.append("pin", "true");
  form.append("wrapWithDirectory", "false");
  form.append("address", address);
  form.append("timestamp", String(timestamp));
  form.append("signature", signature);
  form.append("sha256", sha);
  form.append("sizeBytes", String(payload.length));

  const res = await fetch(IPFS_UPLOAD_URL, { method: "POST", body: form });
  if (!res.ok) throw new Error(`IPFS upload failed (${res.status}): ${await res.text()}`);
  const data = await res.json();
  const cid = data.cid || data.Hash || data.hash || data.CID;
  if (!cid) throw new Error("IPFS upload returned no CID: " + JSON.stringify(data));
  return cid;
}

async function main() {
  const NET = hre.network.name;
  if (NET === "besu" && process.env.ALLOW_BESU !== "1") {
    console.error("Pass ALLOW_BESU=1 to write to the live Besu chain.");
    process.exit(1);
  }

  const provider = ethers.provider;
  const [root] = await ethers.getSigners();
  if (!root) throw new Error("No deployer account. Set PRIVATE_KEY_ROOTGA in .env");
  const C = (k, s) => new ethers.Contract(dep.contracts[k].address, dep.contracts[k].abi, s);
  const expiresAt = (await provider.getBlock("latest")).timestamp + 365 * 86400;

  console.log(`Network: ${NET}`);
  console.log(`RootGA: ${root.address}`);
  console.log(`PTV2: ${dep.contracts.ptv2.address}\n`);

  const wallet = entry => new ethers.Wallet(entry.privateKey, provider);
  const lgW = keys.lg.map(wallet);
  const mfW = keys.mf.map(wallet);
  const dtW = keys.dt.map(wallet);
  const rtW = keys.rt.map(wallet);

  // All 14 wallets
  const usedWallets = [...lgW, ...mfW, ...dtW, ...rtW];

  // ── Fund wallets ───────────────────────────────────────────────────────
  const fee = await provider.getFeeData();
  const needFund = (fee.gasPrice ?? fee.maxFeePerGas ?? 0n) > 0n;
  const FUND = process.env.FUND_ETH || "0.05";
  if (needFund) {
    const per = ethers.parseEther(FUND);
    console.log(`Funding wallets with ${FUND} ETH each...`);
    for (const w of usedWallets) {
      const bal = await provider.getBalance(w.address);
      if (bal < per / 2n) {
        const tx = await root.sendTransaction({ to: w.address, value: per });
        await tx.wait();
        console.log(`  Funded ${w.address.slice(0, 10)}...`);
      }
    }
  }

  // ── Idempotent helper ──────────────────────────────────────────────────
  async function tryTx(label, txPromise) {
    try {
      const tx = await txPromise;
      await tx.wait();
      console.log(`  OK: ${label}`);
      return true;
    } catch (e) {
      const reason = e.message?.match(/reverted \((.*?)\)/)?.[1] || e.shortMessage || e.message?.slice(0, 80);
      console.log(`  SKIP: ${label} (${reason})`);
      return false;
    }
  }

  // ══════════════════════════════════════════════════════════════════════
  // 1. Register all 14 actors
  // ══════════════════════════════════════════════════════════════════════
  console.log("\n1. Registering actors...");

  // Register LGs and authorize as issuers
  for (let i = 0; i < keys.lg.length; i++) {
    await tryTx(`LG: ${keys.lg[i].name}`, C("did", root).registerLocalGovt(lgW[i].address, keys.lg[i].name, keys.lg[i].region));
    await tryTx(`Authorize LG${i}`, C("trust", root).authorizeIssuer(lgW[i].address, "LocalGovt"));
  }

  // Register MFs
  for (let i = 0; i < keys.mf.length; i++) {
    await tryTx(`MF: ${keys.mf[i].name}`, C("did", mfW[i]).registerDID("Manufacturer", keys.mf[i].name));
  }

  // Register DTs
  for (let i = 0; i < keys.dt.length; i++) {
    await tryTx(`DT: ${keys.dt[i].name}`, C("did", dtW[i]).registerDID("Distributor", keys.dt[i].name));
  }

  // Register RTs
  for (let i = 0; i < keys.rt.length; i++) {
    await tryTx(`RT: ${keys.rt[i].name}`, C("did", rtW[i]).registerDID("Retailer", keys.rt[i].name));
  }

  // ══════════════════════════════════════════════════════════════════════
  // 2. Issue credentials (licensing)
  // ══════════════════════════════════════════════════════════════════════
  console.log("\n2. Issuing credentials...");

  // LG -> MF licensing (ManufacturingLicense)
  // Jackson County LG licenses MF and Heartland Beef
  await tryTx("LG0 -> MF0 (MF)", C("cred", lgW[0]).issueCredential(mfW[0].address, expiresAt));
  await tryTx("LG0 -> MF1 (Heartland)", C("cred", lgW[0]).issueCredential(mfW[1].address, expiresAt));
  // Greene County LG licenses Ozark Valley Ranch and Show-Me Meats
  await tryTx("LG1 -> MF2 (Ozark)", C("cred", lgW[1]).issueCredential(mfW[2].address, expiresAt));
  await tryTx("LG1 -> MF3 (Show-Me)", C("cred", lgW[1]).issueCredential(mfW[3].address, expiresAt));

  // MF -> DT licensing (TradeLicense)
  await tryTx("MF0 -> DT0", C("cred", mfW[0]).issueCredential(dtW[0].address, expiresAt));
  await tryTx("MF1 -> DT0", C("cred", mfW[1]).issueCredential(dtW[0].address, expiresAt));
  await tryTx("MF1 -> DT1", C("cred", mfW[1]).issueCredential(dtW[1].address, expiresAt));
  await tryTx("MF2 -> DT1", C("cred", mfW[2]).issueCredential(dtW[1].address, expiresAt));
  await tryTx("MF3 -> DT2 (Gateway)", C("cred", mfW[3]).issueCredential(dtW[2].address, expiresAt));
  await tryTx("MF3 -> DT3 (Crossroads)", C("cred", mfW[3]).issueCredential(dtW[3].address, expiresAt));

  // DT -> RT licensing (TradeLicense)
  await tryTx("DT0 -> RT0", C("cred", dtW[0]).issueCredential(rtW[0].address, expiresAt));
  await tryTx("DT0 -> RT1", C("cred", dtW[0]).issueCredential(rtW[1].address, expiresAt));
  await tryTx("DT1 -> RT1", C("cred", dtW[1]).issueCredential(rtW[1].address, expiresAt));
  await tryTx("DT1 -> RT2", C("cred", dtW[1]).issueCredential(rtW[2].address, expiresAt));
  await tryTx("DT2 -> RT3 (Main St)", C("cred", dtW[2]).issueCredential(rtW[3].address, expiresAt));
  await tryTx("DT3 -> RT3 (Main St)", C("cred", dtW[3]).issueCredential(rtW[3].address, expiresAt));

  // ══════════════════════════════════════════════════════════════════════
  // 3. Create 30 pallets and move through supply chain
  // ══════════════════════════════════════════════════════════════════════
  console.log("\n3. Creating pallets and moving through supply chain...\n");

  const ptv2 = C("ptv2", root);
  const secrets = {};
  for (let i = 0; i < 4; i++) secrets[i] = generateMfSecret();
  let serial = 2000;

  const CERTS = ["USDA Inspected", "Certified Angus", "Non-GMO", "Grass Fed", "Hormone Free"];
  const STORAGE = ["Keep refrigerated at 32-40F", "Keep frozen below 0F", "Refrigerate at 34-38F"];

  function productDetails(name) {
    const days = 30 + Math.floor(Math.random() * 150);
    const exp = new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
    const certs = CERTS.slice(0, 1 + Math.floor(Math.random() * 3)).join(", ");
    const store = STORAGE[Math.floor(Math.random() * STORAGE.length)];
    return {
      expiryDate: exp, certifications: certs,
      ingredients: `${name.split(" - ")[0].replace(/^(Angus|Prime|Heartland|Ozark)\s*/i, "")} beef, salt, natural flavoring`,
      storageTemp: store,
      nutrition: { servingSize: "4 oz (113g)", calories: 250, protein: 26, fat: 16, carbs: 0, sodium: 70, fiber: 0, sugar: 0, cholesterol: 80 },
    };
  }

  async function commit(mfIdx, name, batch, structure) {
    serial++;
    const pallet = buildPallet(secrets[mfIdx], serial, structure, name, batch);

    let ipfsCID = "";
    try {
      const record = serializeForIPFS(pallet);
      const pd = productDetails(name);
      record.publicDetails = { expiryDate: pd.expiryDate, certifications: pd.certifications };
      record.productDetails = pd;
      ipfsCID = await uploadPlainToIPFS(mfW[mfIdx], record);
      console.log(`    IPFS: ${ipfsCID}`);
    } catch (e) {
      console.warn(`    IPFS upload failed: ${e.message.slice(0, 60)}`);
    }

    const tx = await ptv2.connect(mfW[mfIdx]).commitPallet(
      pallet.palletId, pallet.merkleRoot,
      pallet.numCases, pallet.numBoxes, pallet.numUnits,
      pallet.productName, pallet.batchNumber, ipfsCID
    );
    await tx.wait();

    const itemIds = [];
    const parentIds = [];
    for (const box of pallet.boxes) { itemIds.push(box.id); parentIds.push(box.parentId); }
    for (const cas of pallet.cases) { itemIds.push(cas.id); parentIds.push(cas.parentId); }
    if (itemIds.length > 0) {
      const tx2 = await ptv2.connect(mfW[mfIdx]).registerItemParents(pallet.palletId, itemIds, parentIds);
      await tx2.wait();
    }

    return pallet;
  }

  async function transferPallet(pallet, mfIdx, dtIdx) {
    const proof = getProof(pallet, pallet.palletId);
    await (await ptv2.connect(mfW[mfIdx]).initiateTransfer(
      pallet.palletId, pallet.palletId, proof.level, proof.parentId, proof.proof, dtW[dtIdx].address
    )).wait();
    await (await ptv2.connect(dtW[dtIdx]).acceptTransfer(pallet.palletId)).wait();
  }

  async function transferCase(pallet, caseObj, fromSigner, toSigner) {
    const proof = getProof(pallet, caseObj.id);
    await (await ptv2.connect(fromSigner).initiateTransfer(
      pallet.palletId, caseObj.id, proof.level, proof.parentId, proof.proof, toSigner.address
    )).wait();
    await (await ptv2.connect(toSigner).acceptTransfer(caseObj.id)).wait();
  }

  async function batchTransferCases(pallet, cases, fromSigner, toSigner) {
    const mp = getMultiProof(pallet, cases.map(c => c.id));
    await (await ptv2.connect(fromSigner).batchInitiateTransfer(
      pallet.palletId, mp.items, mp.proof, mp.proofFlags, toSigner.address
    )).wait();
    for (const c of cases) {
      await (await ptv2.connect(toSigner).acceptTransfer(c.id)).wait();
    }
  }

  async function sellUnit(pallet, unit, rtSigner) {
    const proof = getProof(pallet, unit.id);
    await (await ptv2.connect(rtSigner).markSold(
      pallet.palletId, unit.id, proof.level, proof.parentId, proof.proof
    )).wait();
  }

  async function recallItem(pallet, itemId, mfIdx, reason) {
    const proof = getProof(pallet, itemId);
    await (await ptv2.connect(mfW[mfIdx]).recallItem(
      pallet.palletId, itemId, proof.level, proof.parentId, proof.proof, reason
    )).wait();
  }

  async function requestReturn(pallet, itemId, fromSigner, toSigner, reason) {
    const proof = getProof(pallet, itemId);
    await (await ptv2.connect(fromSigner).requestReturn(
      pallet.palletId, itemId, proof.level, proof.parentId, proof.proof, toSigner.address, reason
    )).wait();
  }

  async function acceptReturn(itemId, acceptSigner) {
    await (await ptv2.connect(acceptSigner).acceptReturn(itemId)).wait();
  }

  const unitsOf = (p, caseObj) => p.units.filter(u => u.caseId === caseObj.id);
  const pallets = [];

  // ════════════════════════════════════════════════════════════════════
  // MF[0] "MF" - 10 products, ships to DT[0]
  // ════════════════════════════════════════════════════════════════════

  // #1 - AT MANUFACTURER (just committed, not shipped)
  console.log("--- MF (mf[0]) products ---");
  let p = await commit(0, "Angus Beef Ribeye - 12oz", "BP-2026-001", { numCases: 3, numBoxes: 2, numUnits: 4 });
  pallets.push(p);
  console.log("  #1: Angus Beef Ribeye - AT MANUFACTURER");

  // #2 - AT MANUFACTURER
  p = await commit(0, "Prime Sirloin Steak - 16oz", "BP-2026-002", { numCases: 2, numBoxes: 2, numUnits: 5 });
  pallets.push(p);
  console.log("  #2: Prime Sirloin Steak - AT MANUFACTURER");

  // #3 - AT DISTRIBUTOR (MF -> DT[0])
  p = await commit(0, "Ground Beef 80/20 - 1lb", "BP-2026-003", { numCases: 4, numBoxes: 2, numUnits: 6 });
  pallets.push(p);
  await transferPallet(p, 0, 0);
  console.log("  #3: Ground Beef 80/20 - AT DT");

  // #4 - AT DISTRIBUTOR
  p = await commit(0, "New York Strip - 14oz", "BP-2026-004", { numCases: 3, numBoxes: 2, numUnits: 4 });
  pallets.push(p);
  await transferPallet(p, 0, 0);
  console.log("  #4: New York Strip - AT DT");

  // #5 - AT RETAILER (MF -> DT[0] -> RT[0], all cases)
  p = await commit(0, "Beef Flank Steak - 1.5lb", "BP-2026-005", { numCases: 2, numBoxes: 2, numUnits: 4 });
  pallets.push(p);
  await transferPallet(p, 0, 0);
  await batchTransferCases(p, p.cases, dtW[0], rtW[0]);
  console.log("  #5: Beef Flank Steak - AT RT");

  // #6 - AT RETAILER via different RT (MF -> DT[0] -> RT[1])
  p = await commit(0, "T-Bone Steak Premium - 20oz", "BP-2026-006", { numCases: 2, numBoxes: 2, numUnits: 5 });
  pallets.push(p);
  await transferPallet(p, 0, 0);
  await batchTransferCases(p, p.cases, dtW[0], rtW[1]);
  console.log("  #6: T-Bone Steak Premium - AT Corner Butcher (RT[1])");

  // #7 - PARTIALLY SOLD (MF -> DT[0] -> RT[0], 3 units sold)
  p = await commit(0, "Beef Chuck Roast - 3lb", "BP-2026-007", { numCases: 2, numBoxes: 2, numUnits: 5 });
  pallets.push(p);
  await transferPallet(p, 0, 0);
  await transferCase(p, p.cases[0], dtW[0], rtW[0]);
  for (let i = 0; i < 3; i++) await sellUnit(p, unitsOf(p, p.cases[0])[i], rtW[0]);
  console.log("  #7: Beef Chuck Roast - AT RT, 3 units sold");

  // #8 - FULLY SOLD (MF -> DT[0] -> RT[1], all units in case[0])
  p = await commit(0, "Wagyu Burger Patties - 4pk", "BP-2026-008", { numCases: 2, numBoxes: 1, numUnits: 3 });
  pallets.push(p);
  await transferPallet(p, 0, 0);
  await transferCase(p, p.cases[0], dtW[0], rtW[1]);
  for (const u of unitsOf(p, p.cases[0])) await sellUnit(p, u, rtW[1]);
  console.log("  #8: Wagyu Burger Patties - ALL units sold at Corner Butcher");

  // #9 - RECALLED from DT (MF -> DT[0], then MF recalls)
  p = await commit(0, "Beef Jerky Strips - 8oz", "BP-2026-009", { numCases: 2, numBoxes: 2, numUnits: 4 });
  pallets.push(p);
  await transferPallet(p, 0, 0);
  await recallItem(p, p.palletId, 0, "Contamination detected in batch BP-2026-009");
  console.log("  #9: Beef Jerky Strips - RECALLED from DT");

  // #10 - IN TRANSIT (initiated transfer but DT hasn't accepted)
  p = await commit(0, "Smoked Beef Sausage - 1lb", "BP-2026-010", { numCases: 3, numBoxes: 1, numUnits: 4 });
  pallets.push(p);
  const proof10 = getProof(p, p.palletId);
  await (await ptv2.connect(mfW[0]).initiateTransfer(
    p.palletId, p.palletId, proof10.level, proof10.parentId, proof10.proof, dtW[0].address
  )).wait();
  console.log("  #10: Smoked Beef Sausage - IN TRANSIT to DT (pending accept)");

  // ════════════════════════════════════════════════════════════════════
  // MF[1] "Heartland Beef" - 8 products, ships to DT[0] AND DT[1]
  // This shows DT[0] receiving from multiple MFs
  // ════════════════════════════════════════════════════════════════════
  console.log("\n--- Heartland Beef (mf[1]) products ---");

  // #11 - AT MANUFACTURER
  p = await commit(1, "Heartland Prime Rib - 4lb", "HB-2026-001", { numCases: 3, numBoxes: 2, numUnits: 4 });
  pallets.push(p);
  console.log("  #11: Heartland Prime Rib - AT MANUFACTURER");

  // #12 - AT DT[0] (same DT that gets MF[0]'s products - multi-MF distributor)
  p = await commit(1, "Heartland Ground Chuck - 2lb", "HB-2026-002", { numCases: 3, numBoxes: 2, numUnits: 5 });
  pallets.push(p);
  await transferPallet(p, 1, 0);
  console.log("  #12: Heartland Ground Chuck - AT DT (same DT as MF's products)");

  // #13 - AT DT[1] (Heartland's other distributor)
  p = await commit(1, "Heartland Beef Stew Meat - 1lb", "HB-2026-003", { numCases: 2, numBoxes: 2, numUnits: 5 });
  pallets.push(p);
  await transferPallet(p, 1, 1);
  console.log("  #13: Heartland Beef Stew Meat - AT Central Plains Logistics (DT[1])");

  // #14 - AT RT[1] via DT[0] (DT[0] distributes Heartland to Corner Butcher)
  p = await commit(1, "Heartland Tri-Tip Roast - 2.5lb", "HB-2026-004", { numCases: 2, numBoxes: 2, numUnits: 4 });
  pallets.push(p);
  await transferPallet(p, 1, 0);
  await batchTransferCases(p, p.cases, dtW[0], rtW[1]);
  console.log("  #14: Heartland Tri-Tip - AT Corner Butcher via DT");

  // #15 - AT RT[2] via DT[1] (Central Plains -> Valley Fresh Market)
  p = await commit(1, "Heartland Bone Marrow - 1lb", "HB-2026-005", { numCases: 2, numBoxes: 1, numUnits: 5 });
  pallets.push(p);
  await transferPallet(p, 1, 1);
  await batchTransferCases(p, p.cases, dtW[1], rtW[2]);
  console.log("  #15: Heartland Bone Marrow - AT Valley Fresh Market via Central Plains");

  // #16 - PARTIALLY SOLD at RT[1] (DT[0] -> RT[1])
  p = await commit(1, "Heartland Skirt Steak - 1lb", "HB-2026-006", { numCases: 2, numBoxes: 2, numUnits: 4 });
  pallets.push(p);
  await transferPallet(p, 1, 0);
  await transferCase(p, p.cases[0], dtW[0], rtW[1]);
  for (let i = 0; i < 2; i++) await sellUnit(p, unitsOf(p, p.cases[0])[i], rtW[1]);
  console.log("  #16: Heartland Skirt Steak - 2 units sold at Corner Butcher");

  // #17 - RETURNED (RT[2] returns to DT[1], DT[1] accepts)
  p = await commit(1, "Heartland Oxtail - 1.5lb", "HB-2026-007", { numCases: 2, numBoxes: 2, numUnits: 3 });
  pallets.push(p);
  await transferPallet(p, 1, 1);
  await transferCase(p, p.cases[0], dtW[1], rtW[2]);
  await requestReturn(p, p.cases[0].id, rtW[2], dtW[1], "Damaged packaging on arrival");
  await acceptReturn(p.cases[0].id, dtW[1]);
  console.log("  #17: Heartland Oxtail - case RETURNED from Valley Fresh to Central Plains");

  // #18 - MIXED: case[0] at RT[1] (2 sold), case[1] still at DT[0]
  p = await commit(1, "Heartland Beef Brisket - 5lb", "HB-2026-008", { numCases: 2, numBoxes: 2, numUnits: 5 });
  pallets.push(p);
  await transferPallet(p, 1, 0);
  await transferCase(p, p.cases[0], dtW[0], rtW[1]);
  for (let i = 0; i < 2; i++) await sellUnit(p, unitsOf(p, p.cases[0])[i], rtW[1]);
  console.log("  #18: Heartland Brisket - case[0] at RT (2 sold), case[1] at DT");

  // ════════════════════════════════════════════════════════════════════
  // MF[2] "Ozark Valley Ranch" - 7 products, ships to DT[1]
  // ════════════════════════════════════════════════════════════════════
  console.log("\n--- Ozark Valley Ranch (mf[2]) products ---");

  // #19 - AT MANUFACTURER
  p = await commit(2, "Ozark Grass-Fed Ribeye - 10oz", "OVR-2026-001", { numCases: 3, numBoxes: 2, numUnits: 4 });
  pallets.push(p);
  console.log("  #19: Ozark Grass-Fed Ribeye - AT MANUFACTURER");

  // #20 - AT DT[1]
  p = await commit(2, "Ozark Ranch Ground Beef - 1lb", "OVR-2026-002", { numCases: 3, numBoxes: 2, numUnits: 6 });
  pallets.push(p);
  await transferPallet(p, 2, 1);
  console.log("  #20: Ozark Ground Beef - AT Central Plains");

  // #21 - AT RT[2] via DT[1]
  p = await commit(2, "Ozark Hanger Steak - 12oz", "OVR-2026-003", { numCases: 2, numBoxes: 2, numUnits: 4 });
  pallets.push(p);
  await transferPallet(p, 2, 1);
  await batchTransferCases(p, p.cases, dtW[1], rtW[2]);
  console.log("  #21: Ozark Hanger Steak - AT Valley Fresh Market");

  // #22 - FULLY SOLD at RT[2]
  p = await commit(2, "Ozark Beef Liver - 1lb", "OVR-2026-004", { numCases: 2, numBoxes: 1, numUnits: 3 });
  pallets.push(p);
  await transferPallet(p, 2, 1);
  await transferCase(p, p.cases[0], dtW[1], rtW[2]);
  for (const u of unitsOf(p, p.cases[0])) await sellUnit(p, u, rtW[2]);
  console.log("  #22: Ozark Beef Liver - ALL units sold at Valley Fresh");

  // #23 - RECALLED from RT[2]
  p = await commit(2, "Ozark Bone Broth Packs - 32oz", "OVR-2026-005", { numCases: 2, numBoxes: 2, numUnits: 4 });
  pallets.push(p);
  await transferPallet(p, 2, 1);
  await transferCase(p, p.cases[0], dtW[1], rtW[2]);
  await recallItem(p, p.cases[0].id, 2, "Potential allergen not listed on label");
  console.log("  #23: Ozark Bone Broth - case RECALLED from Valley Fresh");

  // #24 - DUPLICATE SALE (sold twice - counterfeit detection demo)
  p = await commit(2, "Ozark Sirloin Tips - 1lb", "OVR-2026-006", { numCases: 2, numBoxes: 1, numUnits: 4 });
  pallets.push(p);
  await transferPallet(p, 2, 1);
  await transferCase(p, p.cases[0], dtW[1], rtW[2]);
  const dupUnit = unitsOf(p, p.cases[0])[0];
  await sellUnit(p, dupUnit, rtW[2]);
  await sellUnit(p, dupUnit, rtW[2]); // duplicate sale!
  console.log("  #24: Ozark Sirloin Tips - DUPLICATE SALE on unit 1");

  // #25 - SOLD THEN RECALLED (sale records persist after recall)
  p = await commit(2, "Ozark Peppered Jerky - 4oz", "OVR-2026-007", { numCases: 2, numBoxes: 1, numUnits: 3 });
  pallets.push(p);
  await transferPallet(p, 2, 1);
  await transferCase(p, p.cases[0], dtW[1], rtW[2]);
  await sellUnit(p, unitsOf(p, p.cases[0])[0], rtW[2]);
  await recallItem(p, p.cases[0].id, 2, "Post-sale contamination found");
  console.log("  #25: Ozark Peppered Jerky - sold 1 unit, then RECALLED");

  // ════════════════════════════════════════════════════════════════════
  // MF[3] "Show-Me Meats LLC" - 5 products, ships to DT[2] and DT[3]
  // Uses remaining wallets: Gateway Freight, Crossroads Cold Chain, Main St Meats
  // ════════════════════════════════════════════════════════════════════
  console.log("\n--- Show-Me Meats LLC (mf[3]) products ---");

  // #26 - AT MANUFACTURER
  p = await commit(3, "Show-Me KC Strip Steak - 14oz", "SM-2026-001", { numCases: 3, numBoxes: 2, numUnits: 4 });
  pallets.push(p);
  console.log("  #26: Show-Me KC Strip - AT MANUFACTURER");

  // #27 - AT DT[2] (Gateway Freight)
  p = await commit(3, "Show-Me Smoked Brisket - 3lb", "SM-2026-002", { numCases: 2, numBoxes: 2, numUnits: 5 });
  pallets.push(p);
  await transferPallet(p, 3, 2);
  console.log("  #27: Show-Me Smoked Brisket - AT Gateway Freight (DT[2])");

  // #28 - AT RT[3] via DT[2] (Gateway Freight -> Main St Meats)
  p = await commit(3, "Show-Me Beef Short Ribs - 2lb", "SM-2026-003", { numCases: 2, numBoxes: 2, numUnits: 4 });
  pallets.push(p);
  await transferPallet(p, 3, 2);
  await batchTransferCases(p, p.cases, dtW[2], rtW[3]);
  console.log("  #28: Show-Me Short Ribs - AT Main St Meats via Gateway Freight");

  // #29 - PARTIALLY SOLD at RT[3] via DT[3] (Crossroads -> Main St Meats)
  p = await commit(3, "Show-Me Pepper Steak Tips - 1lb", "SM-2026-004", { numCases: 2, numBoxes: 2, numUnits: 5 });
  pallets.push(p);
  await transferPallet(p, 3, 3);
  await transferCase(p, p.cases[0], dtW[3], rtW[3]);
  for (let i = 0; i < 3; i++) await sellUnit(p, unitsOf(p, p.cases[0])[i], rtW[3]);
  console.log("  #29: Show-Me Pepper Steak Tips - 3 units sold at Main St Meats");

  // #30 - AT DT[3] (Crossroads Cold Chain)
  p = await commit(3, "Show-Me Beef Tongue - 1.5lb", "SM-2026-005", { numCases: 2, numBoxes: 1, numUnits: 4 });
  pallets.push(p);
  await transferPallet(p, 3, 3);
  console.log("  #30: Show-Me Beef Tongue - AT Crossroads Cold Chain (DT[3])");

  // ══════════════════════════════════════════════════════════════════════
  // Summary
  // ══════════════════════════════════════════════════════════════════════
  console.log(`\n${"=".repeat(60)}`);
  console.log(`Done. ${pallets.length}/30 pallets committed.\n`);
  console.log("Supply chain stages demonstrated:");
  console.log("  - At Manufacturer (not shipped):       5 pallets (#1,2,11,19,26)");
  console.log("  - At Distributor (shipped, accepted):   6 pallets (#3,4,12,20,27,30)");
  console.log("  - In Transit (pending accept):          1 pallet  (#10)");
  console.log("  - At Retailer (all cases delivered):    6 pallets (#5,6,14,15,21,28)");
  console.log("  - Partially Sold:                       4 pallets (#7,16,18,29)");
  console.log("  - Fully Sold:                           2 pallets (#8,22)");
  console.log("  - Recalled from DT:                     1 pallet  (#9)");
  console.log("  - Recalled from RT:                     1 pallet  (#23)");
  console.log("  - Returned (RT -> DT accepted):         1 pallet  (#17)");
  console.log("  - Duplicate Sale (counterfeit):          1 pallet  (#24)");
  console.log("  - Sold then Recalled:                   1 pallet  (#25)");
  console.log("  - Mixed (split across DT/RT):           1 pallet  (#18)");
  console.log("");
  console.log("All 14 wallets used:");
  console.log("  - LG[0] Jackson County -> MF[0], MF[1]");
  console.log("  - LG[1] Greene County  -> MF[2], MF[3]");
  console.log("  - DT[0] receives from MF[0] (#3,4,5,6,7,8,9,10) AND MF[1] (#12,14,16,18)");
  console.log("  - DT[1] receives from MF[1] (#13,15,17) AND MF[2] (#20-25)");
  console.log("  - DT[2] receives from MF[3] (#27,28)");
  console.log("  - DT[3] receives from MF[3] (#29,30)");
  console.log("  - RT[0] receives from DT[0] (#5,7)");
  console.log("  - RT[1] receives from DT[0] (#6,8,14,16,18)");
  console.log("  - RT[2] receives from DT[1] (#15,17,21-25)");
  console.log("  - RT[3] receives from DT[2] (#28) AND DT[3] (#29)");
  console.log(`${"=".repeat(60)}`);
}

main().catch(e => { console.error(e); process.exit(1); });
