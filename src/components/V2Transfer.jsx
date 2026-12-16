import { useState } from 'react'
import { ethers } from 'ethers'
import { reader } from '../lib/chain'
import { useDirectory, useLoad, useSession, useTx } from '../lib/app'
import { short } from '../lib/format'
import { getMultiProof, getProof, deserializePallet } from '../lib/merkle'
import { loadPalletTree, savePalletTree } from '../lib/v2store'
import { fetchPlainJSON } from '../lib/ipfs'
import { useActiveLicensees } from './Licences'
import { Alert, Button, Card, Empty, Loading, Modal } from './ui'

export async function ensureTree(palletId, ipfsCID) {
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

export function V2TransferPanel({ role } = {}) {
  const s = useSession()
  const d = useDirectory()
  const partners = useActiveLicensees()
  const { run, busy } = useTx()
  const [transferModal, setTransferModal] = useState(null)

  const pallets = useLoad(async () => {
    const allIds = await reader().ptv2.getAllPalletIds()
    if (!allIds.length) return []
    const rows = await Promise.all(allIds.map(id => reader().ptv2.getPallet(id)))
    const normed = rows.filter(r => r.manufacturer !== ethers.ZeroAddress).map(normPallet)
    const result = []
    for (const p of normed) {
      const tree = await ensureTree(p.palletId, p.ipfsCID)
      if (!tree) continue

      const owner = await reader().ptv2.resolveOwner(p.palletId, p.palletId, ethers.ZeroHash)
      const isMyPallet = owner.toLowerCase() === s.address.toLowerCase()

      const pending = await reader().ptv2.getPendingTransfer(p.palletId)
      const isPendingToMe = pending.to.toLowerCase() === s.address.toLowerCase()
      if (isPendingToMe && !isMyPallet) continue

      if (!isMyPallet) {
        const cases = tree.cases || []
        let ownsAnything = false
        for (const c of cases) {
          const co = await reader().ptv2.getItemOwner(c.id)
          if (co.toLowerCase() === s.address.toLowerCase()) { ownsAnything = true; break }
        }
        if (!ownsAnything) continue
      }

      const status = await reader().ptv2.getItemStatus(p.palletId, p.palletId, ethers.ZeroHash)
      p.status = Number(status.status)
      p.holder = status.holder
      p.pendingTo = status.pendingTo
      p.isMyPallet = isMyPallet

      if (isMyPallet) {
        const cases = tree.cases || []
        let shippedCases = 0
        for (const c of cases) {
          const co = await reader().ptv2.getItemOwner(c.id)
          if (co !== ethers.ZeroAddress && co.toLowerCase() !== s.address.toLowerCase()) shippedCases++
          const cp = await reader().ptv2.getPendingTransfer(c.id)
          if (cp.from.toLowerCase() === s.address.toLowerCase()) shippedCases++
        }
        p.shippedCases = shippedCases
      }

      result.push(p)
    }
    return result
  }, [s.address])

  async function transferPallet(pallet, to) {
    const p = await reader().ptv2.getPallet(pallet.palletId)
    const tree = await ensureTree(pallet.palletId, p.ipfsCID)
    if (!tree) { alert('Tree data not found on IPFS or locally.'); return }

    const proof = getProof(tree, pallet.palletId)
    await run('v2xfer:' + pallet.palletId.slice(0, 10), () => s.write.ptv2.initiateTransfer(
      pallet.palletId, pallet.palletId, proof.level, proof.parentId, proof.proof, to
    ), {
      success: `Transfer initiated to ${d.name(to)}. Waiting for them to accept.`,
      onDone: () => { setTransferModal(null); pallets.reload() },
    })
  }

  async function batchTransferItems(pallet, itemIds, to) {
    const p = await reader().ptv2.getPallet(pallet.palletId)
    const tree = await ensureTree(pallet.palletId, p.ipfsCID)
    if (!tree) { alert('Tree data not found on IPFS or locally.'); return }

    const mp = getMultiProof(tree, itemIds)
    await run('v2batch:' + pallet.palletId.slice(0, 10), () => s.write.ptv2.batchInitiateTransfer(
      pallet.palletId, mp.items, mp.proof, mp.proofFlags, to
    ), {
      success: `${itemIds.length} item(s) transfer initiated to ${d.name(to)}.`,
      onDone: () => { setTransferModal(null); pallets.reload() },
    })
  }

  return (
    <div className="stack">
      <Card title="Ship products" subtitle="Initiate transfer of pallets or items to a licensed partner."
        actions={<Button variant="ghost" size="sm" onClick={pallets.reload}>Refresh</Button>}>
        {pallets.loading ? <Loading /> : pallets.error ? <Alert type="error">{pallets.error}</Alert>
          : !pallets.data?.length ? <Empty icon="📦" title="No products to ship">Products you own will appear here after you create or accept them.</Empty>
          : pallets.data.map(p => (
            <div key={p.palletId} className="card" style={{ padding: 14, marginBottom: 8 }}>
              <div className="row-between">
                <div>
                  <b>{p.productName}</b> <span className="muted small">Batch: {p.batchNumber}</span>
                  <div className="muted small">{p.numCases} cases / {p.numBoxes} boxes / {p.numUnits} units - by {d.name(p.manufacturer)}</div>
                  <div className="muted small">ID: {short(p.palletId)}</div>
                  <StatusBadge status={p.status} holder={p.holder} pendingTo={p.pendingTo} me={s.address} d={d} shippedCases={p.shippedCases} numCases={p.numCases} />
                </div>
                <div className="row" style={{ gap: 6 }}>
                  {p.status !== 1 && <Button size="sm" onClick={() => setTransferModal(p)}>Transfer</Button>}
                </div>
              </div>
            </div>
          ))}
      </Card>
      {transferModal && (
        <TransferModal
          pallet={transferModal}
          partners={partners.data || []}
          onTransferPallet={transferPallet}
          onBatchTransfer={batchTransferItems}
          busy={busy}
          palletOnly={role === 'MF'}
          me={s.address}
          onClose={() => setTransferModal(null)}
        />
      )}
    </div>
  )
}

function StatusBadge({ status, holder, pendingTo, me, d, shippedCases, numCases }) {
  const isMe = holder?.toLowerCase() === me?.toLowerCase()
  const pendingIsMe = pendingTo?.toLowerCase() === me?.toLowerCase()

  let label, color
  if (status === 1 && pendingTo !== ethers.ZeroAddress) {
    label = pendingIsMe ? 'Incoming - accept to receive' : `Shipped to ${d.name(pendingTo)}`
    color = '#f59e0b'
  } else if (status === 2 || status === 0) {
    if (isMe) {
      if (shippedCases > 0 && numCases > 0) {
        label = `With you (${shippedCases}/${numCases} cases shipped)`
        color = '#10b981'
      } else {
        label = 'With you'
        color = '#10b981'
      }
    } else {
      label = `At ${d.name(holder)}`
      color = '#6b7280'
    }
  } else if (status === 3) {
    label = 'Sold'
    color = '#3b82f6'
  } else {
    label = 'Unknown'
    color = '#6b7280'
  }

  return (
    <span style={{
      display: 'inline-block', marginTop: 4, padding: '2px 8px', borderRadius: 12,
      fontSize: 11, fontWeight: 600, color: '#fff', background: color,
    }}>
      {label}
    </span>
  )
}

function TransferModal({ pallet, partners, onTransferPallet, onBatchTransfer, busy, palletOnly, me, onClose }) {
  const d = useDirectory()
  const [mode, setMode] = useState('pallet')
  const [to, setTo] = useState(partners[0]?.holder || '')
  const [selectedItems, setSelectedItems] = useState([])

  const tree = loadPalletTree(pallet.palletId)
  const cases = tree?.cases || []
  const boxes = tree?.boxes || []

  const toggleItem = id => setSelectedItems(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id])

  const submit = () => {
    if (!to) return
    if (mode === 'pallet') onTransferPallet(pallet, to)
    else onBatchTransfer(pallet, selectedItems, to)
  }

  return (
    <Modal title={`Transfer - ${pallet.productName}`} onClose={onClose} width={600}>
      <div className="stack" style={{ gap: 12 }}>
        <div>
          <label className="field-label">Recipient</label>
          <select className="select" value={to} onChange={e => setTo(e.target.value)}>
            <option value="">Select...</option>
            {partners.map(p => <option key={p.holder} value={p.holder}>{d.name(p.holder)} ({short(p.holder)})</option>)}
          </select>
        </div>

        {!palletOnly && (
          <div className="row" style={{ gap: 8 }}>
            <Button size="sm" variant={mode === 'pallet' ? 'primary' : 'ghost'} onClick={() => { setMode('pallet'); setSelectedItems([]) }}>Whole pallet</Button>
            <Button size="sm" variant={mode === 'items' ? 'primary' : 'ghost'} onClick={() => { setMode('items'); setSelectedItems([]) }}>Select items</Button>
          </div>
        )}

        {mode === 'pallet' ? (
          <p className="muted small">Initiates a transfer of the entire pallet. The recipient must accept it before ownership moves.</p>
        ) : (
          <div>
            <p className="muted small" style={{ marginBottom: 8 }}>Select cases or boxes to batch-transfer. The recipient must accept each one:</p>
            <div style={{ maxHeight: 300, overflow: 'auto' }}>
              {cases.length > 0 && <div className="field-label" style={{ marginBottom: 4, marginTop: 4 }}>Cases</div>}
              {cases.map((c, i) => (
                <label key={c.id} className="check" style={{ display: 'flex', gap: 8, padding: '4px 0' }}>
                  <input type="checkbox" checked={selectedItems.includes(c.id)} onChange={() => toggleItem(c.id)} />
                  <span>Case {i + 1} <span className="muted small">({short(c.id)})</span></span>
                </label>
              ))}
              {boxes.length > 0 && <div className="field-label" style={{ marginBottom: 4, marginTop: 8 }}>Boxes</div>}
              {boxes.map((b, i) => (
                <label key={b.id} className="check" style={{ display: 'flex', gap: 8, padding: '4px 0' }}>
                  <input type="checkbox" checked={selectedItems.includes(b.id)} onChange={() => toggleItem(b.id)} />
                  <span>Box {i + 1} <span className="muted small">({short(b.id)})</span></span>
                </label>
              ))}
            </div>
          </div>
        )}

        <div className="row-between">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button
            disabled={!to || (mode === 'items' && !selectedItems.length)}
            loading={!!busy}
            onClick={submit}
          >
            {mode === 'pallet' ? 'Transfer pallet' : `Transfer ${selectedItems.length} item(s)`}
          </Button>
        </div>
      </div>
    </Modal>
  )
}

export function V2IncomingPanel() {
  const s = useSession()
  const d = useDirectory()
  const { run, busy } = useTx()

  const incoming = useLoad(async () => {
    const ids = await reader().ptv2.getPendingTransferIds()
    if (!ids.length) return []
    const result = []
    for (const id of ids) {
      const pt = await reader().ptv2.getPendingTransfer(id)
      if (pt.to.toLowerCase() !== s.address.toLowerCase()) continue
      let pallet
      try { pallet = normPallet(await reader().ptv2.getPallet(pt.palletId)) } catch { continue }
      result.push({ itemId: id, from: pt.from, palletId: pt.palletId, level: Number(pt.level), productName: pallet.productName, batchNumber: pallet.batchNumber })
    }
    return result
  }, [s.address])

  async function acceptIncoming(itemId) {
    await run('v2accept:' + itemId.slice(0, 10), () => s.write.ptv2.acceptTransfer(itemId), {
      success: 'Transfer accepted.',
      onDone: () => incoming.reload(),
    })
  }

  return (
    <div className="stack">
      <Card title="Incoming transfers" subtitle="Shipments waiting for you to accept."
        actions={<Button variant="ghost" size="sm" onClick={() => incoming.reload()}>Refresh</Button>}>
        {incoming.loading ? <Loading /> : incoming.error ? <Alert type="error">{incoming.error}</Alert>
          : !incoming.data?.length ? <Empty icon="📥" title="No pending shipments">When someone sends you a shipment, it will appear here for you to accept.</Empty>
          : incoming.data.map(t => (
            <div key={t.itemId} className="card" style={{ padding: 14, marginBottom: 8 }}>
              <div className="row-between">
                <div>
                  <b>{t.productName}</b> <span className="muted small">Batch: {t.batchNumber}</span>
                  <div className="muted small">From: {d.name(t.from)} - Level: {['Pallet', 'Case', 'Box', 'Unit'][t.level] || 'Item'}</div>
                  <div className="muted small">ID: {short(t.itemId)}</div>
                </div>
                <div className="row" style={{ gap: 6 }}>
                  <Button size="sm" variant="primary" loading={!!busy} onClick={() => acceptIncoming(t.itemId)}>Accept</Button>
                </div>
              </div>
            </div>
          ))}
      </Card>
    </div>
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
