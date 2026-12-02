const fs = require("fs");
const path = require("path");
const hre = require("hardhat");
const { ethers } = hre;
const { p256 } = require("@noble/curves/p256");
const dep = require("../src/deployment.json");
const keys = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "demo-wallets.json"), "utf8"));

async function main() {
  const provider = ethers.provider;
  const [root] = await ethers.getSigners();
  const ks = new ethers.Contract(dep.contracts.ks.address, dep.contracts.ks.abi, root);

  const wallet = entry => new ethers.Wallet(entry.privateKey, provider);
  const all = [
    { label: "LG0", w: wallet(keys.lg[0]) },
    { label: "MF0", w: wallet(keys.mf[0]) },
    { label: "DT0", w: wallet(keys.dt[0]) },
    { label: "RT0", w: wallet(keys.rt[0]) },
  ];

  for (const { label, w } of all) {
    const address = ethers.getAddress(w.address);
    const existing = await ks.getEncPubKey(address);
    if (existing && existing !== "0x" && ethers.getBytes(existing).length === 65) {
      console.log(`${label} (${address.slice(0, 10)}) already has an encryption key - skipping`);
      continue;
    }

    const msg = `DIDLab Encryption Key\nAddress:${address}`;
    const sig = await w.signMessage(msg);
    const seed = ethers.getBytes(ethers.keccak256(ethers.getBytes(sig)));
    const pubRaw = p256.getPublicKey(seed, false);
    await (await ks.connect(w).setEncPubKey(pubRaw)).wait();
    console.log(`${label} (${address.slice(0, 10)}) encryption key published`);
  }

  console.log("\nDone! All 4 wallets now have encryption keys on-chain.");
}

main().catch(e => { console.error(e); process.exit(1); });
