import { useEffect, useState } from 'react'
import { ethers } from 'ethers'
import { reader } from '../lib/chain'
import { useSession, useTx, useLoad } from '../lib/app'
import { buildPallet, generateMfSecret, getProof, levelLabel } from '../lib/merkle'
import { savePalletTree, saveMfSecret, loadMfSecret, exportPalletJSON, loadPalletTree, listStoredPalletIds } from '../lib/v2store'
import { short } from '../lib/format'
import { Alert, Button, Card, Empty, Field, Loading, Modal, Stat } from './ui'
import QRCode from 'qrcode'

const DEFAULT_FORM = { name: '', batch: '', numCases: '3', numBoxes: '2', numUnits: '5' }

export function V2PalletForm({ onCommitted }) {
  const s = useSession()
  const { run, busy } = useTx()
  const [form, setForm] = useState(DEFAULT_FORM)
  const [submitted, setSubmitted] = useState(false)
  const [showForm, setShowForm] = useState(false)
  const [building, setBuilding] = useState(false)
  const [lastPallet, setLastPallet] = useState(null)

  const set = k => e => setForm(f => ({ ...f, [k]: e.target.value }))
  const errors = {}
  if (!form.name.trim()) errors.name = 'Product name is required.'
  if (!form.batch.trim()) errors.batch = 'Batch number is required.'
  if (!form.numCases || Number(form.numCases) < 1) errors.numCases = 'At least 1 case.'
  if (!form.numBoxes || Number(form.numBoxes) < 1) errors.numBoxes = 'At least 1 box per case.'
  if (!form.numUnits || Number(form.numUnits) < 1) errors.numUnits = 'At least 1 unit per box.'
  const totalUnits = (Number(form.numCases) || 0) * (Number(form.numBoxes) || 0) * (Number(form.numUnits) || 0)
  const showErr = k => submitted && errors[k]

  async function create(e) {
    e.preventDefault()
    setSubmitted(true)
    if (Object.keys(errors).length) return

    setBuilding(true)
    try {
      let secret = loadMfSecret(s.address)
      if (!secret) { secret = generateMfSecret(); saveMfSecret(s.address, secret) }

      const serial = Date.now()
      const structure = { numCases: Number(form.numCases), numBoxes: Number(form.numBoxes), numUnits: Number(form.numUnits) }
      const pallet = await buildPallet(secret, serial, structure, form.name.trim(), form.batch.trim())

      setBuilding(false)
      await run('v2commit', () => s.write.ptv2.commitPallet(
        pallet.palletId, pallet.merkleRoot,
        pallet.numCases, pallet.numBoxes, pallet.numUnits,
        pallet.productName, pallet.batchNumber
      ), {
        success: `Pallet committed (${totalUnits} units, root on-chain).`,
        onDone: () => {
          savePalletTree(pallet.palletId, pallet)
          setLastPallet(pallet)
          setForm(DEFAULT_FORM)
          setSubmitted(false)
          onCommitted?.()
        },
      })
    } catch (err) {
      setBuilding(false)
      console.error('Pallet build failed:', err)
    }
  }

  return (
    <div className="stack">
      <Card title="Create a pallet (v2 Merkle)" subtitle="Commits one Merkle root on-chain covering the entire packaging hierarchy."
        actions={<Button variant="ghost" size="sm" onClick={() => setShowForm(v => !v)}>{showForm ? 'Hide form' : '+ New pallet'}</Button>}>
        {!showForm ? <p className="faint small">Click "+ New pallet" to open the form.</p> : (
          <form className="form" onSubmit={create} noValidate>
            <div className="form-grid">
              <Field label="Product name *" error={showErr('name')}>
                <input className={`input${showErr('name') ? ' invalid' : ''}`} placeholder="e.g. USDA Choice Beef" value={form.name} onChange={set('name')} maxLength={80} />
              </Field>
              <Field label="Batch number *" error={showErr('batch')}>
                <input className={`input${showErr('batch') ? ' invalid' : ''}`} placeholder="e.g. BP-2026-001" value={form.batch} onChange={set('batch')} maxLength={40} />
              </Field>
              <Field label="Cases per pallet *" error={showErr('numCases')} hint="Hierarchy: Pallet > Cases > Boxes > Units">
                <input className={`input${showErr('numCases') ? ' invalid' : ''}`} type="number" min="1" max="100" value={form.numCases} onChange={set('numCases')} />
              </Field>
              <Field label="Boxes per case *" error={showErr('numBoxes')}>
                <input className={`input${showErr('numBoxes') ? ' invalid' : ''}`} type="number" min="1" max="100" value={form.numBoxes} onChange={set('numBoxes')} />
              </Field>
              <Field label="Units per box *" error={showErr('numUnits')}>
                <input className={`input${showErr('numUnits') ? ' invalid' : ''}`} type="number" min="1" max="100" value={form.numUnits} onChange={set('numUnits')} />
              </Field>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Stat label="Total units" value={totalUnits || 0} />
              </div>
            </div>
            {submitted && Object.keys(errors).length > 0 && <Alert type="error">Fill in all required fields.</Alert>}
            <div className="row-between" style={{ marginTop: 12 }}>
              <p className="faint small">One on-chain transaction commits the entire hierarchy. IDs are generated with HMAC-SHA256.</p>
              <Button type="submit" loading={busy === 'v2commit' || building} disabled={building}>
                {building ? 'Building tree...' : 'Commit pallet'}
              </Button>
            </div>
          </form>
        )}
      </Card>
      {lastPallet && <PalletQRModal pallet={lastPallet} onClose={() => setLastPallet(null)} />}
    </div>
  )
}

export function V2PalletList({ address }) {
  const pallets = useLoad(async () => {
    const ids = await reader().ptv2.getManufacturerPallets(address)
    if (!ids.length) return []
    const rows = await Promise.all(ids.map(id => reader().ptv2.getPallet(id)))
    return rows.filter(r => r.manufacturer !== ethers.ZeroAddress).map(normPallet)
  }, [address])

  const [qrPallet, setQrPallet] = useState(null)

  if (pallets.loading) return <Loading />
  if (pallets.error) return <Alert type="error">{pallets.error}</Alert>
  if (!pallets.data?.length) return <Empty icon="📦" title="No pallets yet">Create your first pallet above.</Empty>

  return (
    <>
      {pallets.data.map(p => (
        <div key={p.palletId} className="card" style={{ padding: 14, marginBottom: 8 }}>
          <div className="row-between">
            <div>
              <b>{p.productName}</b> <span className="muted small">Batch: {p.batchNumber}</span>
              <div className="muted small">
                {p.numCases} cases / {p.numBoxes} boxes / {p.numUnits} units -
                committed {new Date(Number(p.committedAt) * 1000).toLocaleDateString()}
              </div>
              <div className="muted small">ID: {short(p.palletId)}</div>
            </div>
            <div className="row" style={{ gap: 6 }}>
              <Button size="sm" variant="ghost" onClick={() => { const tree = loadPalletTree(p.palletId); if (tree) exportPalletJSON(tree); else alert('Tree data not found in this browser. It was created in another session.') }}>Export</Button>
              <Button size="sm" onClick={() => { const tree = loadPalletTree(p.palletId); if (tree) setQrPallet(tree); else alert('Tree data not found locally.') }}>QR Labels</Button>
            </div>
          </div>
        </div>
      ))}
      <Button variant="ghost" size="sm" onClick={pallets.reload}>Refresh</Button>
      {qrPallet && <PalletQRModal pallet={qrPallet} onClose={() => setQrPallet(null)} />}
    </>
  )
}

function normPallet(p) {
  return {
    palletId: p.palletId,
    merkleRoot: p.merkleRoot,
    manufacturer: p.manufacturer,
    productName: p.productName,
    batchNumber: p.batchNumber,
    numCases: Number(p.numCases),
    numBoxes: Number(p.numBoxes),
    numUnits: Number(p.numUnits),
    committedAt: p.committedAt,
  }
}

function PalletQRModal({ pallet, onClose }) {
  const [qrs, setQrs] = useState([])
  const [level, setLevel] = useState('units')

  useEffect(() => {
    let items
    if (level === 'pallet') items = [{ id: pallet.palletId, label: 'Pallet', level: 0 }]
    else if (level === 'cases') items = pallet.cases.map((c, i) => ({ id: c.id, label: `Case ${i + 1}`, level: 1 }))
    else if (level === 'boxes') items = pallet.boxes.map((b, i) => ({ id: b.id, label: `Box ${i + 1}`, level: 2 }))
    else items = pallet.units.map((u, i) => ({ id: u.id, label: `Unit ${i + 1}`, level: 3 }))

    Promise.all(items.map(async item => {
      const url = `${window.location.origin}${window.location.pathname}#/verify/v2/${pallet.palletId}/${item.id}`
      const dataUrl = await QRCode.toDataURL(url, { width: 180, margin: 1 })
      return { ...item, dataUrl, url }
    })).then(setQrs)
  }, [pallet, level])

  return (
    <Modal title={`QR Labels - ${pallet.productName}`} onClose={onClose} width={800}>
      <div className="row" style={{ gap: 8, marginBottom: 12 }}>
        {['pallet', 'cases', 'boxes', 'units'].map(l => (
          <Button key={l} size="sm" variant={level === l ? 'primary' : 'ghost'} onClick={() => setLevel(l)}>
            {l.charAt(0).toUpperCase() + l.slice(1)}
            {l === 'cases' && ` (${pallet.cases.length})`}
            {l === 'boxes' && ` (${pallet.boxes.length})`}
            {l === 'units' && ` (${pallet.units.length})`}
          </Button>
        ))}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: 12, maxHeight: 500, overflow: 'auto' }}>
        {qrs.map(q => (
          <div key={q.id} style={{ textAlign: 'center', padding: 8, border: '1px solid var(--border)', borderRadius: 8 }}>
            <img src={q.dataUrl} alt={q.label} style={{ width: 160, height: 160 }} />
            <div className="small"><b>{q.label}</b></div>
            <div className="muted small" style={{ wordBreak: 'break-all' }}>{short(q.id)}</div>
          </div>
        ))}
      </div>
      <p className="faint small" style={{ marginTop: 12 }}>Each QR encodes a verify URL with the pallet and item IDs. Scanning opens the public verify page.</p>
    </Modal>
  )
}
