const { ethers } = require("hardhat");
const dep = require("../src/deployment.json");

async function main() {
  const provider = ethers.provider;
  const contracts = {};
  for (const [k, v] of Object.entries(dep.contracts)) {
    if (v.abi && v.abi.length > 0) {
      contracts[k] = new ethers.Contract(v.address, v.abi, provider);
    }
  }
  const pt = contracts.pt;

  const totalProducts = Number(await pt.totalProducts());
  const latestBlock = await provider.getBlockNumber();
  const deployBlock = dep.deployBlock || 0;
  console.log(`\n=== CHAIN METRICS ===`);
  console.log(`Total products on-chain: ${totalProducts}`);
  console.log(`Deploy block: ${deployBlock}`);
  console.log(`Latest block: ${latestBlock}`);
  console.log(`Blocks since deploy: ${latestBlock - deployBlock}`);

  const gasByType = {};
  const txTimes = [];

  console.log(`\nScanning blocks ${deployBlock} to ${latestBlock} (${latestBlock - deployBlock} blocks) ...`);

  // Scan in chunks of 100 blocks
  const CHUNK = 100;
  for (let start = deployBlock; start <= latestBlock; start += CHUNK) {
    const end = Math.min(start + CHUNK - 1, latestBlock);
    if ((start - deployBlock) % 500 === 0) process.stdout.write(`  block ${start} / ${latestBlock}...\r`);

    for (let b = start; b <= end; b++) {
      let block;
      try { block = await provider.getBlock(b); } catch { continue; }
      if (!block || !block.transactions || block.transactions.length === 0) continue;

      for (const txHash of block.transactions) {
        let receipt, tx;
        try {
          [receipt, tx] = await Promise.all([
            provider.getTransactionReceipt(txHash),
            provider.getTransaction(txHash)
          ]);
        } catch { continue; }
        if (!receipt || !tx || !tx.data || tx.data === "0x") continue;

        const gasUsed = Number(receipt.gasUsed);

        let fnName = tx.data.slice(0, 10);
        for (const [name, contract] of Object.entries(contracts)) {
          try {
            const parsed = contract.interface.parseTransaction({ data: tx.data });
            if (parsed) { fnName = `${name}.${parsed.name}`; break; }
          } catch {}
        }

        if (!gasByType[fnName]) gasByType[fnName] = { count: 0, totalGas: 0, min: Infinity, max: 0 };
        gasByType[fnName].count++;
        gasByType[fnName].totalGas += gasUsed;
        gasByType[fnName].min = Math.min(gasByType[fnName].min, gasUsed);
        gasByType[fnName].max = Math.max(gasByType[fnName].max, gasUsed);

        txTimes.push({ block: b, timestamp: block.timestamp, gasUsed });
      }
    }
  }

  console.log(`\n\n=== GAS USAGE BY FUNCTION ===`);
  console.log(`${"Function".padEnd(35)} ${"Count".padStart(6)} ${"Avg Gas".padStart(12)} ${"Min Gas".padStart(12)} ${"Max Gas".padStart(12)}`);
  console.log("-".repeat(80));

  const sorted = Object.entries(gasByType).sort((a, b) => b[1].count - a[1].count);
  let totalGasAll = 0;
  let totalTxAll = 0;
  for (const [fn, data] of sorted) {
    const avg = Math.round(data.totalGas / data.count);
    console.log(`${fn.padEnd(35)} ${String(data.count).padStart(6)} ${String(avg).padStart(12)} ${String(data.min).padStart(12)} ${String(data.max).padStart(12)}`);
    totalGasAll += data.totalGas;
    totalTxAll += data.count;
  }

  console.log("-".repeat(80));
  console.log(`${"TOTAL".padEnd(35)} ${String(totalTxAll).padStart(6)} ${String(Math.round(totalGasAll / totalTxAll)).padStart(12)}`);
  console.log(`Total gas consumed: ${totalGasAll.toLocaleString()}`);

  if (txTimes.length >= 2) {
    const minTs = Math.min(...txTimes.map(t => t.timestamp));
    const maxTs = Math.max(...txTimes.map(t => t.timestamp));
    const duration = maxTs - minTs;
    if (duration > 0) {
      console.log(`\n=== THROUGHPUT ===`);
      console.log(`Total transactions: ${txTimes.length}`);
      console.log(`Time span: ${duration} seconds (${(duration/60).toFixed(1)} min)`);
      console.log(`Throughput: ${(txTimes.length / duration).toFixed(2)} tx/sec`);

      const blockTxCounts = {};
      txTimes.forEach(t => { blockTxCounts[t.block] = (blockTxCounts[t.block] || 0) + 1; });
      const txPerBlock = Object.values(blockTxCounts);
      const avgTxPerBlock = (txPerBlock.reduce((a,b) => a+b, 0) / txPerBlock.length).toFixed(1);
      const maxTxPerBlock = Math.max(...txPerBlock);
      console.log(`Blocks with transactions: ${txPerBlock.length}`);
      console.log(`Avg tx/block: ${avgTxPerBlock}`);
      console.log(`Max tx/block: ${maxTxPerBlock}`);
    }
  }

  // Contract sizes
  console.log(`\n=== CONTRACT DEPLOYMENT ===`);
  for (const [k, v] of Object.entries(dep.contracts)) {
    if (v.address) {
      const code = await provider.getCode(v.address);
      console.log(`${(v.name || k).padEnd(25)} ${v.address}   bytecode: ${((code.length - 2) / 2).toLocaleString()} bytes`);
    }
  }
}

main().catch(e => { console.error(e); process.exit(1); });
