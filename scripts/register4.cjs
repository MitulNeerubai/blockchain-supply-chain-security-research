const fs = require("fs");
const path = require("path");
const hre = require("hardhat");
const { ethers } = hre;
const { p256 } = require("@noble/curves/p256");
const dep = require("../src/deployment.json");
const keys = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "demo-wallets.json"), "utf8"));

async function deriveAndPublishEncKey(w, ks) {
  const address = ethers.getAddress(w.address);
  const msg = `DIDLab Encryption Key\nAddress:${address}`;
  const sig = await w.signMessage(msg);
  const seed = ethers.getBytes(ethers.keccak256(ethers.getBytes(sig)));
  const pubRaw = p256.getPublicKey(seed, false);
  await (await ks.connect(w).setEncPubKey(pubRaw)).wait();
  console.log("  Encryption key published for", address.slice(0, 10));
}

async function main() {
  const provider = ethers.provider;
  const [root] = await ethers.getSigners();
  console.log("RootGA:", root.address);
  const C = (k, s) => new ethers.Contract(dep.contracts[k].address, dep.contracts[k].abi, s);
  const ks = C("ks", root);
  const expiresAt = (await provider.getBlock("latest")).timestamp + 365 * 86400;

  const wallet = entry => new ethers.Wallet(entry.privateKey, provider);
  const lg = wallet(keys.lg[0]);
  const mf = wallet(keys.mf[0]);
  const dt = wallet(keys.dt[0]);
  const rt = wallet(keys.rt[0]);

  for (const w of [lg, mf, dt, rt]) {
    const bal = await provider.getBalance(w.address);
    if (bal < ethers.parseEther("0.01")) {
      await (await root.sendTransaction({ to: w.address, value: ethers.parseEther("0.03") })).wait();
      console.log("Funded", w.address.slice(0, 10));
    } else {
      console.log("Already funded", w.address.slice(0, 10));
    }
  }

  console.log("\nRegistering LG:", keys.lg[0].name);
  await (await C("did", root).registerLocalGovt(lg.address, keys.lg[0].name, keys.lg[0].region)).wait();
  await (await C("trust", root).authorizeIssuer(lg.address, "LocalGovt")).wait();
  console.log("  OK: registered + authorized");

  console.log("Registering MF:", keys.mf[0].name);
  await (await C("did", mf).registerDID("Manufacturer", keys.mf[0].name)).wait();
  console.log("  OK");

  console.log("Registering DT:", keys.dt[0].name);
  await (await C("did", dt).registerDID("Distributor", keys.dt[0].name)).wait();
  console.log("  OK");

  console.log("Registering RT:", keys.rt[0].name);
  await (await C("did", rt).registerDID("Retailer", keys.rt[0].name)).wait();
  console.log("  OK");

  console.log("\nPublishing encryption keys...");
  for (const w of [lg, mf, dt, rt]) {
    await deriveAndPublishEncKey(w, ks);
  }

  console.log("\nIssuing licences...");
  await (await C("cred", lg).issueCredential(mf.address, expiresAt)).wait();
  console.log("  LG0 -> MF0 OK");
  await (await C("cred", mf).issueCredential(dt.address, expiresAt)).wait();
  console.log("  MF0 -> DT0 OK");
  await (await C("cred", dt).issueCredential(rt.address, expiresAt)).wait();
  console.log("  DT0 -> RT0 OK");

  console.log("\nDone! 4 wallets registered with encryption keys: LG -> MF -> DT -> RT");
}

main().catch(e => { console.error(e); process.exit(1); });
