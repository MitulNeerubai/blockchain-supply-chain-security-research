// scripts/seed-demo.cjs - populate the chain with realistic demo data.
//
// Uses wallet keys from demo-wallets.json. Skips registration/licencing
// for wallets already on-chain (try/catch). Creates 15 products at
// different stages with full 4-level packaging splits.
//
//   ALLOW_BESU=1 npx hardhat run scripts/seed-demo.cjs --network besu
//   npx hardhat run scripts/seed-demo.cjs --network localhost

const fs = require("fs");
const path = require("path");
const hre = require("hardhat");
const { ethers } = hre;
const dep = require("../src/deployment.json");
const keys = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "demo-wallets.json"), "utf8"));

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
  const { chainId } = await provider.getNetwork();
  const expiresAt = (await provider.getBlock("latest")).timestamp + 365 * 86400;

  const fee = await provider.getFeeData();
  const gasPrice = fee.gasPrice ?? fee.maxFeePerGas ?? 0n;
  const needFund = gasPrice > 0n;
  const FUND = process.env.FUND_ETH || "0.03";

  console.log(`Network: ${NET} (chainId ${chainId})  gasPrice=${gasPrice}`);
  console.log(`RootGA: ${root.address}\n`);

  // ── Load wallets from demo-wallets.json ─────────────────────────────────
  const wallet = entry => new ethers.Wallet(entry.privateKey, provider);
  const lgW = keys.lg.map(wallet);
  const mfW = keys.mf.map(wallet);
  const dtW = keys.dt.map(wallet);
  const rtW = keys.rt.map(wallet);
  const allW = [...lgW, ...mfW, ...dtW, ...rtW];

  // ── Fund wallets that need gas ──────────────────────────────────────────
  if (needFund) {
    const per = ethers.parseEther(FUND);
    console.log(`Funding wallets with ${FUND} ETH each...`);
    for (const w of allW) {
      const bal = await provider.getBalance(w.address);
      if (bal < per / 2n) {
        const tx = await root.sendTransaction({ to: w.address, value: per });
        await tx.wait();
        console.log(`  Funded ${w.address.slice(0, 10)}...`);
      } else {
        console.log(`  ${w.address.slice(0, 10)}... already has ${ethers.formatEther(bal)} ETH`);
      }
    }
  }

  // ── Helper: try a tx, skip if it reverts (already registered etc.) ─────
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

  // ── 1. Register companies ──────────────────────────────────────────────
  // LG0, MF0("MF"), DT0("DT"), RT0("RT") are already on-chain - skip them
  console.log("\n1. Registering NEW companies (skipping LG0, MF0, DT0, RT0 - already on chain)...");
  // LG1 only (LG0 already registered)
  for (let i = 1; i < keys.lg.length; i++) {
    await tryTx(`LG: ${keys.lg[i].name}`, C("did", root).registerLocalGovt(lgW[i].address, keys.lg[i].name, keys.lg[i].region));
    await tryTx(`Authorize LG${i}`, C("trust", root).authorizeIssuer(lgW[i].address, "LocalGovt"));
  }
  // MF1-3 only (MF0 already registered as "MF")
  for (let i = 1; i < keys.mf.length; i++) {
    await tryTx(`MF: ${keys.mf[i].name}`, C("did", mfW[i]).registerDID("Manufacturer", keys.mf[i].name));
  }
  // DT1-3 only (DT0 already registered as "DT")
  for (let i = 1; i < keys.dt.length; i++) {
    await tryTx(`DT: ${keys.dt[i].name}`, C("did", dtW[i]).registerDID("Distributor", keys.dt[i].name));
  }
  // RT1-3 only (RT0 already registered as "RT")
  for (let i = 1; i < keys.rt.length; i++) {
    await tryTx(`RT: ${keys.rt[i].name}`, C("did", rtW[i]).registerDID("Retailer", keys.rt[i].name));
  }

  // ── 2. Issue licences ──────────────────────────────────────────────────
  // Skip LG0->MF0, MF0->DT0, DT0->RT0 (already on chain)
  console.log("\n2. Issuing NEW licences (skipping existing LG0->MF0, MF0->DT0, DT0->RT0)...");
  // LG -> MF: skip [0,0] (already exists), do LG0->MF1, LG1->MF2, LG1->MF3
  const lgMf = [[0,1], [1,2], [1,3]];
  for (const [l, m] of lgMf) {
    await tryTx(`LG${l} -> MF${m} (${keys.mf[m].name})`, C("cred", lgW[l]).issueCredential(mfW[m].address, expiresAt));
  }
  // MF -> DT: skip [0,0] (already exists), do MF0->DT1, MF1->DT1, MF2->DT2, MF3->DT3
  const mfDt = [[0,1], [1,1], [2,2], [3,3]];
  for (const [m, d] of mfDt) {
    await tryTx(`MF${m} -> DT${d}`, C("cred", mfW[m]).issueCredential(dtW[d].address, expiresAt));
  }
  // DT -> RT: skip [0,0] (already exists), do DT0->RT1, DT1->RT1, DT2->RT2, DT3->RT3
  const dtRt = [[0,1], [1,1], [2,2], [3,3]];
  for (const [d, r] of dtRt) {
    await tryTx(`DT${d} -> RT${r}`, C("cred", dtW[d]).issueCredential(rtW[r].address, expiresAt));
  }

  // ── 3. Create products ─────────────────────────────────────────────────
  console.log("\n3. Creating products...");
  const pt = s => C("pt", s);
  const createdTopic = pt(root).interface.getEvent("ProductCreated").topicHash;
  const splitTopic = pt(root).interface.getEvent("ProductSplit").topicHash;
  const pkg = level => JSON.stringify({ pkg: level });

  async function create(signer, name, qty, desc, batch, level) {
    const cid = level ? pkg(level) : "";
    const rc = await (await pt(signer).createProduct(name, cid, qty, desc, batch, 15)).wait();
    const id = pt(signer).interface.parseLog(rc.logs.find(l => l.topics[0] === createdTopic)).args.id;
    return Number(id);
  }
  async function ship(from, id, to) { await (await pt(from).shipTo(id, to.address)).wait(); }
  async function confirm(signer, id) { await (await pt(signer).confirmReceipt(id)).wait(); }
  async function split(signer, id, qty, childLevel) {
    const cid = childLevel ? pkg(childLevel) : "";
    const rc = await (await pt(signer)['splitProduct(uint256,uint256,string)'](id, qty, cid)).wait();
    const log = rc.logs.find(l => l.topics[0] === splitTopic);
    return Number(pt(signer).interface.parseLog(log).args.childId);
  }

  // ── MF0 products ("MF") ─────────────────────────────────────────────────
  const p1 = await create(mfW[0], "Angus Beef Ribeye - 12oz",   500,  "USDA Choice grade, dry-aged 21 days",          "MF-B001", "Pallet");
  console.log(`  #${p1} Angus Beef Ribeye (Pallet, 500)`);
  const p2 = await create(mfW[0], "Ground Beef 80/20 - 1lb",    1200, "Fresh ground, family pack",                     "MF-B002", "Pallet");
  console.log(`  #${p2} Ground Beef 80/20 (Pallet, 1200)`);
  const p3 = await create(mfW[0], "Prime Sirloin Steak - 16oz", 300,  "USDA Prime, hand-trimmed",                      "MF-B003", "Pallet");
  console.log(`  #${p3} Prime Sirloin (Pallet, 300)`);
  const p4 = await create(mfW[0], "New York Strip - 14oz",      400,  "USDA Choice, center cut",                       "MF-B004", "Pallet");
  console.log(`  #${p4} New York Strip (Pallet, 400)`);
  const p5 = await create(mfW[0], "Bone-in Short Loin - 2lb",   250,  "Premium cut, great for grilling",               "MF-B005", "Pallet");
  console.log(`  #${p5} Bone-in Short Loin (Pallet, 250)`);

  // ── MF1 products (Heartland Beef) ──────────────────────────────────────
  const p6 = await create(mfW[1], "Beef Chuck Roast - 3lb",     400,  "Bone-in, slow cooker ready",                    "HB-B001", "Pallet");
  console.log(`  #${p6} Beef Chuck Roast (Pallet, 400)`);
  const p7 = await create(mfW[1], "Wagyu Burger Patties - 4pk",  200,  "American Wagyu blend, 6oz each",               "HB-B002", "Pallet");
  console.log(`  #${p7} Wagyu Burger Patties (Pallet, 200)`);
  const p8 = await create(mfW[1], "Beef Jerky Strips - 8oz",    800,  "Hickory smoked, ready to package",              "HB-B003", "Pallet");
  console.log(`  #${p8} Beef Jerky Strips (Pallet, 800)`);
  const p9 = await create(mfW[1], "Smoked Beef Sausage - 1lb",  600,  "Applewood smoked, natural casing",              "HB-B004", "Pallet");
  console.log(`  #${p9} Smoked Beef Sausage (Pallet, 600)`);

  // ── MF2 products (Ozark Valley Ranch) ──────────────────────────────────
  const p10 = await create(mfW[2], "T-Bone Steak - 20oz",       250,  "Center cut, premium grade",                     "OVR-B001", "Pallet");
  console.log(`  #${p10} T-Bone Steak (Pallet, 250)`);
  const p11 = await create(mfW[2], "Beef Tenderloin - 2lb",     150,  "Whole tenderloin, trimmed",                     "OVR-B002", "Pallet");
  console.log(`  #${p11} Beef Tenderloin (Pallet, 150)`);
  const p12 = await create(mfW[2], "Flank Steak - 1.5lb",      600,  "Grass-fed, marinating cut",                     "OVR-B003", "Pallet");
  console.log(`  #${p12} Flank Steak (Pallet, 600)`);

  // ── MF3 products (Show-Me Meats LLC) ───────────────────────────────────
  const p13 = await create(mfW[3], "Short Ribs - 2lb",          350,  "English cut, braising quality",                 "SMM-B001", "Pallet");
  console.log(`  #${p13} Short Ribs (Pallet, 350)`);
  const p14 = await create(mfW[3], "Beef Brisket - 5lb",        180,  "Whole packer, competition grade",               "SMM-B002", "Pallet");
  console.log(`  #${p14} Beef Brisket (Pallet, 180)`);
  const p15 = await create(mfW[3], "Grass-Fed Ground Round 1lb", 350, "90/10 lean, pasture raised",                    "SMM-B003", "Pallet");
  console.log(`  #${p15} Grass-Fed Ground Round (Pallet, 350)`);

  // ── 4. Move products through supply chain ──────────────────────────────
  console.log("\n4. Moving products through supply chain...");

  // P1: MF0 -> DT0 -> RT0 (DELIVERED)
  await ship(mfW[0], p1, dtW[0]); await confirm(dtW[0], p1);
  await ship(dtW[0], p1, rtW[0]); await confirm(rtW[0], p1);
  console.log(`  #${p1} Angus Ribeye -> delivered to ${keys.rt[0].name}`);

  // P2: MF0 -> DT0 -> RT1 (SOLD)
  await ship(mfW[0], p2, dtW[0]); await confirm(dtW[0], p2);
  await ship(dtW[0], p2, rtW[1]); await confirm(rtW[1], p2);
  await (await pt(rtW[1]).markSold(p2)).wait();
  console.log(`  #${p2} Ground Beef -> sold at ${keys.rt[1].name}`);

  // P3: MF0 -> DT0 (AT DISTRIBUTOR)
  await ship(mfW[0], p3, dtW[0]); await confirm(dtW[0], p3);
  console.log(`  #${p3} Prime Sirloin -> at distributor ${keys.dt[0].name}`);

  // P4: MF0 -> DT0, then FULL 4-LEVEL SPLIT: Pallet -> Case -> Box -> Unit
  await ship(mfW[0], p4, dtW[0]); await confirm(dtW[0], p4);
  const p4case = await split(dtW[0], p4, 150, "Case");
  console.log(`  #${p4} NY Strip Pallet(400->250) split -> Case #${p4case} (150)`);
  const p4box = await split(dtW[0], p4case, 50, "Box");
  console.log(`  #${p4case} NY Strip Case(150->100) split -> Box #${p4box} (50)`);
  const p4unit = await split(dtW[0], p4box, 10, "Unit");
  console.log(`  #${p4box} NY Strip Box(50->40) split -> Unit #${p4unit} (10)`);
  // Ship the Unit to retailer
  await ship(dtW[0], p4unit, rtW[0]); await confirm(rtW[0], p4unit);
  console.log(`  #${p4unit} NY Strip Unit(10) -> delivered to ${keys.rt[0].name}`);

  // P5: MF0 -> DT0 -> RT0 (AT RETAILER)
  await ship(mfW[0], p5, dtW[0]); await confirm(dtW[0], p5);
  await ship(dtW[0], p5, rtW[0]); await confirm(rtW[0], p5);
  console.log(`  #${p5} Short Loin -> at retailer ${keys.rt[0].name}`);

  // P6: MF1 -> DT1 (IN TRANSIT TO DT - not confirmed)
  await ship(mfW[1], p6, dtW[1]);
  console.log(`  #${p6} Chuck Roast -> in transit to ${keys.dt[1].name}`);

  // P7: MF1 -> DT1 -> RT1 (AT RETAILER)
  await ship(mfW[1], p7, dtW[1]); await confirm(dtW[1], p7);
  await ship(dtW[1], p7, rtW[1]); await confirm(rtW[1], p7);
  console.log(`  #${p7} Wagyu Patties -> at retailer ${keys.rt[1].name}`);

  // P8: MF1 -> DT1 -> RT1 (AT RETAILER)
  await ship(mfW[1], p8, dtW[1]); await confirm(dtW[1], p8);
  await ship(dtW[1], p8, rtW[1]); await confirm(rtW[1], p8);
  console.log(`  #${p8} Beef Jerky -> at retailer ${keys.rt[1].name}`);

  // P9: MF1 -> DT1, split Pallet->Case, Case shipped to RT1
  await ship(mfW[1], p9, dtW[1]); await confirm(dtW[1], p9);
  const p9case = await split(dtW[1], p9, 200, "Case");
  console.log(`  #${p9} Sausage Pallet(600->400) split -> Case #${p9case} (200)`);
  await ship(dtW[1], p9case, rtW[1]); await confirm(rtW[1], p9case);
  console.log(`  #${p9case} Sausage Case -> at retailer ${keys.rt[1].name}`);

  // P10: AT MANUFACTURER (not shipped)
  console.log(`  #${p10} T-Bone Steak -> at manufacturer ${keys.mf[2].name}`);

  // P11: MF2 -> DT2 -> RT2 (DELIVERED, then RETURNED)
  await ship(mfW[2], p11, dtW[2]); await confirm(dtW[2], p11);
  await ship(dtW[2], p11, rtW[2]); await confirm(rtW[2], p11);
  await (await pt(rtW[2]).returnToSender(p11, "Quality issue - discoloration noticed")).wait();
  console.log(`  #${p11} Beef Tenderloin -> returned by ${keys.rt[2].name}`);

  // P12: MF2 -> DT2 (AT DISTRIBUTOR)
  await ship(mfW[2], p12, dtW[2]); await confirm(dtW[2], p12);
  console.log(`  #${p12} Flank Steak -> at distributor ${keys.dt[2].name}`);

  // P13: MF3 -> DT3 -> RT3 (IN TRANSIT TO RT)
  await ship(mfW[3], p13, dtW[3]); await confirm(dtW[3], p13);
  await ship(dtW[3], p13, rtW[3]);
  console.log(`  #${p13} Short Ribs -> in transit to ${keys.rt[3].name}`);

  // P14: AT MANUFACTURER (not shipped)
  console.log(`  #${p14} Beef Brisket -> at manufacturer ${keys.mf[3].name}`);

  // P15: MF3 -> DT3 -> RT3 (AT RETAILER)
  await ship(mfW[3], p15, dtW[3]); await confirm(dtW[3], p15);
  await ship(dtW[3], p15, rtW[3]); await confirm(rtW[3], p15);
  console.log(`  #${p15} Ground Round -> at retailer ${keys.rt[3].name}`);

  // ── 5. Licence request (pending approval) ─────────────────────────────
  console.log("\n5. Creating a pending licence request...");
  const applicant = ethers.Wallet.createRandom().connect(provider);
  if (needFund) await (await root.sendTransaction({ to: applicant.address, value: ethers.parseEther(FUND) })).wait();
  await (await C("did", applicant).registerDID("Distributor", "KC Metro Cold Chain")).wait();
  await (await C("cred", applicant).requestLicence(mfW[0].address)).wait();
  console.log(`  "KC Metro Cold Chain" applied to ${keys.mf[0].name} (pending)`);

  // ── Summary ────────────────────────────────────────────────────────────
  console.log("\n" + "=".repeat(55));
  console.log("DEMO DATA SEEDED");
  console.log("=".repeat(55));
  console.log(`Companies: 2 LG + 4 MF + 4 DT + 4 RT + 1 applicant`);
  console.log(`Products:  15 original + 4 split children = 19 total`);
  console.log("");
  console.log("Product stages:");
  console.log("  At manufacturer:           2");
  console.log("  In transit to distributor:  1");
  console.log("  At distributor:            4  (+ split children)");
  console.log("  In transit to retailer:    1");
  console.log("  At retailer (delivered):   5  (+ Unit from split)");
  console.log("  Sold:                      1");
  console.log("  Returned:                  1");
  console.log("");
  console.log("4-level split chain:");
  console.log("  Pallet(400) -> Case(150) -> Box(50) -> Unit(10)");
  console.log("=".repeat(55));
}

main().catch(e => { console.error(e); process.exit(1); });
