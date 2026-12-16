import { useState } from 'react'
import { ethers } from 'ethers'
import { reader } from '../lib/chain'
import { useDirectory, useLoad, useSession, useTx } from '../lib/app'
import { short } from '../lib/format'
import { getMultiProof, getProof, levelLabel } from '../lib/merkle'
import { loadPalletTree, importPalletJSON } from '../lib/v2store'
import { useActiveLicensees } from './Licences'
import { Alert, Button, Card, Empty, Loading, Modal } from './ui'

export function V2TransferPanel({ role } = {}) {
  const s = useSession()
  const d = useDirectory()
  const partners = useActiveLicensees()
  const { run, busy } = useTx()
  const [importErr, setImportErr] = useState('')
  const [transferModal, setTransferModal] = useState(null)

  const pallets = useLoad(async () => {
    const allIds = await reader().ptv2.getAllPalletIds()
    if (!allIds.length) return []
    const rows = await Promise.all(allIds.map(id => reader().ptv2.getPallet(id)))
    return rows
      .filter(r => r.manufacturer !== ethers.ZeroAddress)
      .map(normPallet)
      .filter(p => {
        const tree = loadPalletTree(p.palletId)
        if (!tree) return false
        const myItems = [...(tree.cases || []), ...(tree.boxes || []), ...(tree.units || [])]
        return myItems.length > 0
      })
  }, [s.address])

  async function handleImport(e) {
    const file = e.target.files?.[0]
    if (!file) return
    setImportErr('')
    try {
      await importPalletJSON(file)
      pallets.reload()
    } catch (err) { setImportErr(err.message) }
    e.target.value = ''
  }

  async function transferPallet(pallet, to) {
    const tree = loadPalletTree(pallet.palletId)
    if (!tree) { alert('Tree data not found. Import the pallet file first.'); return }

    const proof = getProof(tree, pallet.palletId)
    await run('v2xfer:' + pallet.palletId.slice(0, 10), () => s.write.ptv2.transferItem(
      pallet.palletId, pallet.palletId, proof.level, proof.parentId, proof.proof, to
    ), {
      success: `Pallet transferred to ${d.name(to)}.`,
      onDone: () => { setTransferModal(null); pallets.reload() },
    })
  }

  async function batchTransferCases(pallet, caseIds, to) {
    const tree = loadPalletTree(pallet.palletId)
    if (!tree) { alert('Tree data not found.'); return }

    const mp = getMultiProof(tree, caseIds)
    await run('v2batch:' + pallet.palletId.slice(0, 10), () => s.write.ptv2.batchTransfer(
      pallet.palletId, mp.items, mp.proof, mp.proofFlags, to
    ), {
      success: `${caseIds.length} case(s) batch-transferred to ${d.name(to)}.`,
      onDone: () => { setTransferModal(null); pallets.reload() },
    })
  }

  return (
    <div className="stack">
      <Card title="Ship products" subtitle="Transfer whole pallets or select individual cases to a licensed partner."
        actions={<>
          <label className="btn btn-ghost btn-sm" style={{ cursor: 'pointer' }}>
            Import pallet <input type="file" accept=".json" onChange={handleImport} hidden />
          </label>
          <Button variant="ghost" size="sm" onClick={pallets.reload}>Refresh</Button>
        </>}>
        {importErr && <Alert type="error">{importErr}</Alert>}
        {pallets.loading ? <Loading /> : pallets.error ? <Alert type="error">{pallets.error}</Alert>
          : !pallets.data?.length ? <Empty icon="📦" title="No pallets with tree data">Import a pallet JSON from the manufacturer, or pallets you created will appear here.</Empty>
          : pallets.data.map(p => (
            <div key={p.palletId} className="card" style={{ padding: 14, marginBottom: 8 }}>
              <div className="row-between">
                <div>
                  <b>{p.productName}</b> <span className="muted small">Batch: {p.batchNumber}</span>
                  <div className="muted small">{p.numCases} cases / {p.numBoxes} boxes / {p.numUnits} units - by {d.name(p.manufacturer)}</div>
                  <div className="muted small">ID: {short(p.palletId)}</div>
                </div>
                <div className="row" style={{ gap: 6 }}>
                  <Button size="sm" onClick={() => setTransferModal(p)}>Transfer</Button>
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
          onBatchTransfer={batchTransferCases}
          busy={busy}
          palletOnly={role === 'MF'}
          onClose={() => setTransferModal(null)}
        />
      )}
    </div>
  )
}

function TransferModal({ pallet, partners, onTransferPallet, onBatchTransfer, busy, palletOnly, onClose }) {
  const d = useDirectory()
  const [mode, setMode] = useState('pallet')
  const [to, setTo] = useState(partners[0]?.address || '')
  const [selectedCases, setSelectedCases] = useState([])

  const tree = loadPalletTree(pallet.palletId)
  const cases = tree?.cases || []

  const toggleCase = id => setSelectedCases(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id])

  const submit = () => {
    if (!to) return
    if (mode === 'pallet') onTransferPallet(pallet, to)
    else onBatchTransfer(pallet, selectedCases, to)
  }

  return (
    <Modal title={`Transfer - ${pallet.productName}`} onClose={onClose} width={600}>
      <div className="stack" style={{ gap: 12 }}>
        <div>
          <label className="field-label">Recipient</label>
          <select className="select" value={to} onChange={e => setTo(e.target.value)}>
            <option value="">Select...</option>
            {partners.map(p => <option key={p.address} value={p.address}>{d.name(p.address)} ({short(p.address)})</option>)}
          </select>
        </div>

        {!palletOnly && (
          <div className="row" style={{ gap: 8 }}>
            <Button size="sm" variant={mode === 'pallet' ? 'primary' : 'ghost'} onClick={() => setMode('pallet')}>Whole pallet</Button>
            <Button size="sm" variant={mode === 'cases' ? 'primary' : 'ghost'} onClick={() => setMode('cases')}>Select cases</Button>
          </div>
        )}

        {mode === 'pallet' ? (
          <p className="muted small">Transfers ownership of the entire pallet (and all items inside it) in one transaction.</p>
        ) : (
          <div>
            <p className="muted small" style={{ marginBottom: 8 }}>Select cases to batch-transfer with a single multi-proof transaction:</p>
            <div style={{ maxHeight: 200, overflow: 'auto' }}>
              {cases.map((c, i) => (
                <label key={c.id} className="check" style={{ display: 'flex', gap: 8, padding: '4px 0' }}>
                  <input type="checkbox" checked={selectedCases.includes(c.id)} onChange={() => toggleCase(c.id)} />
                  <span>Case {i + 1} <span className="muted small">({short(c.id)})</span></span>
                </label>
              ))}
            </div>
          </div>
        )}

        <div className="row-between">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button
            disabled={!to || (mode === 'cases' && !selectedCases.length)}
            loading={!!busy}
            onClick={submit}
          >
            {mode === 'pallet' ? 'Transfer pallet' : `Transfer ${selectedCases.length} case(s)`}
          </Button>
        </div>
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
