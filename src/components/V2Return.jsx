import { useState } from 'react'
import { ethers } from 'ethers'
import { reader } from '../lib/chain'
import { useDirectory, useLoad, useSession, useTx } from '../lib/app'
import { short } from '../lib/format'
import { getProof, levelLabel } from '../lib/merkle'
import { loadPalletTree, importPalletJSON } from '../lib/v2store'
import { Alert, Button, Card, Empty, Field, Loading, Modal } from './ui'

export function V2ReturnPanel() {
  const s = useSession()
  const d = useDirectory()
  const { run, busy } = useTx()
  const [importErr, setImportErr] = useState('')
  const [returnModal, setReturnModal] = useState(null)

  const ownedItems = useLoad(async () => {
    const allIds = await reader().ptv2.getAllPalletIds()
    if (!allIds.length) return []
    const rows = await Promise.all(allIds.map(id => reader().ptv2.getPallet(id)))
    const items = []
    for (const p of rows) {
      if (p.manufacturer === ethers.ZeroAddress) continue
      const tree = loadPalletTree(p.palletId)
      if (!tree) continue

      const palletOwner = await reader().ptv2.getItemOwner(p.palletId)
      if (palletOwner === s.address) {
        items.push({ palletId: p.palletId, itemId: p.palletId, level: 0, productName: p.productName, manufacturer: p.manufacturer, label: 'Pallet' })
      }

      for (const c of tree.cases || []) {
        const owner = await reader().ptv2.getItemOwner(c.id)
        if (owner === s.address) {
          items.push({ palletId: p.palletId, itemId: c.id, level: 1, productName: p.productName, manufacturer: p.manufacturer, label: `Case` })
        }
      }
    }
    return items
  }, [s.address])

  async function handleImport(e) {
    const file = e.target.files?.[0]
    if (!file) return
    setImportErr('')
    try { await importPalletJSON(file); ownedItems.reload() }
    catch (err) { setImportErr(err.message) }
    e.target.value = ''
  }

  return (
    <div className="stack">
      <Card title="Return products" subtitle="Send items back up the supply chain with a reason."
        actions={<>
          <label className="btn btn-ghost btn-sm" style={{ cursor: 'pointer' }}>
            Import pallet <input type="file" accept=".json" onChange={handleImport} hidden />
          </label>
          <Button variant="ghost" size="sm" onClick={ownedItems.reload}>Refresh</Button>
        </>}>
        {importErr && <Alert type="error">{importErr}</Alert>}
        {ownedItems.loading ? <Loading /> : ownedItems.error ? <Alert type="error">{ownedItems.error}</Alert>
          : !ownedItems.data?.length ? <Empty icon="📦" title="No items to return">Items transferred to you will appear here.</Empty>
          : ownedItems.data.map(item => (
            <div key={item.itemId} className="card" style={{ padding: 14, marginBottom: 8 }}>
              <div className="row-between">
                <div>
                  <b>{item.productName}</b> <span className="muted small">{item.label}</span>
                  <div className="muted small">From: {d.name(item.manufacturer)} - ID: {short(item.itemId)}</div>
                </div>
                <Button size="sm" variant="ghost" onClick={() => setReturnModal(item)}>Return</Button>
              </div>
            </div>
          ))}
      </Card>
      {returnModal && (
        <ReturnModal
          item={returnModal}
          busy={busy}
          onReturn={async (item, to, reason) => {
            const tree = loadPalletTree(item.palletId)
            if (!tree) { alert('Tree data not found. Import the pallet file first.'); return }
            const proof = getProof(tree, item.itemId)
            await run('v2return:' + item.itemId.slice(0, 10), () => s.write.ptv2.returnItem(
              item.palletId, item.itemId, proof.level, proof.parentId, proof.proof, to, reason
            ), {
              success: `Item returned to ${d.name(to)}.`,
              onDone: () => { setReturnModal(null); ownedItems.reload() },
            })
          }}
          onClose={() => setReturnModal(null)}
        />
      )}
    </div>
  )
}

function ReturnModal({ item, busy, onReturn, onClose }) {
  const d = useDirectory()
  const [reason, setReason] = useState('')
  const [to, setTo] = useState(item.manufacturer)

  return (
    <Modal title={`Return - ${item.productName} (${item.label})`} onClose={onClose} width={500}>
      <div className="stack" style={{ gap: 12 }}>
        <div>
          <div className="kv-item"><div className="kv-k">Item</div><div className="kv-v">{short(item.itemId)}</div></div>
          <div className="kv-item"><div className="kv-k">Returning to</div><div className="kv-v">{d.name(to)}</div></div>
        </div>
        <Field label="Reason for return *" error={!reason.trim() ? '' : ''}>
          <textarea className="input" rows={3} placeholder="e.g. Damaged in transit, quality issue, recall..." value={reason} onChange={e => setReason(e.target.value)} maxLength={200} />
        </Field>
        <div className="row-between">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={!reason.trim()} loading={!!busy} onClick={() => onReturn(item, to, reason.trim())}>
            Confirm return
          </Button>
        </div>
      </div>
    </Modal>
  )
}
