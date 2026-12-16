import { useEffect, useState } from 'react'
import { ethers } from 'ethers'
import { reader } from '../lib/chain'
import { useDirectory, useLoad, useSession, useTx } from '../lib/app'
import { short, fmtDate } from '../lib/format'
import { getProof, deserializePallet } from '../lib/merkle'
import { loadPalletTree, savePalletTree } from '../lib/v2store'
import { fetchPlainJSON } from '../lib/ipfs'
import { Alert, Button, Card, Empty, Loading, Modal } from './ui'

async function ensureTree(palletId, ipfsCID) {
  let tree = loadPalletTree(palletId)
  if (tree) return tree
  if (!ipfsCID) return null
  try {
    const data = await fetchPlainJSON(ipfsCID)
    if (data) {
      tree = deserializePallet(data)
      savePalletTree(palletId, data)
      return tree
    }
  } catch {}
  return null
}

export function V2SellPanel() {
  const s = useSession()
  const d = useDirectory()
  const { run, busy } = useTx()
  const [sellModal, setSellModal] = useState(null)

  const pallets = useLoad(async () => {
    const allIds = await reader().ptv2.getAllPalletIds()
    if (!allIds.length) return []
    const rows = await Promise.all(allIds.map(id => reader().ptv2.getPallet(id)))
    const normed = rows.filter(r => r.manufacturer !== ethers.ZeroAddress).map(normPallet)
    const result = []
    for (const p of normed) {
      const tree = await ensureTree(p.palletId, p.ipfsCID)
      if (!tree) continue
      const units = tree.units || []
      let unsold = 0
      for (const u of units) {
        const info = await reader().ptv2.getSaleInfo(u.id)
        if (Number(info.count) === 0) unsold++
      }
      if (unsold > 0) {
        p.unsoldCount = unsold
        p.totalUnits = units.length
        result.push(p)
      }
    }
    return result
  }, [s.address])

  async function markSold(palletId, unit) {
    const tree = loadPalletTree(palletId)
    if (!tree) { alert('Tree data not found.'); return }

    const proof = getProof(tree, unit.id)
    await run('v2sell:' + unit.id.slice(0, 10), () => s.write.ptv2.markSold(
      palletId, unit.id, proof.level, proof.parentId, proof.proof
    ), {
      success: 'Unit marked as sold.',
    })
  }

  return (
    <div className="stack">
      <Card title="Sell products" subtitle="Mark individual units as sold to customers. Duplicate sales are flagged on-chain."
        actions={<Button variant="ghost" size="sm" onClick={pallets.reload}>Refresh</Button>}>
        {pallets.loading ? <Loading /> : pallets.error ? <Alert type="error">{pallets.error}</Alert>
          : !pallets.data?.length ? <Empty icon="🏪" title="No unsold units">All units have been sold, or no pallet data is available.</Empty>
          : pallets.data.map(p => (
            <div key={p.palletId} className="card" style={{ padding: 14, marginBottom: 8 }}>
              <div className="row-between">
                <div>
                  <b>{p.productName}</b> <span className="muted small">Batch: {p.batchNumber}</span>
                  <div className="muted small">{p.unsoldCount} unsold / {p.totalUnits} total units - by {d.name(p.manufacturer)}</div>
                </div>
                <Button size="sm" variant="success" onClick={() => setSellModal(p)}>Sell units</Button>
              </div>
            </div>
          ))}
      </Card>
      {sellModal && <SellModal pallet={sellModal} onSell={markSold} busy={busy} onClose={() => setSellModal(null)} onDone={pallets.reload} />}
    </div>
  )
}

export function V2SoldPanel() {
  const s = useSession()
  const d = useDirectory()

  const sold = useLoad(async () => {
    const allIds = await reader().ptv2.getAllPalletIds()
    if (!allIds.length) return []
    const rows = await Promise.all(allIds.map(id => reader().ptv2.getPallet(id)))
    const normed = rows.filter(r => r.manufacturer !== ethers.ZeroAddress).map(normPallet)
    const result = []
    for (const p of normed) {
      const tree = await ensureTree(p.palletId, p.ipfsCID)
      if (!tree) continue
      const units = tree.units || []
      const soldUnits = []
      for (const u of units) {
        const info = await reader().ptv2.getSaleInfo(u.id)
        if (Number(info.count) > 0) {
          soldUnits.push({
            id: u.id,
            count: Number(info.count),
            firstSeller: info.firstSeller,
            firstSaleTime: Number(info.firstSaleTime),
          })
        }
      }
      if (soldUnits.length > 0) {
        result.push({ ...p, soldUnits })
      }
    }
    return result
  }, [s.address])

  return (
    <div className="stack">
      <Card title="Sold items" subtitle="Units that have been marked as sold on-chain."
        actions={<Button variant="ghost" size="sm" onClick={sold.reload}>Refresh</Button>}>
        {sold.loading ? <Loading /> : sold.error ? <Alert type="error">{sold.error}</Alert>
          : !sold.data?.length ? <Empty icon="✅" title="No sold items yet">Sold units will appear here after you mark them.</Empty>
          : sold.data.map(p => (
            <div key={p.palletId} className="card" style={{ padding: 14, marginBottom: 8 }}>
              <b>{p.productName}</b> <span className="muted small">Batch: {p.batchNumber}</span>
              <div className="muted small" style={{ marginBottom: 8 }}>{p.soldUnits.length} unit(s) sold - by {d.name(p.manufacturer)}</div>
              {p.soldUnits.map((u, i) => (
                <div key={u.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '4px 0', borderBottom: '1px solid var(--border)' }}>
                  <div>
                    <span className="small">Unit {i + 1}</span>
                    <span className="muted small" style={{ marginLeft: 8 }}>{short(u.id)}</span>
                  </div>
                  <div>
                    <span style={{ display: 'inline-block', padding: '1px 6px', borderRadius: 10, fontSize: 11, fontWeight: 600, color: '#fff', background: u.count > 1 ? '#ef4444' : '#10b981' }}>
                      {u.count > 1 ? `Sold ${u.count}x - DUPLICATE` : 'Sold'}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          ))}
      </Card>
    </div>
  )
}

function SellModal({ pallet, onSell, busy, onClose, onDone }) {
  const [saleInfo, setSaleInfo] = useState({})
  const [justSold, setJustSold] = useState({})
  const tree = loadPalletTree(pallet.palletId)
  const units = tree?.units || []

  useEffect(() => {
    units.forEach(u => checkSale(u.id))
  }, [])

  async function checkSale(unitId) {
    try {
      const info = await reader().ptv2.getSaleInfo(unitId)
      setSaleInfo(prev => ({ ...prev, [unitId]: { count: Number(info.count), seller: info.firstSeller, time: Number(info.firstSaleTime) } }))
    } catch {}
  }

  const unsoldUnits = units.filter(u => {
    const info = saleInfo[u.id]
    if (justSold[u.id]) return false
    if (info && info.count > 0) return false
    return true
  })

  async function handleSell(unit) {
    await onSell(pallet.palletId, unit)
    setJustSold(prev => ({ ...prev, [unit.id]: true }))
    checkSale(unit.id)
  }

  const handleClose = () => {
    if (Object.keys(justSold).length > 0) onDone?.()
    onClose()
  }

  return (
    <Modal title={`Sell units - ${pallet.productName}`} onClose={handleClose} width={600}>
      <p className="muted small" style={{ marginBottom: 12 }}>Select a unit to sell. It will be removed from the list once sold.</p>
      <div style={{ maxHeight: 400, overflow: 'auto' }}>
        {unsoldUnits.length === 0 ? (
          <Empty icon="✅" title="All units sold">Every unit in this pallet has been marked as sold.</Empty>
        ) : unsoldUnits.map((u, i) => (
          <div key={u.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid var(--border)' }}>
            <div>
              <span>Unit {units.indexOf(u) + 1}</span>
              <span className="muted small" style={{ marginLeft: 8 }}>{short(u.id)}</span>
            </div>
            <div className="row" style={{ gap: 6 }}>
              <Button size="sm" variant="success" loading={busy === 'v2sell:' + u.id.slice(0, 10)} onClick={() => handleSell(u)}>
                Sell
              </Button>
            </div>
          </div>
        ))}
      </div>
      <div className="row-between" style={{ marginTop: 12 }}>
        <p className="faint small">Each sale is recorded on-chain. A unit sold more than once is flagged as a potential copied label.</p>
        <Button variant="ghost" onClick={handleClose}>Close</Button>
      </div>
    </Modal>
  )
}

function normPallet(p) {
  return {
    palletId: p.palletId, merkleRoot: p.merkleRoot, manufacturer: p.manufacturer,
    productName: p.productName, batchNumber: p.batchNumber, ipfsCID: p.ipfsCID,
    numCases: Number(p.numCases), numBoxes: Number(p.numBoxes), numUnits: Number(p.numUnits),
    committedAt: p.committedAt,
  }
}
