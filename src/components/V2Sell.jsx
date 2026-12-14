import { useState } from 'react'
import { ethers } from 'ethers'
import { reader } from '../lib/chain'
import { useDirectory, useLoad, useSession, useTx } from '../lib/app'
import { short } from '../lib/format'
import { getProof, levelLabel } from '../lib/merkle'
import { loadPalletTree, importPalletJSON } from '../lib/v2store'
import { Alert, Button, Card, Empty, Loading, Modal } from './ui'

export function V2SellPanel() {
  const s = useSession()
  const d = useDirectory()
  const { run, busy } = useTx()
  const [importErr, setImportErr] = useState('')
  const [sellModal, setSellModal] = useState(null)

  const pallets = useLoad(async () => {
    const allIds = await reader().ptv2.getAllPalletIds()
    if (!allIds.length) return []
    const rows = await Promise.all(allIds.map(id => reader().ptv2.getPallet(id)))
    return rows
      .filter(r => r.manufacturer !== ethers.ZeroAddress)
      .map(normPallet)
      .filter(p => loadPalletTree(p.palletId))
  }, [s.address])

  async function handleImport(e) {
    const file = e.target.files?.[0]
    if (!file) return
    setImportErr('')
    try { await importPalletJSON(file); pallets.reload() }
    catch (err) { setImportErr(err.message) }
    e.target.value = ''
  }

  async function markSold(palletId, unit) {
    const tree = loadPalletTree(palletId)
    if (!tree) { alert('Tree data not found.'); return }

    const proof = getProof(tree, unit.id)
    await run('v2sell:' + unit.id.slice(0, 10), () => s.write.ptv2.markSold(
      palletId, unit.id, proof.level, proof.parentId, proof.proof
    ), {
      success: 'Unit marked as sold.',
      onDone: () => { setSellModal(null); pallets.reload() },
    })
  }

  return (
    <div className="stack">
      <Card title="Sell products" subtitle="Mark individual units as sold to customers. Duplicate sales are flagged on-chain to detect copied labels."
        actions={<>
          <label className="btn btn-ghost btn-sm" style={{ cursor: 'pointer' }}>
            Import pallet <input type="file" accept=".json" onChange={handleImport} hidden />
          </label>
          <Button variant="ghost" size="sm" onClick={pallets.reload}>Refresh</Button>
        </>}>
        {importErr && <Alert type="error">{importErr}</Alert>}
        {pallets.loading ? <Loading /> : pallets.error ? <Alert type="error">{pallets.error}</Alert>
          : !pallets.data?.length ? <Empty icon="🏪" title="No pallet data">Import a pallet JSON from the distributor/manufacturer.</Empty>
          : pallets.data.map(p => (
            <div key={p.palletId} className="card" style={{ padding: 14, marginBottom: 8 }}>
              <div className="row-between">
                <div>
                  <b>{p.productName}</b> <span className="muted small">Batch: {p.batchNumber}</span>
                  <div className="muted small">{p.numUnits} units - by {d.name(p.manufacturer)}</div>
                </div>
                <Button size="sm" variant="success" onClick={() => setSellModal(p)}>Sell units</Button>
              </div>
            </div>
          ))}
      </Card>
      {sellModal && <SellModal pallet={sellModal} onSell={markSold} busy={busy} onClose={() => setSellModal(null)} />}
    </div>
  )
}

function SellModal({ pallet, onSell, busy, onClose }) {
  const [saleInfo, setSaleInfo] = useState({})
  const tree = loadPalletTree(pallet.palletId)
  const units = tree?.units || []

  async function checkSale(unitId) {
    try {
      const info = await reader().ptv2.getSaleInfo(unitId)
      setSaleInfo(prev => ({ ...prev, [unitId]: { count: Number(info.count), seller: info.firstSeller, time: Number(info.firstSaleTime) } }))
    } catch {}
  }

  return (
    <Modal title={`Sell units - ${pallet.productName}`} onClose={onClose} width={600}>
      <p className="muted small" style={{ marginBottom: 12 }}>Select a unit to sell. Duplicate sales are flagged on-chain.</p>
      <div style={{ maxHeight: 400, overflow: 'auto' }}>
        {units.map((u, i) => {
          const info = saleInfo[u.id]
          return (
            <div key={u.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid var(--border)' }}>
              <div>
                <span>Unit {i + 1}</span>
                <span className="muted small" style={{ marginLeft: 8 }}>{short(u.id)}</span>
                {info && info.count > 0 && (
                  <span className="badge pill-red" style={{ marginLeft: 8 }}>Sold {info.count}x</span>
                )}
              </div>
              <div className="row" style={{ gap: 6 }}>
                <Button size="sm" variant="ghost" onClick={() => checkSale(u.id)}>Check</Button>
                <Button size="sm" variant="success" loading={busy === 'v2sell:' + u.id.slice(0, 10)} onClick={() => onSell(pallet.palletId, u)}>
                  Sell
                </Button>
              </div>
            </div>
          )
        })}
      </div>
      <div className="row-between" style={{ marginTop: 12 }}>
        <p className="faint small">Each sale is recorded on-chain. A unit sold more than once is flagged as a potential copied label.</p>
        <Button variant="ghost" onClick={onClose}>Close</Button>
      </div>
    </Modal>
  )
}

function normPallet(p) {
  return {
    palletId: p.palletId, merkleRoot: p.merkleRoot, manufacturer: p.manufacturer,
    productName: p.productName, batchNumber: p.batchNumber,
    numCases: Number(p.numCases), numBoxes: Number(p.numBoxes), numUnits: Number(p.numUnits),
    committedAt: p.committedAt,
  }
}
