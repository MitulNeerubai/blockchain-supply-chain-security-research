const fs = require("fs");
const path = require("path");
const hre = require("hardhat");
const { ethers } = hre;
const { p256 } = require("@noble/curves/p256");
const { webcrypto } = require("crypto");
const subtle = webcrypto.subtle;
const dep = require("../src/deployment.json");
const keys = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "demo-wallets.json"), "utf8"));

const IPFS_UPLOAD = "https://blockchain.didlab.org/api/ipfs/add";
const ALL_PUBLIC = 15;

// ---- helpers ----
const C = (k, s) => new ethers.Contract(dep.contracts[k].address, dep.contracts[k].abi, s);
const W = (entry) => new ethers.Wallet(entry.privateKey, ethers.provider);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const toB64 = (bytes) => Buffer.from(bytes).toString("base64");
const toB64Url = (bytes) => Buffer.from(bytes).toString("base64url");
const cidHash = (cid) => ethers.keccak256(ethers.toUtf8Bytes(cid));

// ---- encryption helpers (Node.js equivalents of browser crypto) ----

async function deriveEncSeed(wallet) {
  const address = ethers.getAddress(wallet.address);
  const msg = `DIDLab Encryption Key\nAddress:${address}`;
  const sig = await wallet.signMessage(msg);
  return ethers.getBytes(ethers.keccak256(ethers.getBytes(sig)));
}

async function publishEncKey(wallet, ks) {
  const seed = await deriveEncSeed(wallet);
  const pubRaw = p256.getPublicKey(seed, false);
  await (await ks.connect(wallet).setEncPubKey(pubRaw)).wait();
  console.log("  Enc key published for", wallet.address.slice(0, 10));
}

async function generateDEK() {
  return subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
}

async function exportDEK(dek) {
  return new Uint8Array(await subtle.exportKey("raw", dek));
}

async function encryptData(dek, plainBytes) {
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv }, dek, plainBytes));
  return { ciphertext: ct, iv };
}

async function wrapDEKForRecipient(dek, recipientPubRawBytes) {
  const CURVE = { name: "ECDH", namedCurve: "P-256" };
  const ephemeral = await subtle.generateKey(CURVE, true, ["deriveKey"]);
  const ephPub = new Uint8Array(await subtle.exportKey("raw", ephemeral.publicKey));
  const recipientPub = await subtle.importKey("raw", recipientPubRawBytes, CURVE, true, []);
  const shared = await subtle.deriveKey({ name: "ECDH", public: recipientPub }, ephemeral.privateKey, { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const dekRaw = await exportDEK(dek);
  const ct = new Uint8Array(await subtle.encrypt({ name: "AES-GCM", iv }, shared, dekRaw));
  const blob = new Uint8Array(65 + 12 + ct.length);
  blob.set(ephPub, 0);
  blob.set(iv, 65);
  blob.set(ct, 65 + 12);
  return blob;
}

async function getEncPubKeyRaw(ks, address) {
  const raw = await ks.getEncPubKey(address);
  return ethers.getBytes(raw);
}

async function storeWrappedKey(ks, wallet, cid, dek) {
  const pubRaw = await getEncPubKeyRaw(ks, wallet.address);
  const blob = await wrapDEKForRecipient(dek, pubRaw);
  await (await ks.connect(wallet).setWrappedKey(cidHash(cid), wallet.address, blob)).wait();
}

async function grantAccess(ks, granter, cid, recipientAddress) {
  const hash = cidHash(cid);
  const myWrapped = ethers.getBytes(await ks.getWrappedKey(hash, granter.address));
  if (!myWrapped.length) { console.log("    (no wrapped key to grant)"); return; }

  const seed = await deriveEncSeed(granter);
  const x = p256.getPublicKey(seed, false).slice(1, 33);
  const y = p256.getPublicKey(seed, false).slice(33, 65);
  const privJwk = { kty: "EC", crv: "P-256", d: toB64Url(seed), x: toB64Url(x), y: toB64Url(y) };
  const CURVE = { name: "ECDH", namedCurve: "P-256" };
  const privKey = await subtle.importKey("jwk", privJwk, CURVE, false, ["deriveKey"]);

  const ephPub = await subtle.importKey("raw", myWrapped.slice(0, 65), CURVE, true, []);
  const iv2 = myWrapped.slice(65, 77);
  const ct2 = myWrapped.slice(77);
  const shared = await subtle.deriveKey({ name: "ECDH", public: ephPub }, privKey, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
  const dekRaw = new Uint8Array(await subtle.decrypt({ name: "AES-GCM", iv: iv2 }, shared, ct2));
  const dek = await subtle.importKey("raw", dekRaw, { name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);

  const recipientPubRaw = await getEncPubKeyRaw(ks, recipientAddress);
  const blob = await wrapDEKForRecipient(dek, recipientPubRaw);
  await (await ks.connect(granter).setWrappedKey(hash, recipientAddress, blob)).wait();
  console.log("    IPFS access granted to", recipientAddress.slice(0, 10));
}

async function uploadToIPFS(wallet, encryptedBytes) {
  const address = ethers.getAddress(wallet.address);
  const sha256 = toHex(await subtle.digest("SHA-256", encryptedBytes));
  const ts = Math.floor(Date.now() / 1000);
  const msg = `Authorize DIDLab IPFS publish\nAddress:${address}\nTimestamp:${ts}\nSHA256:${sha256}\nSize:${encryptedBytes.byteLength}`;
  const sig = await wallet.signMessage(msg);

  const FormData = (await import("undici")).FormData;
  const { Blob } = require("buffer");
  const form = new FormData();
  form.append("file", new Blob([encryptedBytes], { type: "application/octet-stream" }), `seed-${Date.now()}.bin`);
  form.append("pin", "true");
  form.append("wrapWithDirectory", "false");
  form.append("address", address);
  form.append("timestamp", String(ts));
  form.append("signature", sig);
  form.append("sha256", sha256);
  form.append("sizeBytes", String(encryptedBytes.byteLength));

  const res = await fetch(IPFS_UPLOAD, { method: "POST", body: form });
  if (!res.ok) throw new Error(`IPFS upload failed (${res.status}): ${await res.text()}`);
  const data = await res.json();
  const cid = data.cid || data.Hash || data.hash || data.CID;
  if (!cid) throw new Error("No CID returned");
  return { cid, sha: sha256 };
}

async function createEncryptedProduct(pt, ks, mfWallet, { name, batch, desc, qty, pkg, ipfsData }) {
  const dek = await generateDEK();
  const plainBytes = new TextEncoder().encode(JSON.stringify(ipfsData));
  const { ciphertext, iv } = await encryptData(dek, plainBytes);

  let cid = null, sha = null;
  try {
    const r = await uploadToIPFS(mfWallet, ciphertext);
    cid = r.cid; sha = r.sha;
  } catch (e) {
    console.log("    IPFS upload skipped:", e.message);
  }

  const pub = {};
  if (ipfsData.ingredients) pub.ingredients = ipfsData.ingredients;
  if (ipfsData.storageTemp) pub.storageTemp = ipfsData.storageTemp;
  if (ipfsData.expiryDate) pub.expiryDate = ipfsData.expiryDate;
  if (ipfsData.certifications) pub.certifications = ipfsData.certifications;
  if (ipfsData.nutrition) pub.nutrition = ipfsData.nutrition;

  const ptrObj = { pkg };
  if (cid) { ptrObj.cid = cid; ptrObj.iv = toB64(iv); ptrObj.sha = sha; ptrObj.v = 2; }
  if (Object.keys(pub).length) ptrObj.pub = pub;
  const pointer = JSON.stringify(ptrObj);

  const nextId = Number(await pt.totalProducts()) + 1;
  const tx = await pt.connect(mfWallet).createProduct(name, pointer, qty, desc, batch, ALL_PUBLIC);
  await tx.wait();
  const id = nextId;
  console.log(`  Created #${id} "${name}" (${pkg}, qty ${qty})`);

  if (cid) {
    await storeWrappedKey(ks, mfWallet, cid, dek);
    console.log("    Wrapped DEK stored for MF");
  }

  return { id, cid, dek };
}

// ---- product data templates ----
const PRODUCTS = [
  { name: "KC Strip Steak", batch: "KCS-B01", desc: "Premium Kansas City strip steak, dry-aged 21 days", qty: 25, pkg: "Pallet",
    ipfs: { ingredients: "100% USDA Choice Beef Loin", storageTemp: "28-32F (-2 to 0C)", expiryDate: "2027-03-15", certifications: "USDA Inspected, Certified Angus",
      nutrition: { servingSize: "8 oz (227g)", calories: 310, protein: 42, fat: 14, carbs: 0, sodium: 65, fiber: 0, sugar: 0, cholesterol: 100 } },
    stage: "mf" },
  { name: "Beef Brisket", batch: "BRK-B02", desc: "Whole packer brisket, choice grade", qty: 10, pkg: "Box",
    ipfs: { ingredients: "100% Beef Brisket (point and flat)", storageTemp: "28-32F (-2 to 0C)", expiryDate: "2027-02-28", certifications: "USDA Inspected",
      nutrition: { servingSize: "6 oz (170g)", calories: 345, protein: 28, fat: 25, carbs: 0, sodium: 79, fiber: 0, sugar: 0, cholesterol: 105 } },
    stage: "dt" },
  { name: "Ground Beef 80/20", batch: "GRD-B03", desc: "80% lean ground beef, coarse grind", qty: 12, pkg: "Box",
    ipfs: { ingredients: "100% Ground Beef", storageTemp: "28-32F (-2 to 0C)", expiryDate: "2027-01-20", certifications: "USDA Inspected",
      nutrition: { servingSize: "4 oz (113g)", calories: 287, protein: 19, fat: 23, carbs: 0, sodium: 75, fiber: 0, sugar: 0, cholesterol: 80 } },
    stage: "rt" },
  { name: "Beef Ribeye", batch: "RBE-B04", desc: "Boneless ribeye steak, premium marbling", qty: 8, pkg: "Box",
    ipfs: { ingredients: "100% USDA Prime Beef Ribeye", storageTemp: "28-32F (-2 to 0C)", expiryDate: "2027-02-10", certifications: "USDA Inspected, Certified Angus",
      nutrition: { servingSize: "10 oz (283g)", calories: 460, protein: 48, fat: 29, carbs: 0, sodium: 90, fiber: 0, sugar: 0, cholesterol: 140 } },
    stage: "sold" },
  { name: "Beef Short Ribs", batch: "SHR-B05", desc: "Bone-in short ribs, flanken cut", qty: 6, pkg: "Box",
    ipfs: { ingredients: "100% Beef Short Ribs with Bone", storageTemp: "28-32F (-2 to 0C)", expiryDate: "2027-01-30", certifications: "USDA Inspected",
      nutrition: { servingSize: "6 oz (170g)", calories: 390, protein: 24, fat: 32, carbs: 0, sodium: 55, fiber: 0, sugar: 0, cholesterol: 90 } },
    stage: "transit-dt" },
  { name: "Beef Tenderloin", batch: "TND-B06", desc: "Whole beef tenderloin, center cut, PSMO", qty: 20, pkg: "Pallet",
    ipfs: { ingredients: "100% USDA Choice Beef Tenderloin", storageTemp: "28-32F (-2 to 0C)", expiryDate: "2027-03-01", certifications: "USDA Inspected, Certified Angus",
      nutrition: { servingSize: "6 oz (170g)", calories: 270, protein: 40, fat: 11, carbs: 0, sodium: 60, fiber: 0, sugar: 0, cholesterol: 95 } },
    stage: "split-box" },
  { name: "Beef Flank Steak", batch: "FLK-B07", desc: "Flank steak, trimmed", qty: 10, pkg: "Box",
    ipfs: { ingredients: "100% Beef Flank", storageTemp: "28-32F (-2 to 0C)", expiryDate: "2027-02-15", certifications: "USDA Inspected",
      nutrition: { servingSize: "4 oz (113g)", calories: 200, protein: 24, fat: 11, carbs: 0, sodium: 70, fiber: 0, sugar: 0, cholesterol: 65 } },
    stage: "split-sell" },
  { name: "Beef Round Roast", batch: "RND-B08", desc: "Eye of round roast - EXPIRED PRODUCT", qty: 5, pkg: "Box",
    ipfs: { ingredients: "100% Beef Eye of Round", storageTemp: "28-32F (-2 to 0C)", expiryDate: "2026-11-15", certifications: "USDA Inspected",
      nutrition: { servingSize: "6 oz (170g)", calories: 210, protein: 36, fat: 7, carbs: 0, sodium: 50, fiber: 0, sugar: 0, cholesterol: 75 } },
    stage: "expired-dt" },
  { name: "Pork Ribs", batch: "PRK-B09", desc: "Baby back ribs, full rack", qty: 8, pkg: "Box",
    ipfs: { ingredients: "100% Pork Loin Back Ribs", storageTemp: "28-32F (-2 to 0C)", expiryDate: "2027-01-25", certifications: "USDA Inspected",
      nutrition: { servingSize: "6 oz (170g)", calories: 320, protein: 26, fat: 23, carbs: 0, sodium: 85, fiber: 0, sugar: 0, cholesterol: 90 } },
    stage: "returned" },
  { name: "Beef Jerky", batch: "JRK-B10", desc: "Original smoked beef jerky, shelf stable", qty: 15, pkg: "Box",
    ipfs: { ingredients: "Beef, salt, sugar, garlic powder, onion powder, black pepper, smoke flavoring", storageTemp: "Room temperature (60-75F)", expiryDate: "2027-06-30", certifications: "USDA Inspected, Non-GMO",
      nutrition: { servingSize: "1 oz (28g)", calories: 80, protein: 15, fat: 1, carbs: 3, sodium: 410, fiber: 0, sugar: 2, cholesterol: 25 } },
    stage: "sold" },
  // Chain 2: Heartland Beef -> Central Plains -> Corner Butcher
  { name: "Angus Burger Patties", batch: "ABP-B11", desc: "1/3 lb certified Angus burger patties, 85/15", qty: 20, pkg: "Box",
    ipfs: { ingredients: "100% Certified Angus Ground Beef", storageTemp: "0F (-18C) frozen", expiryDate: "2027-04-15", certifications: "Certified Angus, USDA Inspected",
      nutrition: { servingSize: "5.3 oz (150g)", calories: 375, protein: 32, fat: 27, carbs: 0, sodium: 95, fiber: 0, sugar: 0, cholesterol: 110 } },
    stage: "dt", chain: 2 },
  { name: "Grass-Fed Sirloin", batch: "GFS-B12", desc: "Top sirloin steak, 100% grass-fed and finished", qty: 10, pkg: "Box",
    ipfs: { ingredients: "100% Grass-Fed Beef Sirloin", storageTemp: "28-32F (-2 to 0C)", expiryDate: "2027-02-20", certifications: "Certified Angus, Grass Fed, USDA Inspected",
      nutrition: { servingSize: "8 oz (227g)", calories: 280, protein: 46, fat: 10, carbs: 0, sodium: 70, fiber: 0, sugar: 0, cholesterol: 90 } },
    stage: "rt", chain: 2 },
  { name: "Beef Kabob Cuts", batch: "KBB-B13", desc: "Pre-cut sirloin kabob cubes, marinated", qty: 5, pkg: "Unit",
    ipfs: { ingredients: "Beef sirloin, olive oil, garlic, rosemary, salt, black pepper", storageTemp: "28-32F (-2 to 0C)", expiryDate: "2027-01-10", certifications: "USDA Inspected, Halal",
      nutrition: { servingSize: "5 oz (142g)", calories: 230, protein: 30, fat: 12, carbs: 1, sodium: 320, fiber: 0, sugar: 0, cholesterol: 80 } },
    stage: "rt", chain: 2 },
  // Chain 3: Ozark Valley Ranch -> DT[0] -> RT[0]
  { name: "Ozark Lamb Chops", batch: "OLC-B14", desc: "French-cut lamb rib chops, pasture raised", qty: 12, pkg: "Box",
    ipfs: { ingredients: "100% Pasture-Raised Lamb Rib", storageTemp: "28-32F (-2 to 0C)", expiryDate: "2027-02-05", certifications: "USDA Inspected, Free Range, Certified Organic",
      nutrition: { servingSize: "4 oz (113g)", calories: 250, protein: 22, fat: 18, carbs: 0, sodium: 65, fiber: 0, sugar: 0, cholesterol: 85 } },
    stage: "rt", chain: 3 },
  { name: "Free Range Chicken", batch: "FRC-B15", desc: "Whole free range chicken, air chilled", qty: 30, pkg: "Pallet",
    ipfs: { ingredients: "100% Free Range Whole Chicken", storageTemp: "28-32F (-2 to 0C)", expiryDate: "2027-01-18", certifications: "Free Range, USDA Inspected, Non-GMO",
      nutrition: { servingSize: "4 oz (113g)", calories: 190, protein: 28, fat: 8, carbs: 0, sodium: 75, fiber: 0, sugar: 0, cholesterol: 85 } },
    stage: "mf", chain: 3 },
];

async function main() {
  const provider = ethers.provider;
  const [root] = await ethers.getSigners();
  console.log("RootGA:", root.address);

  const did = C("did", root);
  const trust = C("trust", root);
  const cred = C("cred", root);
  const pt = C("pt", root);
  const ks = C("ks", root);
  const now = (await provider.getBlock("latest")).timestamp;
  const exp1yr = now + 365 * 86400;
  const exp10d = now + 10 * 86400; // short expiry for expired-scenario licence test

  // ---- wallets ----
  const lg0 = W(keys.lg[0]), lg1 = W(keys.lg[1]);
  const mf0 = W(keys.mf[0]), mf1 = W(keys.mf[1]), mf2 = W(keys.mf[2]);
  const dt0 = W(keys.dt[0]), dt1 = W(keys.dt[1]);
  const rt0 = W(keys.rt[0]), rt1 = W(keys.rt[1]);
  const allWallets = [lg0, lg1, mf0, mf1, mf2, dt0, dt1, rt0, rt1];
  const chains = {
    1: { mf: mf0, dt: dt0, rt: rt0 },
    2: { mf: mf1, dt: dt1, rt: rt1 },
    3: { mf: mf2, dt: dt0, rt: rt0 },
  };

  // ======== STEP 1: Fund all wallets ========
  console.log("\n=== STEP 1: Funding wallets ===");
  for (const w of allWallets) {
    const bal = await provider.getBalance(w.address);
    if (bal < ethers.parseEther("0.02")) {
      await (await root.sendTransaction({ to: w.address, value: ethers.parseEther("0.05") })).wait();
      console.log("  Funded", w.address.slice(0, 10));
    } else {
      console.log("  OK", w.address.slice(0, 10), "balance:", ethers.formatEther(bal));
    }
  }

  // ======== STEP 2: Register actors (skip if already registered) ========
  console.log("\n=== STEP 2: Registering actors ===");
  async function tryRegister(label, fn) {
    try { await fn(); console.log("  Registered:", label); }
    catch (e) {
      if (/already|registered|active/i.test(e.message || e.reason || "")) console.log("  Already registered:", label);
      else throw e;
    }
  }

  // LG[0] - already registered by user, but be safe
  await tryRegister("Missouri Jackson LG", async () => {
    await (await did.registerLocalGovt(lg0.address, keys.lg[0].name, keys.lg[0].region)).wait();
    await (await trust.authorizeIssuer(lg0.address, "LocalGovt")).wait();
  });
  await tryRegister("Greene County LG", async () => {
    await (await did.registerLocalGovt(lg1.address, keys.lg[1].name, keys.lg[1].region)).wait();
    await (await trust.authorizeIssuer(lg1.address, "LocalGovt")).wait();
  });
  await tryRegister(keys.mf[0].name + " (MF)", async () => { await (await did.connect(mf0).registerDID("Manufacturer", keys.mf[0].name)).wait(); });
  await tryRegister(keys.mf[1].name + " (MF)", async () => { await (await did.connect(mf1).registerDID("Manufacturer", keys.mf[1].name)).wait(); });
  await tryRegister(keys.mf[2].name + " (MF)", async () => { await (await did.connect(mf2).registerDID("Manufacturer", keys.mf[2].name)).wait(); });
  await tryRegister(keys.dt[0].name + " (DT)", async () => { await (await did.connect(dt0).registerDID("Distributor", keys.dt[0].name)).wait(); });
  await tryRegister(keys.dt[1].name + " (DT)", async () => { await (await did.connect(dt1).registerDID("Distributor", keys.dt[1].name)).wait(); });
  await tryRegister(keys.rt[0].name + " (RT)", async () => { await (await did.connect(rt0).registerDID("Retailer", keys.rt[0].name)).wait(); });
  await tryRegister(keys.rt[1].name + " (RT)", async () => { await (await did.connect(rt1).registerDID("Retailer", keys.rt[1].name)).wait(); });

  // ======== STEP 3: Publish encryption keys ========
  console.log("\n=== STEP 3: Publishing encryption keys ===");
  for (const w of allWallets) {
    const existing = await ks.getEncPubKey(w.address);
    if (ethers.getBytes(existing).length > 0) {
      console.log("  Already has key:", w.address.slice(0, 10));
    } else {
      await publishEncKey(w, ks);
    }
  }

  // ======== STEP 4: Issue licences ========
  console.log("\n=== STEP 4: Issuing licences ===");
  async function tryLicence(label, issuer, holder, expiry) {
    try {
      const existing = await cred.activeCredentialFrom(issuer.address, holder.address);
      if (existing !== ethers.ZeroHash) { console.log("  Already licensed:", label); return; }
    } catch {}
    try {
      await (await cred.connect(issuer).issueCredential(holder.address, expiry)).wait();
      console.log("  Licensed:", label);
    } catch (e) {
      if (/already/i.test(e.message || e.reason || "")) console.log("  Already licensed:", label);
      else throw e;
    }
  }

  // Chain 1: LG0 -> MF0 -> DT0 -> RT0
  await tryLicence("LG0 -> MF0", lg0, mf0, exp1yr);
  await tryLicence("MF0 -> DT0", mf0, dt0, exp1yr);
  await tryLicence("DT0 -> RT0", dt0, rt0, exp1yr);

  // Chain 2: LG1 -> MF1 -> DT1 -> RT1
  await tryLicence("LG1 -> MF1", lg1, mf1, exp1yr);
  await tryLicence("MF1 -> DT1", mf1, dt1, exp1yr);
  await tryLicence("DT1 -> RT1", dt1, rt1, exp1yr);

  // Chain 3: LG0 -> MF2 (Ozark uses same DT0/RT0, MF2 must license DT0)
  await tryLicence("LG0 -> MF2", lg0, mf2, exp1yr);
  await tryLicence("MF2 -> DT0", mf2, dt0, exp1yr);

  // ======== STEP 5: Create products ========
  console.log("\n=== STEP 5: Creating 15 products ===");
  const created = [];
  for (const p of PRODUCTS) {
    const chain = chains[p.chain || 1];
    const ipfsData = {
      name: p.name, batchNumber: p.batch, description: p.desc,
      quantity: String(p.qty), createdAt: new Date().toISOString(), manufacturer: chain.mf.address,
      ...p.ipfs,
    };
    const result = await createEncryptedProduct(pt, ks, chain.mf, {
      name: p.name, batch: p.batch, desc: p.desc, qty: p.qty, pkg: p.pkg, ipfsData,
    });
    created.push({ ...p, ...result, chain: p.chain || 1 });
    await sleep(200);
  }

  // ======== STEP 6: Move products through supply chain ========
  console.log("\n=== STEP 6: Moving products through supply chain ===");

  for (const p of created) {
    const ch = chains[p.chain];

    if (p.stage === "mf") {
      console.log(`  #${p.id} "${p.name}" - stays at MF`);
      continue;
    }

    // Ship MF -> DT
    console.log(`  #${p.id} "${p.name}" - shipping MF -> DT`);
    await (await pt.connect(ch.mf).shipTo(p.id, ch.dt.address)).wait();
    if (p.cid) {
      try { await grantAccess(ks, ch.mf, p.cid, ch.dt.address); }
      catch (e) { console.log("    grant access warning:", e.message?.slice(0, 60)); }
    }

    if (p.stage === "transit-dt") {
      console.log(`    -> left in transit to DT`);
      continue;
    }

    // DT confirms receipt
    await (await pt.connect(ch.dt).confirmReceipt(p.id)).wait();
    console.log("    DT confirmed");

    if (p.stage === "dt" || p.stage === "expired-dt") {
      console.log(`    -> stays at DT${p.stage === "expired-dt" ? " (EXPIRED product)" : ""}`);
      continue;
    }

    // Ship DT -> RT
    await (await pt.connect(ch.dt).shipTo(p.id, ch.rt.address)).wait();
    if (p.cid) {
      try { await grantAccess(ks, ch.dt, p.cid, ch.rt.address); }
      catch (e) { console.log("    grant access warning:", e.message?.slice(0, 60)); }
    }

    // RT confirms receipt (status becomes Delivered)
    await (await pt.connect(ch.rt).confirmReceipt(p.id)).wait();
    console.log("    RT confirmed (Delivered)");

    if (p.stage === "rt") {
      console.log(`    -> stays at RT (Delivered)`);
      continue;
    }

    if (p.stage === "sold") {
      await (await pt.connect(ch.rt).markSold(p.id)).wait();
      console.log("    -> Sold");
      continue;
    }

    if (p.stage === "returned") {
      await (await pt.connect(ch.rt).returnToSender(p.id, "Damaged in transit")).wait();
      console.log("    -> Return initiated to DT");
      continue;
    }

    if (p.stage === "split-box") {
      // Split Pallet (20) into 4 Boxes of 5
      console.log("    Splitting into Boxes...");
      for (let i = 0; i < 4; i++) {
        let childPtr = JSON.stringify({ pkg: "Box" });
        try {
          const ptr = JSON.parse((await pt.getProduct(p.id)).ipfsCID);
          if (ptr?.pub) childPtr = JSON.stringify({ pkg: "Box", pub: ptr.pub });
        } catch {}
        const childId = Number(await pt.totalProducts()) + 1;
        await (await pt.connect(ch.rt)["splitProduct(uint256,uint256,string)"](p.id, 5, childPtr)).wait();
        console.log(`      Split child #${childId} (Box, qty 5)`);
      }
      continue;
    }

    if (p.stage === "split-sell") {
      // Split Box (10) into 5 Units of 2, sell 2 of them
      console.log("    Splitting into Units and selling some...");
      const childIds = [];
      for (let i = 0; i < 5; i++) {
        let childPtr = JSON.stringify({ pkg: "Unit" });
        try {
          const ptr = JSON.parse((await pt.getProduct(p.id)).ipfsCID);
          if (ptr?.pub) childPtr = JSON.stringify({ pkg: "Unit", pub: ptr.pub });
        } catch {}
        const childId = Number(await pt.totalProducts()) + 1;
        await (await pt.connect(ch.rt)["splitProduct(uint256,uint256,string)"](p.id, 2, childPtr)).wait();
        childIds.push(childId);
        console.log(`      Split child #${childId} (Unit, qty 2)`);
      }
      // Sell first 2 split children
      for (let i = 0; i < 2; i++) {
        await (await pt.connect(ch.rt).markSold(childIds[i])).wait();
        console.log(`      Sold #${childIds[i]}`);
      }
      continue;
    }
  }

  console.log("\n=== DONE ===");
  console.log("15 products created with IPFS encryption, various stages:");
  console.log("  - Products at MF (InStock): 2");
  console.log("  - In transit to DT: 1");
  console.log("  - At DT (InStock): 2 (one EXPIRED)");
  console.log("  - At RT (Delivered): 5");
  console.log("  - Sold: 2 (+ 2 split units sold)");
  console.log("  - Returned (InTransit): 1");
  console.log("  - Split from Pallet to Boxes: 1 (4 children)");
  console.log("  - Split from Box to Units: 1 (5 children, 2 sold)");
}

main().catch((e) => { console.error(e); process.exit(1); });
