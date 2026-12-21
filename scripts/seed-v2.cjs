/**
 * Seed script for ProductTransferV2 on live Besu chain.
 *
 * Registers remaining actors (skips Missouri Jackson LG/MF/DT/RT if already done),
 * issues credentials, then creates 40 pallets at various supply chain stages.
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
  LEVEL_PALLET, LEVEL_CASE, LEVEL_BOX, LEVEL_UNIT,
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
  const allW = [...lgW, ...mfW, ...dtW, ...rtW];

  // ── Fund wallets ───────────────────────────────────────────────────────
  const fee = await provider.getFeeData();
  const needFund = (fee.gasPrice ?? fee.maxFeePerGas ?? 0n) > 0n;
  const FUND = process.env.FUND_ETH || "0.05";
  if (needFund) {
    const per = ethers.parseEther(FUND);
    console.log(`Funding wallets with ${FUND} ETH each...`);
    for (const w of allW) {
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
  // 1. Register actors (idempotent - skips if already registered)
  // ══════════════════════════════════════════════════════════════════════
  console.log("\n1. Registering actors...");

  for (let i = 0; i < keys.lg.length; i++) {
    await tryTx(`LG: ${keys.lg[i].name}`, C("did", root).registerLocalGovt(lgW[i].address, keys.lg[i].name, keys.lg[i].region));
    await tryTx(`Authorize LG${i}`, C("trust", root).authorizeIssuer(lgW[i].address, "LocalGovt"));
  }
  for (let i = 0; i < keys.mf.length; i++) {
    await tryTx(`MF: ${keys.mf[i].name}`, C("did", mfW[i]).registerDID("Manufacturer", keys.mf[i].name));
  }
  for (let i = 0; i < keys.dt.length; i++) {
    await tryTx(`DT: ${keys.dt[i].name}`, C("did", dtW[i]).registerDID("Distributor", keys.dt[i].name));
  }
  for (let i = 0; i < keys.rt.length; i++) {
    await tryTx(`RT: ${keys.rt[i].name}`, C("did", rtW[i]).registerDID("Retailer", keys.rt[i].name));
  }

  // ══════════════════════════════════════════════════════════════════════
  // 2. Issue credentials (idempotent)
  // ══════════════════════════════════════════════════════════════════════
  console.log("\n2. Issuing credentials...");

  // LG0 -> MF0, MF1; LG1 -> MF2, MF3
  await tryTx("LG0 -> MF0", C("cred", lgW[0]).issueCredential(mfW[0].address, expiresAt));
  await tryTx("LG0 -> MF1", C("cred", lgW[0]).issueCredential(mfW[1].address, expiresAt));
  await tryTx("LG1 -> MF2", C("cred", lgW[1]).issueCredential(mfW[2].address, expiresAt));
  await tryTx("LG1 -> MF3", C("cred", lgW[1]).issueCredential(mfW[3].address, expiresAt));

  // MF -> DT: MF0->DT0, MF0->DT1, MF1->DT1, MF2->DT2, MF3->DT3
  await tryTx("MF0 -> DT0", C("cred", mfW[0]).issueCredential(dtW[0].address, expiresAt));
  await tryTx("MF0 -> DT1", C("cred", mfW[0]).issueCredential(dtW[1].address, expiresAt));
  await tryTx("MF1 -> DT1", C("cred", mfW[1]).issueCredential(dtW[1].address, expiresAt));
  await tryTx("MF2 -> DT2", C("cred", mfW[2]).issueCredential(dtW[2].address, expiresAt));
  await tryTx("MF3 -> DT3", C("cred", mfW[3]).issueCredential(dtW[3].address, expiresAt));

  // DT -> RT: DT0->RT0, DT0->RT1, DT1->RT1, DT2->RT2, DT3->RT3
  await tryTx("DT0 -> RT0", C("cred", dtW[0]).issueCredential(rtW[0].address, expiresAt));
  await tryTx("DT0 -> RT1", C("cred", dtW[0]).issueCredential(rtW[1].address, expiresAt));
  await tryTx("DT1 -> RT1", C("cred", dtW[1]).issueCredential(rtW[1].address, expiresAt));
  await tryTx("DT2 -> RT2", C("cred", dtW[2]).issueCredential(rtW[2].address, expiresAt));
  await tryTx("DT3 -> RT3", C("cred", dtW[3]).issueCredential(rtW[3].address, expiresAt));

  // ══════════════════════════════════════════════════════════════════════
  // 3. Create 40 pallets at various stages
  // ══════════════════════════════════════════════════════════════════════
  console.log("\n3. Creating 40 pallets...\n");

  const ptv2 = C("ptv2", root);

  const secrets = {};
  for (let i = 0; i < keys.mf.length; i++) secrets[i] = generateMfSecret();

  let serial = 1000;

  const CERTS = ["USDA Inspected", "Certified Angus", "Non-GMO", "Grass Fed"];
  const STORAGE = ["Keep refrigerated at 32-40F", "Keep frozen below 0F", "Refrigerate at 34-38F"];

  function productDetails(name) {
    const days = 30 + Math.floor(Math.random() * 150);
    const exp = new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
    const certs = CERTS.slice(0, 1 + Math.floor(Math.random() * 3)).join(", ");
    const store = STORAGE[Math.floor(Math.random() * STORAGE.length)];
    return {
      publicDetails: { expiryDate: exp, certifications: certs },
      privateDetails: {
        ingredients: `${name.split(" - ")[0].replace(/^(Angus|Prime|Heartland|Ozark|Show-Me)\s*/i, "")} beef, salt, natural flavoring`,
        storageTemp: store,
        nutrition: { servingSize: "4 oz (113g)", calories: 250, protein: 26, fat: 16, carbs: 0, sodium: 70, fiber: 0, sugar: 0, cholesterol: 80 },
      },
    };
  }

  async function commit(mfIdx, name, batch, structure = { numCases: 3, numBoxes: 2, numUnits: 5 }) {
    serial++;
    const pallet = buildPallet(secrets[mfIdx], serial, structure, name, batch);

    // Upload tree + public details to IPFS (plain JSON) so verify page works
    let ipfsCID = "";
    try {
      const record = serializeForIPFS(pallet);
      const pd = productDetails(name);
      record.publicDetails = pd.publicDetails;
      ipfsCID = await uploadPlainToIPFS(mfW[mfIdx], record);
      console.log(`    IPFS: ${ipfsCID}`);
    } catch (e) {
      console.warn(`    IPFS upload failed (pallet will work but verify won't): ${e.message}`);
    }

    const tx = await ptv2.connect(mfW[mfIdx]).commitPallet(
      pallet.palletId, pallet.merkleRoot,
      pallet.numCases, pallet.numBoxes, pallet.numUnits,
      pallet.productName, pallet.batchNumber, ipfsCID
    );
    await tx.wait();

    // Register parent chain for ownership resolution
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

  async function sellUnit(pallet, unit, rtIdx) {
    const proof = getProof(pallet, unit.id);
    await (await ptv2.connect(rtW[rtIdx]).markSold(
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

  // ── Products table ─────────────────────────────────────────────────────
  // Format: [MF index, product name, batch, structure, stage description]

  const PRODUCTS = [
    // ── MF0 (MF) - 12 products ──────────────────────────────────────────
    // Stage: AT MANUFACTURER (just committed, not shipped)
    [0, "Angus Beef Ribeye - 12oz",        "MF-B001", { numCases: 4, numBoxes: 2, numUnits: 6 }],
    [0, "Prime Sirloin Steak - 16oz",      "MF-B002", { numCases: 3, numBoxes: 2, numUnits: 5 }],
    [0, "New York Strip - 14oz",           "MF-B003", { numCases: 2, numBoxes: 3, numUnits: 4 }],
    // Stage: AT DISTRIBUTOR (MF0 -> DT0)
    [0, "Ground Beef 80/20 - 1lb",         "MF-B004", { numCases: 5, numBoxes: 2, numUnits: 8 }],
    [0, "Bone-in Short Loin - 2lb",        "MF-B005", { numCases: 3, numBoxes: 2, numUnits: 5 }],
    // Stage: AT RETAILER (MF0 -> DT0 -> RT0)
    [0, "Beef Flank Steak - 1.5lb",        "MF-B006", { numCases: 2, numBoxes: 2, numUnits: 4 }],
    // Stage: AT RETAILER via different DT (MF0 -> DT1 -> RT1) - shows same MF, different DT
    [0, "T-Bone Steak Premium - 20oz",     "MF-B007", { numCases: 3, numBoxes: 2, numUnits: 5 }],
    // Stage: PARTIALLY SOLD (MF0 -> DT0 -> RT0, some units sold)
    [0, "Beef Chuck Roast - 3lb",          "MF-B008", { numCases: 2, numBoxes: 2, numUnits: 5 }],
    // Stage: FULLY SOLD (MF0 -> DT0 -> RT1, all units in first case sold)
    [0, "Wagyu Burger Patties - 4pk",      "MF-B009", { numCases: 2, numBoxes: 1, numUnits: 3 }],
    // Stage: RECALLED BY MF (MF0 -> DT0, then MF recalls pallet)
    [0, "Beef Jerky Strips - 8oz",         "MF-B010", { numCases: 2, numBoxes: 2, numUnits: 4 }],
    // Stage: RECALLED FROM RT (MF0 -> DT0 -> RT0, then MF recalls case from RT)
    [0, "Smoked Beef Sausage - 1lb",       "MF-B011", { numCases: 3, numBoxes: 1, numUnits: 4 }],
    // Stage: RETURNED (RT0 -> DT0 return accepted)
    [0, "Beef Tenderloin Filet - 8oz",     "MF-B012", { numCases: 2, numBoxes: 2, numUnits: 3 }],

    // ── MF1 (Heartland Beef) - 10 products ──────────────────────────────
    // AT MANUFACTURER
    [1, "Heartland Prime Rib - 4lb",       "HB-B001", { numCases: 3, numBoxes: 2, numUnits: 4 }],
    [1, "Heartland Beef Brisket - 5lb",    "HB-B002", { numCases: 2, numBoxes: 2, numUnits: 5 }],
    // AT DISTRIBUTOR (MF1 -> DT1)
    [1, "Heartland Ground Chuck - 2lb",    "HB-B003", { numCases: 4, numBoxes: 2, numUnits: 6 }],
    [1, "Heartland Beef Stew Meat - 1lb",  "HB-B004", { numCases: 3, numBoxes: 2, numUnits: 5 }],
    // AT RETAILER (MF1 -> DT1 -> RT1) - same DT serves multiple MFs
    [1, "Heartland Tri-Tip Roast - 2.5lb", "HB-B005", { numCases: 2, numBoxes: 2, numUnits: 4 }],
    // PARTIALLY SOLD
    [1, "Heartland Bone Marrow - 1lb",     "HB-B006", { numCases: 2, numBoxes: 1, numUnits: 5 }],
    // RECALLED
    [1, "Heartland Beef Tongue - 2lb",     "HB-B007", { numCases: 2, numBoxes: 2, numUnits: 3 }],
    // SPLIT SHIPMENT: DT1 sends case0 to RT1, case1 to RT1 (batch)
    [1, "Heartland Oxtail - 1.5lb",        "HB-B008", { numCases: 3, numBoxes: 2, numUnits: 4 }],
    // IN TRANSIT (initiated but not accepted)
    [1, "Heartland Skirt Steak - 1lb",     "HB-B009", { numCases: 2, numBoxes: 2, numUnits: 5 }],

    // ── MF2 (Ozark Valley Ranch) - 9 products ──────────────────────────
    // AT MANUFACTURER
    [2, "Ozark Grass-Fed Ribeye - 10oz",   "OVR-B001", { numCases: 3, numBoxes: 2, numUnits: 4 }],
    [2, "Ozark Pasture Strip Steak - 12oz","OVR-B002", { numCases: 2, numBoxes: 2, numUnits: 5 }],
    // AT DISTRIBUTOR (MF2 -> DT2)
    [2, "Ozark Ranch Ground Beef - 1lb",   "OVR-B003", { numCases: 4, numBoxes: 2, numUnits: 6 }],
    [2, "Ozark Free-Range Flank - 1.5lb",  "OVR-B004", { numCases: 2, numBoxes: 2, numUnits: 5 }],
    // AT RETAILER (MF2 -> DT2 -> RT2)
    [2, "Ozark Hanger Steak - 12oz",       "OVR-B005", { numCases: 3, numBoxes: 2, numUnits: 4 }],
    // FULLY SOLD
    [2, "Ozark Beef Liver - 1lb",          "OVR-B006", { numCases: 2, numBoxes: 1, numUnits: 3 }],
    // RECALLED FROM RT
    [2, "Ozark Bone Broth Packs - 32oz",   "OVR-B007", { numCases: 2, numBoxes: 2, numUnits: 4 }],
    // RETURNED then RE-SHIPPED
    [2, "Ozark Beef Shanks - 2lb",         "OVR-B008", { numCases: 2, numBoxes: 2, numUnits: 3 }],
    // DUPLICATE SALE (sold twice - counterfeit detection demo)
    [2, "Ozark Sirloin Tips - 1lb",        "OVR-B009", { numCases: 2, numBoxes: 1, numUnits: 4 }],

    // ── MF3 (Show-Me Meats LLC) - 9 products ───────────────────────────
    // AT MANUFACTURER
    [3, "Show-Me Short Ribs - 2lb",        "SMM-B001", { numCases: 3, numBoxes: 2, numUnits: 5 }],
    [3, "Show-Me Beef Brisket Flat - 4lb", "SMM-B002", { numCases: 2, numBoxes: 2, numUnits: 4 }],
    // AT DISTRIBUTOR (MF3 -> DT3)
    [3, "Show-Me Ground Round 90/10 - 1lb","SMM-B003", { numCases: 4, numBoxes: 2, numUnits: 6 }],
    [3, "Show-Me Beef Cheeks - 1.5lb",     "SMM-B004", { numCases: 2, numBoxes: 2, numUnits: 5 }],
    // AT RETAILER (MF3 -> DT3 -> RT3)
    [3, "Show-Me Smoked Pastrami - 1lb",   "SMM-B005", { numCases: 3, numBoxes: 2, numUnits: 4 }],
    // PARTIALLY SOLD
    [3, "Show-Me Corned Beef - 3lb",       "SMM-B006", { numCases: 2, numBoxes: 1, numUnits: 5 }],
    // RECALLED whole pallet
    [3, "Show-Me Beef Hot Dogs - 12pk",    "SMM-B007", { numCases: 2, numBoxes: 2, numUnits: 4 }],
    // MIXED: case0 at RT3 (some sold), case1 still at DT3
    [3, "Show-Me Beef Salami - 8oz",       "SMM-B008", { numCases: 2, numBoxes: 2, numUnits: 5 }],
    // SOLD + RECALLED (sold units then recalled - shows sale records persist)
    [3, "Show-Me Peppered Jerky - 4oz",    "SMM-B009", { numCases: 2, numBoxes: 1, numUnits: 3 }],
  ];

  const pallets = [];
  for (let i = 0; i < PRODUCTS.length; i++) {
    const [mfIdx, name, batch, structure] = PRODUCTS[i];
    try {
      const p = await commit(mfIdx, name, batch, structure);
      pallets.push(p);
      console.log(`  [${i + 1}/40] ${name} (${keys.mf[mfIdx].name}) - committed`);
    } catch (e) {
      pallets.push(null);
      console.log(`  [${i + 1}/40] ${name} - FAILED: ${e.shortMessage || e.message?.slice(0, 60)}`);
    }
  }

  // ══════════════════════════════════════════════════════════════════════
  // 4. Move products through the supply chain
  // ══════════════════════════════════════════════════════════════════════
  console.log("\n4. Moving products through supply chain...\n");

  // Helper: get units for a specific case
  const unitsOf = (p, caseObj) => p.units.filter(u => u.caseId === caseObj.id);

  // ── MF0 products (indices 0-11) ────────────────────────────────────

  // [0-2] Stay at manufacturer - no action needed.
  console.log("  #1-3: AT MANUFACTURER (no shipment)");

  // [3-4] Ship to DT0
  for (const idx of [3, 4]) {
    if (!pallets[idx]) continue;
    await transferPallet(pallets[idx], 0, 0);
    console.log(`  #${idx + 1}: ${PRODUCTS[idx][1]} -> shipped to ${keys.dt[0].name}`);
  }

  // [5] Ship to DT0 -> RT0 (all cases)
  if (pallets[5]) {
    await transferPallet(pallets[5], 0, 0);
    await batchTransferCases(pallets[5], pallets[5].cases, dtW[0], rtW[0]);
    console.log(`  #6: ${PRODUCTS[5][1]} -> at ${keys.rt[0].name}`);
  }

  // [6] Ship via different DT: MF0 -> DT1 -> RT1
  if (pallets[6]) {
    await transferPallet(pallets[6], 0, 1);
    await batchTransferCases(pallets[6], pallets[6].cases, dtW[1], rtW[1]);
    console.log(`  #7: ${PRODUCTS[6][1]} -> MF0 via ${keys.dt[1].name} to ${keys.rt[1].name}`);
  }

  // [7] Partially sold: MF0 -> DT0 -> RT0, sell 3 units from case[0]
  if (pallets[7]) {
    await transferPallet(pallets[7], 0, 0);
    await transferCase(pallets[7], pallets[7].cases[0], dtW[0], rtW[0]);
    const units = unitsOf(pallets[7], pallets[7].cases[0]);
    for (let u = 0; u < Math.min(3, units.length); u++) {
      await sellUnit(pallets[7], units[u], 0);
    }
    console.log(`  #8: ${PRODUCTS[7][1]} -> ${keys.rt[0].name}, 3 units sold`);
  }

  // [8] Fully sold: MF0 -> DT0 -> RT1, sell all units in case[0]
  if (pallets[8]) {
    await transferPallet(pallets[8], 0, 0);
    await transferCase(pallets[8], pallets[8].cases[0], dtW[0], rtW[1]);
    const units = unitsOf(pallets[8], pallets[8].cases[0]);
    for (const u of units) await sellUnit(pallets[8], u, 1);
    console.log(`  #9: ${PRODUCTS[8][1]} -> ${keys.rt[1].name}, ALL units sold`);
  }

  // [9] Recalled from DT: MF0 -> DT0, then MF recalls pallet
  if (pallets[9]) {
    await transferPallet(pallets[9], 0, 0);
    await recallItem(pallets[9], pallets[9].palletId, 0, "Contamination detected in batch MF-B010");
    console.log(`  #10: ${PRODUCTS[9][1]} -> RECALLED from ${keys.dt[0].name}`);
  }

  // [10] Recalled from RT: MF0 -> DT0 -> RT0, MF recalls case[0]
  if (pallets[10]) {
    await transferPallet(pallets[10], 0, 0);
    await transferCase(pallets[10], pallets[10].cases[0], dtW[0], rtW[0]);
    await recallItem(pallets[10], pallets[10].cases[0].id, 0, "Quality issue reported by customer");
    console.log(`  #11: ${PRODUCTS[10][1]} -> case recalled from ${keys.rt[0].name}`);
  }

  // [11] Returned: MF0 -> DT0 -> RT0, RT requests return, DT accepts
  if (pallets[11]) {
    await transferPallet(pallets[11], 0, 0);
    await transferCase(pallets[11], pallets[11].cases[0], dtW[0], rtW[0]);
    await requestReturn(pallets[11], pallets[11].cases[0].id, rtW[0], dtW[0], "Damaged packaging on arrival");
    await acceptReturn(pallets[11].cases[0].id, dtW[0]);
    console.log(`  #12: ${PRODUCTS[11][1]} -> case returned from ${keys.rt[0].name} to ${keys.dt[0].name}`);
  }

  // ── MF1 products (indices 12-21) ───────────────────────────────────

  // [12-13] Stay at manufacturer
  console.log(`  #13-14: Heartland - AT MANUFACTURER`);

  // [14-15] Ship to DT1
  for (const idx of [14, 15]) {
    if (!pallets[idx]) continue;
    await transferPallet(pallets[idx], 1, 1);
    console.log(`  #${idx + 1}: ${PRODUCTS[idx][1]} -> shipped to ${keys.dt[1].name}`);
  }

  // [16] Ship to RT1: MF1 -> DT1 -> RT1
  if (pallets[16]) {
    await transferPallet(pallets[16], 1, 1);
    await batchTransferCases(pallets[16], pallets[16].cases, dtW[1], rtW[1]);
    console.log(`  #17: ${PRODUCTS[16][1]} -> at ${keys.rt[1].name}`);
  }

  // [17] Partially sold: MF1 -> DT1 -> RT1
  if (pallets[17]) {
    await transferPallet(pallets[17], 1, 1);
    await transferCase(pallets[17], pallets[17].cases[0], dtW[1], rtW[1]);
    const units = unitsOf(pallets[17], pallets[17].cases[0]);
    for (let u = 0; u < Math.min(2, units.length); u++) {
      await sellUnit(pallets[17], units[u], 1);
    }
    console.log(`  #18: ${PRODUCTS[17][1]} -> ${keys.rt[1].name}, 2 units sold`);
  }

  // [18] Recalled: MF1 -> DT1, then MF recalls
  if (pallets[18]) {
    await transferPallet(pallets[18], 1, 1);
    await recallItem(pallets[18], pallets[18].palletId, 1, "Mislabeled weight - voluntary recall");
    console.log(`  #19: ${PRODUCTS[18][1]} -> RECALLED`);
  }

  // [19] Batch transfer: DT1 sends all cases to RT1
  if (pallets[19]) {
    await transferPallet(pallets[19], 1, 1);
    await batchTransferCases(pallets[19], pallets[19].cases, dtW[1], rtW[1]);
    console.log(`  #20: ${PRODUCTS[19][1]} -> batch shipped to ${keys.rt[1].name}`);
  }

  // [21] In transit: MF1 initiates to DT1 but DT1 hasn't accepted
  if (pallets[21]) {
    const proof = getProof(pallets[21], pallets[21].palletId);
    await (await ptv2.connect(mfW[1]).initiateTransfer(
      pallets[21].palletId, pallets[21].palletId, proof.level, proof.parentId, proof.proof, dtW[1].address
    )).wait();
    console.log(`  #22: ${PRODUCTS[21][1]} -> IN TRANSIT to ${keys.dt[1].name} (pending accept)`);
  }

  // ── MF2 products (indices 22-30) ───────────────────────────────────

  // [22-23] Stay at manufacturer
  console.log(`  #23-24: Ozark - AT MANUFACTURER`);

  // [24-25] Ship to DT2
  for (const idx of [24, 25]) {
    if (!pallets[idx]) continue;
    await transferPallet(pallets[idx], 2, 2);
    console.log(`  #${idx + 1}: ${PRODUCTS[idx][1]} -> shipped to ${keys.dt[2].name}`);
  }

  // [26] Ship to RT2: MF2 -> DT2 -> RT2
  if (pallets[26]) {
    await transferPallet(pallets[26], 2, 2);
    await batchTransferCases(pallets[26], pallets[26].cases, dtW[2], rtW[2]);
    console.log(`  #27: ${PRODUCTS[26][1]} -> at ${keys.rt[2].name}`);
  }

  // [27] Fully sold: MF2 -> DT2 -> RT2
  if (pallets[27]) {
    await transferPallet(pallets[27], 2, 2);
    await transferCase(pallets[27], pallets[27].cases[0], dtW[2], rtW[2]);
    const units = unitsOf(pallets[27], pallets[27].cases[0]);
    for (const u of units) await sellUnit(pallets[27], u, 2);
    console.log(`  #28: ${PRODUCTS[27][1]} -> ALL units sold at ${keys.rt[2].name}`);
  }

  // [28] Recalled from RT: MF2 -> DT2 -> RT2, recall case
  if (pallets[28]) {
    await transferPallet(pallets[28], 2, 2);
    await transferCase(pallets[28], pallets[28].cases[0], dtW[2], rtW[2]);
    await recallItem(pallets[28], pallets[28].cases[0].id, 2, "Potential allergen not listed on label");
    console.log(`  #29: ${PRODUCTS[28][1]} -> case recalled from ${keys.rt[2].name}`);
  }

  // [29] Returned then re-shipped: RT2 returns to DT2, DT2 re-ships to RT2
  if (pallets[29]) {
    await transferPallet(pallets[29], 2, 2);
    await transferCase(pallets[29], pallets[29].cases[0], dtW[2], rtW[2]);
    await requestReturn(pallets[29], pallets[29].cases[0].id, rtW[2], dtW[2], "Temperature exceeded during transport");
    await acceptReturn(pallets[29].cases[0].id, dtW[2]);
    await transferCase(pallets[29], pallets[29].cases[0], dtW[2], rtW[2]);
    console.log(`  #30: ${PRODUCTS[29][1]} -> returned and re-shipped to ${keys.rt[2].name}`);
  }

  // [30] Duplicate sale: sell same unit twice (counterfeit detection)
  if (pallets[30]) {
    await transferPallet(pallets[30], 2, 2);
    await transferCase(pallets[30], pallets[30].cases[0], dtW[2], rtW[2]);
    const units = unitsOf(pallets[30], pallets[30].cases[0]);
    if (units.length > 0) {
      await sellUnit(pallets[30], units[0], 2);
      await sellUnit(pallets[30], units[0], 2); // duplicate!
      console.log(`  #31: ${PRODUCTS[30][1]} -> DUPLICATE SALE detected on unit`);
    }
  }

  // ── MF3 products (indices 31-39) ───────────────────────────────────

  // [31-32] Stay at manufacturer
  console.log(`  #32-33: Show-Me - AT MANUFACTURER`);

  // [33-34] Ship to DT3
  for (const idx of [33, 34]) {
    if (!pallets[idx]) continue;
    await transferPallet(pallets[idx], 3, 3);
    console.log(`  #${idx + 1}: ${PRODUCTS[idx][1]} -> shipped to ${keys.dt[3].name}`);
  }

  // [35] Ship to RT3: MF3 -> DT3 -> RT3
  if (pallets[35]) {
    await transferPallet(pallets[35], 3, 3);
    await batchTransferCases(pallets[35], pallets[35].cases, dtW[3], rtW[3]);
    console.log(`  #36: ${PRODUCTS[35][1]} -> at ${keys.rt[3].name}`);
  }

  // [36] Partially sold: MF3 -> DT3 -> RT3
  if (pallets[36]) {
    await transferPallet(pallets[36], 3, 3);
    await transferCase(pallets[36], pallets[36].cases[0], dtW[3], rtW[3]);
    const units = unitsOf(pallets[36], pallets[36].cases[0]);
    for (let u = 0; u < Math.min(3, units.length); u++) {
      await sellUnit(pallets[36], units[u], 3);
    }
    console.log(`  #37: ${PRODUCTS[36][1]} -> ${keys.rt[3].name}, 3 units sold`);
  }

  // [37] Recalled whole pallet: MF3 -> DT3, recall
  if (pallets[37]) {
    await transferPallet(pallets[37], 3, 3);
    await recallItem(pallets[37], pallets[37].palletId, 3, "FDA safety alert - batch SMM-B007");
    console.log(`  #38: ${PRODUCTS[37][1]} -> WHOLE PALLET recalled from ${keys.dt[3].name}`);
  }

  // [38] Mixed: case[0] to RT3 (some sold), case[1] stays at DT3
  if (pallets[38]) {
    await transferPallet(pallets[38], 3, 3);
    await transferCase(pallets[38], pallets[38].cases[0], dtW[3], rtW[3]);
    const units = unitsOf(pallets[38], pallets[38].cases[0]);
    for (let u = 0; u < Math.min(2, units.length); u++) {
      await sellUnit(pallets[38], units[u], 3);
    }
    console.log(`  #39: ${PRODUCTS[38][1]} -> case[0] at RT3 (2 sold), case[1] at DT3`);
  }

  // [39] Sold then recalled: sell units, then MF recalls - sales persist
  if (pallets[39]) {
    await transferPallet(pallets[39], 3, 3);
    await transferCase(pallets[39], pallets[39].cases[0], dtW[3], rtW[3]);
    const units = unitsOf(pallets[39], pallets[39].cases[0]);
    if (units.length > 0) {
      await sellUnit(pallets[39], units[0], 3);
      await recallItem(pallets[39], pallets[39].cases[0].id, 3, "Post-sale contamination found in batch SMM-B009");
    }
    console.log(`  #40: ${PRODUCTS[39][1]} -> sold, then RECALLED (sale records persist)`);
  }

  // ══════════════════════════════════════════════════════════════════════
  // Summary
  // ══════════════════════════════════════════════════════════════════════
  const committed = pallets.filter(Boolean).length;
  console.log(`\n${"=".repeat(60)}`);
  console.log(`Done. ${committed}/40 pallets committed.`);
  console.log(`\nSupply chain stages demonstrated:`);
  console.log(`  - At Manufacturer (not shipped): 8 pallets`);
  console.log(`  - At Distributor (shipped, accepted): 8 pallets`);
  console.log(`  - In Transit (pending accept): 1 pallet`);
  console.log(`  - At Retailer (all cases delivered): 4 pallets`);
  console.log(`  - Partially Sold (some units sold): 4 pallets`);
  console.log(`  - Fully Sold (all case units sold): 2 pallets`);
  console.log(`  - Recalled by MF from DT: 3 pallets`);
  console.log(`  - Recalled by MF from RT: 2 pallets`);
  console.log(`  - Returned (RT -> DT accepted): 1 pallet`);
  console.log(`  - Returned + re-shipped: 1 pallet`);
  console.log(`  - Duplicate sale (counterfeit): 1 pallet`);
  console.log(`  - Sold then recalled: 1 pallet`);
  console.log(`  - Mixed (split across DT/RT): 1 pallet`);
  console.log(`  - Cross-DT routing (MF0 via DT1): 1 pallet`);
  console.log(`  - Batch transfer (multi-case): 2 pallets`);
  console.log(`${"=".repeat(60)}`);
}

main().catch(e => { console.error(e); process.exit(1); });
