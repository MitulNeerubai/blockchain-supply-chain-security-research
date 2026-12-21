import { useEffect, useState } from 'react'
import { ethers } from 'ethers'
import { reader, storeOwnWrappedKey, grantIPFSAccess } from '../lib/chain'
import { useSession, useTx, useLoad } from '../lib/app'
import { buildPallet, generateMfSecret, getMultiProof, getProof, levelLabel, serializePallet } from '../lib/merkle'
import { savePalletTree, saveMfSecret, loadMfSecret, loadPalletTree, listStoredPalletIds } from '../lib/v2store'
import { uploadHybridJSON, uploadPlainJSON } from '../lib/ipfs'
import { short, errMsg, fmtDate } from '../lib/format'
import { useDirectory } from '../lib/app'
import { useActiveLicensees } from './Licences'
import { ensureTree, parseIpfsPointer } from './V2Transfer'
import { VerifyChainButton, ProductDetailsButton } from './V2History'
import { RecallButton, V2RecallPanel } from './V2Return'
import { Alert, Button, Card, CopyButton, Empty, Field, Loading, Modal, SearchBar, Stat, useToast } from './ui'
import QRCode from 'qrcode'

const DEFAULT_FORM = {
  name: '', batch: '', numCases: '', numBoxes: '', numUnits: '',
  ingredients: '', storageTemp: '', expiryDate: '', certifications: '', customCert: '',
  servingSize: '', calories: '', protein: '', fat: '', carbs: '', sodium: '',
  fiber: '', sugar: '', cholesterol: '',
}
const CERT_OPTIONS = ['USDA Inspected', 'Certified Organic', 'Certified Angus', 'Halal', 'Kosher', 'Non-GMO', 'Grass Fed', 'Free Range']

export function V2PalletForm({ onCommitted }) {
  const s = useSession()
  const { run, busy } = useTx()
  const toast = useToast()
  const [form, setForm] = useState(DEFAULT_FORM)
  const [submitted, setSubmitted] = useState(false)
  const [showForm, setShowForm] = useState(false)
  const [showDetails, setShowDetails] = useState(false)
  const [building, setBuilding] = useState(false)
  const [lastPallet, setLastPallet] = useState(null)

  const set = k => e => setForm(f => ({ ...f, [k]: e.target.value }))
  const errors = {}
  if (!form.name.trim()) errors.name = 'Product name is required.'
  if (!form.batch.trim()) errors.batch = 'Batch number is required.'
  if (!form.numCases || Number(form.numCases) < 1) errors.numCases = 'At least 1 case.'
  if (!form.numBoxes || Number(form.numBoxes) < 1) errors.numBoxes = 'At least 1 box per case.'
  if (!form.numUnits || Number(form.numUnits) < 1) errors.numUnits = 'At least 1 unit per box.'
  if (!form.ingredients.trim()) errors.ingredients = 'Ingredients are required.'
  if (!form.storageTemp.trim()) errors.storageTemp = 'Storage temperature is required.'
  if (!form.expiryDate) errors.expiryDate = 'Expiry date is required.'
  else if (new Date(form.expiryDate) <= new Date(new Date().toDateString())) errors.expiryDate = 'Expiry date must be after today.'
  if (!form.certifications.trim()) errors.certifications = 'Select at least one certification.'
  if (!form.servingSize.trim()) errors.servingSize = 'Serving size is required.'
  if (form.calories === '') errors.calories = 'Required.'
  if (form.protein === '') errors.protein = 'Required.'
  if (form.fat === '') errors.fat = 'Required.'
  if (form.carbs === '') errors.carbs = 'Required.'
  if (form.sodium === '') errors.sodium = 'Required.'
  if (form.fiber === '') errors.fiber = 'Required.'
  if (form.sugar === '') errors.sugar = 'Required.'
  if (form.cholesterol === '') errors.cholesterol = 'Required.'
  const totalUnits = (Number(form.numCases) || 0) * (Number(form.numBoxes) || 0) * (Number(form.numUnits) || 0)
  const showErr = k => submitted && errors[k]

  const detailErrors = ['ingredients', 'storageTemp', 'expiryDate', 'certifications', 'servingSize', 'calories', 'protein', 'fat', 'carbs', 'sodium', 'fiber', 'sugar', 'cholesterol']
  const hasDetailError = submitted && detailErrors.some(k => errors[k])

  async function create(e) {
    e.preventDefault()
    setSubmitted(true)
    if (hasDetailError) setShowDetails(true)
    if (Object.keys(errors).length) return

    setBuilding(true)
    try {
      let secret = loadMfSecret(s.address)
      if (!secret) { secret = generateMfSecret(); saveMfSecret(s.address, secret) }

      const serial = Date.now()
      const structure = { numCases: Number(form.numCases), numBoxes: Number(form.numBoxes), numUnits: Number(form.numUnits) }
      const pallet = await buildPallet(secret, serial, structure, form.name.trim(), form.batch.trim())

      pallet.productDetails = {
        ingredients: form.ingredients.trim(),
        storageTemp: form.storageTemp.trim(),
        expiryDate: form.expiryDate,
        certifications: form.certifications.trim(),
        nutrition: {
          servingSize: form.servingSize.trim(),
          calories: Number(form.calories),
          protein: Number(form.protein),
          fat: Number(form.fat),
          carbs: Number(form.carbs),
          sodium: Number(form.sodium),
          fiber: Number(form.fiber),
          sugar: Number(form.sugar),
          cholesterol: Number(form.cholesterol),
        },
      }

      const ipfsRecord = serializePallet(pallet)
      delete ipfsRecord.productDetails

      ipfsRecord.publicDetails = {
        expiryDate: pallet.productDetails.expiryDate,
        certifications: pallet.productDetails.certifications,
      }

      let ipfsCID = ''
      let pendingDEK = null
      let pendingCID = null
      const ipfsToast = toast.show({ type: 'pending', text: 'Uploading to IPFS...', sticky: true })
      try {
        const privateDetails = {
          ingredients: pallet.productDetails.ingredients,
          storageTemp: pallet.productDetails.storageTemp,
          nutrition: pallet.productDetails.nutrition,
        }
        const privRef = await uploadHybridJSON(s.signer, privateDetails)
        ipfsRecord.encryptedDetails = { v: 2, cid: privRef.cid, iv: privRef.iv, sha: privRef.sha }
        pendingDEK = privRef.dek
        pendingCID = privRef.cid

        ipfsCID = await uploadPlainJSON(s.signer, ipfsRecord)
        toast.update(ipfsToast, { type: 'success', text: 'Tree on IPFS (public) + details encrypted.', sticky: false })
      } catch (err) {
        toast.update(ipfsToast, { type: 'error', text: 'IPFS upload failed - committing without IPFS data.', sticky: false })
      }

      setBuilding(false)
      await run('v2commit', () => s.write.ptv2.commitPallet(
        pallet.palletId, pallet.merkleRoot,
        pallet.numCases, pallet.numBoxes, pallet.numUnits,
        pallet.productName, pallet.batchNumber, ipfsCID
      ), {
        success: `Pallet committed (${totalUnits} units, root on-chain${ipfsCID ? ', tree on IPFS' : ''}).`,
        onDone: async () => {
          const parentItemIds = []
          const parentParentIds = []
          for (const box of pallet.boxes) { parentItemIds.push(box.id); parentParentIds.push(box.parentId) }
          for (const cas of pallet.cases) { parentItemIds.push(cas.id); parentParentIds.push(cas.parentId) }
          if (parentItemIds.length > 0) {
            try {
              const ptx = await s.write.ptv2.registerItemParents(pallet.palletId, parentItemIds, parentParentIds)
              await ptx.wait()
            } catch (e) {
              console.warn('registerItemParents failed:', e)
            }
          }
          if (pendingDEK && pendingCID) {
            const keyToast = toast.show({ type: 'pending', text: 'Storing your encryption key on-chain...', sticky: true })
            try {
              await storeOwnWrappedKey(s.signer, pendingCID, pendingDEK)
              toast.update(keyToast, { type: 'success', text: 'Encryption key stored on-chain.', sticky: false })
            } catch (e) {
              toast.update(keyToast, { type: 'error', text: 'Failed to store encryption key: ' + errMsg(e), sticky: false })
            }
          }
          savePalletTree(pallet.palletId, pallet)
          setLastPallet(pallet)
          setForm(DEFAULT_FORM)
          setSubmitted(false)
          setShowDetails(false)
          setShowForm(false)
          onCommitted?.()
        },
      })
    } catch (err) {
      setBuilding(false)
      console.error('Pallet build failed:', err)
    }
  }

  const toggleCert = c => setForm(f => {
    const list = f.certifications.split(',').map(s => s.trim()).filter(Boolean)
    const next = list.includes(c) ? list.filter(x => x !== c) : [...list, c]
    return { ...f, certifications: next.join(', ') }
  })

  return (
    <div className="stack">
      <Card title="Create a product" subtitle="Creates a product with its full packaging hierarchy (pallet, cases, boxes, units) in one transaction."
        actions={<Button variant="ghost" size="sm" onClick={() => setShowForm(v => !v)}>{showForm ? 'Hide form' : '+ New product'}</Button>}>
        {!showForm ? <p className="faint small">Click "+ New product" to open the form.</p> : (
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

              <div className="span-all">
                <details className="ipfs-details-section" open={showDetails || hasDetailError} onToggle={e => setShowDetails(e.target.open)}>
                  <summary className="field-label" style={{ cursor: 'pointer', userSelect: 'none' }}>Product details (encrypted on IPFS) * {showDetails ? '▴' : '▾'}</summary>
                  <div className="form-grid" style={{ marginTop: 10 }}>
                    <div className="span-all">
                      <Field label="Ingredients *" error={showErr('ingredients')} hint="Comma-separated list of ingredients">
                        <textarea className={`input${showErr('ingredients') ? ' invalid' : ''}`} rows={2} placeholder="e.g. USDA Choice Beef, Salt, Black Pepper, Garlic Powder" value={form.ingredients} onChange={set('ingredients')} maxLength={500} />
                      </Field>
                    </div>
                    <Field label="Storage temperature *" error={showErr('storageTemp')} hint="How the product should be stored">
                      <input className={`input${showErr('storageTemp') ? ' invalid' : ''}`} placeholder="e.g. Keep refrigerated at 35-40 F" value={form.storageTemp} onChange={set('storageTemp')} maxLength={100} />
                    </Field>
                    <Field label="Expiry date *" error={showErr('expiryDate')}>
                      <input className={`input${showErr('expiryDate') ? ' invalid' : ''}`} type="date" value={form.expiryDate} onChange={set('expiryDate')} min={new Date().toISOString().slice(0, 10)} />
                    </Field>
                    <div className="span-all">
                      <div className="field-label" style={{ marginBottom: 6 }}>Certifications *</div>
                      {showErr('certifications') && <div className="field-error" style={{ marginBottom: 6 }}>{errors.certifications}</div>}
                      {(() => {
                        const active = form.certifications.split(',').map(s => s.trim()).filter(Boolean)
                        const custom = active.filter(c => !CERT_OPTIONS.includes(c))
                        const allOptions = [...CERT_OPTIONS, ...custom]
                        return (
                          <>
                            <div className="check-row">
                              {allOptions.map(c => (
                                <label key={c} className="check">
                                  <input type="checkbox" checked={active.includes(c)} onChange={() => toggleCert(c)} />
                                  <span>{c}</span>
                                </label>
                              ))}
                            </div>
                            <div className="row" style={{ gap: 8, marginTop: 8 }}>
                              <input className="input" style={{ flex: 1 }} placeholder="Other certification..." value={form.customCert} onChange={set('customCert')} maxLength={80}
                                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); document.getElementById('add-cert-btn')?.click() } }} />
                              <Button type="button" id="add-cert-btn" size="sm" disabled={!form.customCert.trim()} onClick={() => setForm(f => {
                                const val = f.customCert.trim()
                                if (!val) return f
                                const list = f.certifications.split(',').map(s => s.trim()).filter(Boolean)
                                if (list.includes(val)) return { ...f, customCert: '' }
                                return { ...f, certifications: [...list, val].join(', '), customCert: '' }
                              })}>+ Add</Button>
                            </div>
                          </>
                        )
                      })()}
                    </div>
                    <div className="span-all">
                      <div className="field-label" style={{ marginBottom: 6 }}>Nutrition facts (per serving) *</div>
                      <div className="form-grid">
                        <Field label="Serving size *" error={showErr('servingSize')}><input className={`input${showErr('servingSize') ? ' invalid' : ''}`} placeholder="e.g. 4 oz (113g)" value={form.servingSize} onChange={set('servingSize')} maxLength={50} /></Field>
                        <Field label="Calories *" error={showErr('calories')}><input className={`input${showErr('calories') ? ' invalid' : ''}`} type="number" placeholder="0" value={form.calories} onChange={set('calories')} /></Field>
                        <Field label="Protein (g) *" error={showErr('protein')}><input className={`input${showErr('protein') ? ' invalid' : ''}`} type="number" step="0.1" placeholder="0" value={form.protein} onChange={set('protein')} /></Field>
                        <Field label="Total fat (g) *" error={showErr('fat')}><input className={`input${showErr('fat') ? ' invalid' : ''}`} type="number" step="0.1" placeholder="0" value={form.fat} onChange={set('fat')} /></Field>
                        <Field label="Carbs (g) *" error={showErr('carbs')}><input className={`input${showErr('carbs') ? ' invalid' : ''}`} type="number" step="0.1" placeholder="0" value={form.carbs} onChange={set('carbs')} /></Field>
                        <Field label="Sodium (mg) *" error={showErr('sodium')}><input className={`input${showErr('sodium') ? ' invalid' : ''}`} type="number" placeholder="0" value={form.sodium} onChange={set('sodium')} /></Field>
                        <Field label="Fiber (g) *" error={showErr('fiber')}><input className={`input${showErr('fiber') ? ' invalid' : ''}`} type="number" step="0.1" placeholder="0" value={form.fiber} onChange={set('fiber')} /></Field>
                        <Field label="Sugar (g) *" error={showErr('sugar')}><input className={`input${showErr('sugar') ? ' invalid' : ''}`} type="number" step="0.1" placeholder="0" value={form.sugar} onChange={set('sugar')} /></Field>
                        <Field label="Cholesterol (mg) *" error={showErr('cholesterol')}><input className={`input${showErr('cholesterol') ? ' invalid' : ''}`} type="number" placeholder="0" value={form.cholesterol} onChange={set('cholesterol')} /></Field>
                      </div>
                    </div>
                  </div>
                  <p className="faint small" style={{ marginTop: 8 }}>These details are encrypted and stored on IPFS. Supply chain partners receive the decryption key when you ship to them.</p>
                </details>
              </div>
            </div>
            {submitted && Object.keys(errors).length > 0 && <Alert type="error">Fill in all required fields.</Alert>}
            <div className="row-between" style={{ marginTop: 12 }}>
              <p className="faint small">One on-chain transaction commits the entire packaging hierarchy.</p>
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

const HIDDEN_KEY = 'v2-hidden-pallets'
function getHiddenPallets() {
  try { return JSON.parse(localStorage.getItem(HIDDEN_KEY) || '[]') } catch { return [] }
}
function hidePallet(id) {
  const list = getHiddenPallets()
  if (!list.includes(id)) { list.push(id); localStorage.setItem(HIDDEN_KEY, JSON.stringify(list)) }
}

export function V2PalletList({ address, onLoaded, refreshKey, returnBadge = 0, onRefresh }) {
  const s = useSession()
  const d = useDirectory()
  const partners = useActiveLicensees()
  const { run, busy } = useTx()
  const toast = useToast()
  const [hidden, setHidden] = useState(() => getHiddenPallets())
  const [deleteTarget, setDeleteTarget] = useState(null)
  const [shipTos, setShipTos] = useState({})
  const pallets = useLoad(async () => {
    const ids = await reader().ptv2.getManufacturerPallets(address)
    if (!ids.length) return []
    const rows = await Promise.all(ids.map(id => reader().ptv2.getPallet(id)))
    const normed = rows.filter(r => r.manufacturer !== ethers.ZeroAddress).map(normPallet)
    const result = []
    for (const p of normed) {
      const [status, pendingReturn] = await Promise.all([
        reader().ptv2.getItemStatus(p.palletId, p.palletId, ethers.ZeroHash),
        reader().ptv2.getPendingReturn(p.palletId).catch(() => ({ from: ethers.ZeroAddress })),
      ])
      p.status = Number(status.status)
      p.holder = status.holder
      p.pendingTo = status.pendingTo
      p.hasPendingReturn = pendingReturn.from !== ethers.ZeroAddress
      p.returnFrom = pendingReturn.from !== ethers.ZeroAddress ? pendingReturn.from : null
      p.returnReason = pendingReturn.reason || ''
      p.returnDate = pendingReturn.requestedAt ? Number(pendingReturn.requestedAt) : 0
      p.returnLevel = pendingReturn.level != null ? Number(pendingReturn.level) : 0
      const tree = await ensureTree(p.palletId, p.ipfsCID, s.signer)
      p.expiryDate = tree?.productDetails?.expiryDate || tree?.publicDetails?.expiryDate || null

      if (p.holder?.toLowerCase() === address.toLowerCase() && tree?.units?.length) {
        const saleInfos = await Promise.all(tree.units.map(u => reader().ptv2.getSaleInfo(u.id).catch(() => null)))
        const sold = []
        saleInfos.forEach((info, i) => {
          if (info && Number(info.count) > 0) {
            const unit = tree.units[i]
            const cs = tree.cases?.find(c => c.id === unit.caseId)
            sold.push({ id: unit.id, serial: unit.serial, caseSerial: cs?.serial })
          }
        })
        if (sold.length > 0) {
          p.soldUnits = sold
          p.soldUnitsCount = sold.length
        }
      }

      const isMe = p.holder?.toLowerCase() === address.toLowerCase()
      if (!isMe && tree?.cases?.length) {
        const caseOwners = await Promise.all(tree.cases.map(c => reader().ptv2.getItemOwner(c.id)))
        const dist = {}
        let mfOwned = 0
        caseOwners.forEach(o => {
          if (o.toLowerCase() === address.toLowerCase()) {
            mfOwned++
          } else if (o !== ethers.ZeroAddress) {
            const k = o.toLowerCase()
            dist[k] = (dist[k] || 0) + 1
          }
        })
        p.caseDistribution = dist
        p.mfOwnedCases = mfOwned
      }

      result.push(p)
    }
    return result
  }, [address, refreshKey])

  const [search, setSearch] = useState('')
  const q = search.toLowerCase().trim()
  const visible = pallets.data?.filter(p => !hidden.includes(p.palletId))
  const searched = visible ? (q ? visible.filter(p => p.productName.toLowerCase().includes(q) || p.batchNumber.toLowerCase().includes(q) || p.palletId.toLowerCase().includes(q)) : visible) : null
  const deletedCount = pallets.data ? pallets.data.filter(p => hidden.includes(p.palletId)).length : 0
  useEffect(() => { if (visible) onLoaded?.(visible.length) }, [visible])

  const [qrPallet, setQrPallet] = useState(null)
  const [filter, setFilter] = useState('all')

  function getCategory(p) {
    const isMe = p.holder?.toLowerCase() === address.toLowerCase()
    const pendingOut = p.pendingTo && p.pendingTo !== ethers.ZeroAddress && p.pendingTo.toLowerCase() !== address.toLowerCase()
    if (pendingOut) return 'transit'
    if (isMe) return 'stock'
    return 'delivered'
  }

  const counts = { all: 0, stock: 0, transit: 0, delivered: 0 }
  if (searched) {
    for (const p of searched) { counts.all++; counts[getCategory(p)]++ }
  }
  const deleted = pallets.data?.filter(p => hidden.includes(p.palletId)) || []
  const filtered = filter === 'deleted' ? deleted : (q || filter === 'all') ? searched : searched?.filter(p => getCategory(p) === filter)

  function confirmDelete() {
    if (!deleteTarget) return
    hidePallet(deleteTarget.palletId)
    setHidden(getHiddenPallets())
    setDeleteTarget(null)
  }

  async function shipPallet(pallet, overrideTo) {
    const to = overrideTo || shipTos[pallet.palletId]
    if (!to) return
    const p = await reader().ptv2.getPallet(pallet.palletId)
    const tree = await ensureTree(pallet.palletId, p.ipfsCID, s.signer)
    if (!tree) { alert('Tree data not found on IPFS or locally.'); return }
    const ptr = parseIpfsPointer(p.ipfsCID)
    const encCid = ptr?.cid || tree?.encryptedDetails?.cid
    let keyGranted = false
    if (encCid) {
      const keyToast = toast.show({ type: 'pending', text: 'Sharing decryption key with recipient...', sticky: true })
      try {
        await grantIPFSAccess(s.signer, encCid, to)
        keyGranted = true
        toast.update(keyToast, { type: 'success', text: 'Decryption key shared with recipient.', sticky: false })
      } catch (e) {
        toast.update(keyToast, { type: 'error', text: 'Could not share decryption key: ' + errMsg(e), sticky: false })
      }
    }
    const cases = tree.cases || []
    let ownedCaseIds = []
    if (cases.length) {
      const caseOwners = await Promise.all(cases.map(c => reader().ptv2.getItemOwner(c.id)))
      ownedCaseIds = cases.filter((c, i) => caseOwners[i].toLowerCase() === address.toLowerCase()).map(c => c.id)
    }
    const proof = getProof(tree, pallet.palletId)
    await run('v2ship:' + pallet.palletId.slice(0, 10), () => s.write.ptv2.initiateTransfer(
      pallet.palletId, pallet.palletId, proof.level, proof.parentId, proof.proof, to
    ), {
      success: `Transfer initiated to ${d.name(to)}. Waiting for them to accept.`
        + (ptr && !keyGranted ? ' (Warning: could not share decryption key)' : ''),
      onDone: async () => {
        if (ownedCaseIds.length > 0) {
          const casesToast = toast.show({ type: 'pending', text: `Re-sending ${ownedCaseIds.length} recalled case(s)...`, sticky: true })
          try {
            const mp = getMultiProof(tree, ownedCaseIds)
            const tx = await s.write.ptv2.batchInitiateTransfer(pallet.palletId, mp.items, mp.proof, mp.proofFlags, to)
            await tx.wait()
            toast.update(casesToast, { type: 'success', text: `${ownedCaseIds.length} recalled case(s) also transferred.`, sticky: false })
          } catch (e) {
            toast.update(casesToast, { type: 'error', text: `Cases could not be transferred: ${errMsg(e)}`, sticky: false })
          }
        }
        setShipTos(prev => { const n = { ...prev }; delete n[pallet.palletId]; return n })
        pallets.reload()
        onRefresh?.()
      },
    })
  }

  async function resendCases(pallet) {
    const to = pallet.holder
    if (!to || to === ethers.ZeroAddress) return
    const p = await reader().ptv2.getPallet(pallet.palletId)
    const tree = await ensureTree(pallet.palletId, p.ipfsCID, s.signer)
    if (!tree) { alert('Tree data not found.'); return }
    const cases = tree.cases || []
    if (!cases.length) return
    const caseOwners = await Promise.all(cases.map(c => reader().ptv2.getItemOwner(c.id)))
    const ownedCaseIds = cases.filter((c, i) => caseOwners[i].toLowerCase() === address.toLowerCase()).map(c => c.id)
    if (!ownedCaseIds.length) { toast.show({ type: 'info', text: 'No recalled cases to re-send.' }); return }
    const encCid = parseIpfsPointer(p.ipfsCID)?.cid || tree?.encryptedDetails?.cid
    if (encCid) {
      try { await grantIPFSAccess(s.signer, encCid, to) } catch {}
    }
    const mp = getMultiProof(tree, ownedCaseIds)
    await run('v2resend:' + pallet.palletId.slice(0, 10), () => s.write.ptv2.batchInitiateTransfer(
      pallet.palletId, mp.items, mp.proof, mp.proofFlags, to
    ), {
      success: `${ownedCaseIds.length} case(s) re-sent to ${d.name(to)}. Waiting for them to accept.`,
      onDone: () => { pallets.reload(); onRefresh?.() },
    })
  }

  const filters = [
    { id: 'all', label: 'All', count: counts.all },
    { id: 'stock', label: 'In stock', count: counts.stock },
    { id: 'transit', label: 'In transit', count: counts.transit },
    { id: 'delivered', label: 'At partner', count: counts.delivered },
    { id: 'returns', label: 'Returns', count: returnBadge, alert: true },
    { id: 'deleted', label: 'Deleted', count: deletedCount },
  ]

  return (
    <Card title="Your pallets" actions={<Button variant="ghost" size="sm" onClick={onRefresh || pallets.reload}>Refresh</Button>}>
      <SearchBar value={search} onChange={setSearch} placeholder="Search by product name, batch, or ID..." />
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
        {filters.map(f => {
          const active = filter === f.id
          const hasAlert = f.alert && f.count > 0
          return (
            <button key={f.id} onClick={() => setFilter(f.id)} style={{
              padding: '4px 12px', borderRadius: 16, border: '1px solid var(--border)', cursor: 'pointer',
              fontSize: 13, fontWeight: 500,
              background: active ? 'var(--text)' : 'transparent',
              color: active ? 'var(--bg)' : 'var(--text)',
              display: 'inline-flex', alignItems: 'center', gap: 6,
            }}>
              {f.label}{!hasAlert ? ` (${f.count})` : ''}
              {hasAlert && <span style={{ background: active ? 'var(--bg)' : 'var(--red, #ef4444)', color: active ? 'var(--text)' : '#fff', borderRadius: 999, padding: '0 6px', fontSize: 11, fontWeight: 700, minWidth: 18, textAlign: 'center' }}>{f.count}</span>}
            </button>
          )
        })}
      </div>
      {filter === 'returns' ? (
        <V2RecallPanel onAccepted={() => { pallets.reload(); onRefresh?.() }} />
      ) : pallets.loading ? (
        <Loading />
      ) : pallets.error ? (
        <Alert type="error">{pallets.error}</Alert>
      ) : !filtered?.length ? (
        <Empty icon="📦" title="No pallets yet">Create your first pallet above.</Empty>
      ) : filtered.map(p => {
        const isExpired = p.expiryDate && new Date(p.expiryDate) < new Date()
        const daysLeft = p.expiryDate ? Math.ceil((new Date(p.expiryDate) - new Date()) / 86400000) : null
        const isMe = p.holder?.toLowerCase() === address.toLowerCase()
        const pendingIsMe = p.pendingTo?.toLowerCase() === address.toLowerCase()
        const pendingOut = p.pendingTo && p.pendingTo !== ethers.ZeroAddress && !pendingIsMe

        const statusBadges = []
        if (p.hasPendingReturn) {
          statusBadges.push({ label: `Return pending from ${d.name(p.returnFrom)}`, color: '#f59e0b' })
        } else if (p.status === 1 && p.pendingTo !== ethers.ZeroAddress) {
          statusBadges.push({ label: pendingIsMe ? 'Incoming' : `In Transit to ${d.name(p.pendingTo)}`, color: '#f59e0b' })
        } else if (p.status === 3) {
          statusBadges.push({ label: 'Sold', color: '#3b82f6' })
        } else if (isMe) {
          statusBadges.push({ label: 'With you', color: '#10b981' })
        } else {
          statusBadges.push({ label: d.name(p.holder), color: '#6b7280' })
        }
        if (p.caseDistribution) {
          const entries = Object.entries(p.caseDistribution).filter(([addr]) => addr !== p.holder?.toLowerCase())
          for (const [addr, count] of entries) {
            statusBadges.push({ label: `${d.name(addr)} (${count} case${count > 1 ? 's' : ''})`, color: '#8b5cf6' })
          }
        }

        return (
          <div key={p.palletId} className="card" style={{ padding: 14, marginBottom: 8 }}>
            <div className="row-between">
              <div>
                <b>{p.productName}</b> <span className="muted small">Batch: {p.batchNumber}</span>
                <div className="muted small">
                  {p.numCases} cases / {p.numBoxes} boxes / {p.numUnits} units -
                  committed {new Date(Number(p.committedAt) * 1000).toLocaleDateString()}
                </div>
                <div className="muted small" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>ID: {short(p.palletId)} <CopyButton text={p.palletId} label="Copy pallet ID" /></div>
                <div style={{ display: 'flex', gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
                  {statusBadges.map((b, i) => (
                    <span key={i} style={{ display: 'inline-block', padding: '2px 8px', borderRadius: 12, fontSize: 11, fontWeight: 600, color: '#fff', background: b.color }}>{b.label}</span>
                  ))}
                  {p.expiryDate && (
                    <span style={{ display: 'inline-block', padding: '2px 8px', borderRadius: 12, fontSize: 11, fontWeight: 600, color: '#fff', background: isExpired ? '#ef4444' : daysLeft <= 7 ? '#f59e0b' : '#10b981' }}>
                      {isExpired ? `Expired (${p.expiryDate})` : `Expires ${p.expiryDate}${daysLeft <= 7 ? ` (${daysLeft}d left)` : ''}`}
                    </span>
                  )}
                </div>
              </div>
              <div className="row" style={{ gap: 6 }}>
                <VerifyChainButton palletId={p.palletId} productName={p.productName} />
                <ProductDetailsButton palletId={p.palletId} productName={p.productName} />
                {!p.hasPendingReturn && (!isMe || pendingOut) && <MfCascadeRecall pallet={p} address={address} d={d} signer={s.signer} writer={s.write} onDone={() => { pallets.reload(); onRefresh?.() }} pendingTransfer={isMe && pendingOut} />}
                <Button size="sm" onClick={() => { const tree = loadPalletTree(p.palletId); if (tree) setQrPallet(tree); else alert('Tree data not found locally.') }}>QR Labels</Button>
                <Button size="sm" variant="danger" onClick={() => setDeleteTarget(p)}>Delete</Button>
              </div>
            </div>
            {p.soldUnitsCount > 0 && isMe && (
              <div style={{ marginTop: 8, padding: '8px 12px', borderRadius: 8, background: 'rgba(239,68,68,0.04)', border: '1px solid rgba(239,68,68,0.15)' }}>
                <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 4, color: '#ef4444' }}>
                  {p.soldUnitsCount} of {p.numUnits} units already sold by downstream - {p.numUnits - p.soldUnitsCount} available
                </div>
                {p.soldUnits.map(u => (
                  <div key={u.id} className="muted" style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 4, marginTop: 2 }}>
                    Case {u.caseSerial} / Unit {u.serial}: {short(u.id)} <CopyButton text={u.id} label="Copy unit ID" />
                    <span style={{ display: 'inline-block', padding: '0 6px', borderRadius: 8, fontSize: 10, fontWeight: 600, color: '#fff', background: '#ef4444', marginLeft: 4 }}>Sold</span>
                  </div>
                ))}
              </div>
            )}
            {p.hasPendingReturn && (
              <div style={{ marginTop: 10, padding: '10px 14px', borderRadius: 8, borderLeft: '3px solid var(--warning, #f59e0b)', background: 'rgba(245,158,11,0.04)' }}>
                <div className="row-between">
                  <div>
                    <div className="muted" style={{ fontSize: 13 }}>From: {d.name(p.returnFrom)}{p.returnDate ? ` - ${fmtDate(p.returnDate)}` : ''}</div>
                    {p.returnReason && <div className="muted" style={{ fontSize: 13 }}>Reason: {p.returnReason}</div>}
                    <div className="muted" style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 4 }}>ID: {short(p.palletId)} <CopyButton text={p.palletId} label="Copy ID" /></div>
                  </div>
                  <div className="row" style={{ gap: 6 }}>
                    <VerifyChainButton palletId={p.palletId} productName={p.productName} />
                    <Button size="sm" loading={busy === 'v2accept:' + p.palletId.slice(0, 10)} onClick={() => {
                      run('v2accept:' + p.palletId.slice(0, 10), () => s.write.ptv2.acceptReturn(p.palletId), {
                        success: `Return accepted from ${d.name(p.returnFrom)}.`, onDone: () => { pallets.reload(); onRefresh?.() },
                      })
                    }}>Accept return</Button>
                  </div>
                </div>
              </div>
            )}
            {isMe && p.status !== 1 && !p.hasPendingReturn && !hidden.includes(p.palletId) && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10, padding: '10px 0 0', borderTop: '1px solid var(--border)' }}>
                <select className="select" style={{ flex: 1 }} value={shipTos[p.palletId] || ''} onChange={e => setShipTos(prev => ({ ...prev, [p.palletId]: e.target.value }))}>
                  <option value="">Ship to distributor...</option>
                  {(partners.data || []).map(pr => <option key={pr.holder} value={pr.holder}>{d.name(pr.holder)} ({short(pr.holder)})</option>)}
                </select>
                <Button size="sm" variant="primary" disabled={!shipTos[p.palletId] || !!busy} loading={busy === 'v2ship:' + p.palletId.slice(0, 10)} onClick={() => shipPallet(p)}>Ship &rarr;</Button>
              </div>
            )}
            {!isMe && p.mfOwnedCases > 0 && !p.hasPendingReturn && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10, padding: '10px 0 0', borderTop: '1px solid var(--border)' }}>
                <span className="muted small" style={{ flex: 1 }}>
                  {p.mfOwnedCases} recalled case(s) still with you - re-send to {d.name(p.holder)}
                </span>
                <Button size="sm" variant="primary" loading={busy === 'v2resend:' + p.palletId.slice(0, 10)} disabled={!!busy} onClick={() => resendCases(p)}>
                  Re-send {p.mfOwnedCases} case(s) &rarr;
                </Button>
              </div>
            )}
          </div>
        )
      })}
      {qrPallet && <PalletQRModal pallet={qrPallet} onClose={() => setQrPallet(null)} />}
      {deleteTarget && (
        <Modal title="Delete product" onClose={() => setDeleteTarget(null)} width={480}>
          <div className="stack" style={{ gap: 12 }}>
            <Alert type="warning">This product cannot be deleted from the blockchain. The on-chain record will remain permanently.</Alert>
            <p>Are you sure you want to remove <b>{deleteTarget.productName}</b> (Batch: {deleteTarget.batchNumber}) from your dashboard?</p>
            <p className="muted small">This only hides it from your view. The pallet and its data remain on-chain and can still be verified by others.</p>
            <div className="row-between">
              <Button variant="ghost" onClick={() => setDeleteTarget(null)}>Cancel</Button>
              <Button variant="danger" onClick={confirmDelete}>Remove from dashboard</Button>
            </div>
          </div>
        </Modal>
      )}
    </Card>
  )
}

function MfCascadeRecall({ pallet, address, d, signer, writer, onDone, pendingTransfer }) {
  const { run, busy } = useTx()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [items, setItems] = useState(null)
  const [soldInfo, setSoldInfo] = useState(null)
  const [recalling, setRecalling] = useState(false)
  const [progress, setProgress] = useState('')
  const [result, setResult] = useState(null)
  const toast = useToast()

  function handleClose() {
    if (recalling) return
    setOpen(false)
    if (result) { setResult(null); setItems(null); setSoldInfo(null); setReason(''); onDone?.() }
  }

  async function loadItems() {
    setOpen(true)
    setSoldInfo(null)
    setResult(null)
    if (pendingTransfer) { setItems([]); return }
    const p = await reader().ptv2.getPallet(pallet.palletId)
    const tree = await ensureTree(pallet.palletId, p.ipfsCID, signer)
    if (!tree?.cases?.length) { setItems([]); return }
    const cases = tree.cases
    const owners = await Promise.all(cases.map(c => reader().ptv2.getItemOwner(c.id)))
    const toRecall = cases.map((c, i) => ({
      id: c.id, idx: i + 1, owner: owners[i],
      needsRecall: owners[i] !== ethers.ZeroAddress && owners[i].toLowerCase() !== address.toLowerCase(),
    })).filter(c => c.needsRecall)
    setItems(toRecall)

    const units = tree.units || []
    if (units.length) {
      const saleInfos = await Promise.all(units.map(u => reader().ptv2.getSaleInfo(u.id).catch(() => null)))
      const sold = []
      saleInfos.forEach((info, i) => {
        if (info && Number(info.count) > 0) {
          const u = units[i]
          const cs = tree.cases?.find(c => c.id === u.caseId)
          sold.push({ id: u.id, serial: u.serial, caseSerial: cs?.serial, count: Number(info.count) })
        }
      })
      setSoldInfo(sold)
    } else {
      setSoldInfo([])
    }
  }

  async function doCascadeRecall() {
    if (!pendingTransfer && !reason.trim()) return
    setRecalling(true)
    const p = await reader().ptv2.getPallet(pallet.palletId)
    const tree = await ensureTree(pallet.palletId, p.ipfsCID, signer)

    const recalled = []
    const failed = []

    if (items?.length) {
      for (let i = 0; i < items.length; i++) {
        const c = items[i]
        setProgress(`Recalling case ${i + 1} of ${items.length} from ${d.name(c.owner)}...`)
        try {
          const proof = getProof(tree, c.id)
          const tx = await writer.ptv2.recallItem(pallet.palletId, c.id, proof.level, proof.parentId, proof.proof, reason.trim())
          await tx.wait()
          recalled.push({ label: `Case ${c.idx}`, id: c.id, from: c.owner })
        } catch (e) {
          console.error('Case recall failed', c.id, e)
          failed.push({ label: `Case ${c.idx}`, id: c.id, from: c.owner })
        }
      }
    }

    if (pendingTransfer) {
      setProgress('Cancelling transfer...')
      try { const tx = await writer.ptv2.cancelTransfer(pallet.palletId); await tx.wait(); recalled.push({ label: 'Pallet', id: pallet.palletId, from: pallet.holder }) } catch (e) { console.error('Cancel failed', e); failed.push({ label: 'Pallet', id: pallet.palletId, from: pallet.holder }) }
    } else {
      const palletOwner = await reader().ptv2.getItemOwner(pallet.palletId)
      if (palletOwner !== ethers.ZeroAddress && palletOwner.toLowerCase() !== address.toLowerCase()) {
        setProgress('Recalling pallet...')
        try {
          const proof = getProof(tree, pallet.palletId)
          const tx = await writer.ptv2.recallItem(pallet.palletId, pallet.palletId, proof.level, proof.parentId, proof.proof, reason.trim())
          await tx.wait()
          recalled.push({ label: 'Pallet', id: pallet.palletId, from: palletOwner })
        } catch (e) { console.error('Pallet recall failed', e); failed.push({ label: 'Pallet', id: pallet.palletId, from: palletOwner }) }
      }
    }

    setRecalling(false)
    setProgress('')
    const soldCount = soldInfo?.length || 0
    const availableCount = pallet.numUnits - soldCount
    setResult({ recalled, failed, soldCount, availableCount, totalUnits: pallet.numUnits })
  }

  const totalItems = (items?.length || 0) + 1

  return (
    <>
      <Button size="sm" variant="ghost" onClick={loadItems}>Recall</Button>
      {open && (
        <Modal title={pendingTransfer ? `Cancel Transfer - ${pallet.productName}` : result ? `Recall Summary - ${pallet.productName}` : `Recall - ${pallet.productName}`} onClose={handleClose} width={540}>
          <div className="stack" style={{ gap: 12 }}>
            {result ? (
              <>
                {/* Summary stats */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 10, textAlign: 'center' }}>
                  <div style={{ padding: '12px 8px', borderRadius: 8, background: 'rgba(16,185,129,0.06)', border: '1px solid rgba(16,185,129,0.2)' }}>
                    <div style={{ fontSize: 22, fontWeight: 700, color: '#10b981' }}>{result.availableCount}</div>
                    <div className="muted small">Available</div>
                  </div>
                  <div style={{ padding: '12px 8px', borderRadius: 8, background: 'rgba(239,68,68,0.06)', border: '1px solid rgba(239,68,68,0.2)' }}>
                    <div style={{ fontSize: 22, fontWeight: 700, color: '#ef4444' }}>{result.soldCount}</div>
                    <div className="muted small">Already sold</div>
                  </div>
                  <div style={{ padding: '12px 8px', borderRadius: 8, background: 'rgba(107,114,128,0.06)', border: '1px solid rgba(107,114,128,0.2)' }}>
                    <div style={{ fontSize: 22, fontWeight: 700 }}>{result.totalUnits}</div>
                    <div className="muted small">Total units</div>
                  </div>
                </div>

                {/* Recalled items */}
                {result.recalled.length > 0 && (
                  <div style={{ padding: '10px 12px', borderRadius: 8, background: 'rgba(16,185,129,0.04)', border: '1px solid rgba(16,185,129,0.15)' }}>
                    <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6, color: '#10b981' }}>
                      Recalled back to you ({result.recalled.length})
                    </div>
                    {result.recalled.map(r => (
                      <div key={r.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '3px 0', borderBottom: '1px solid var(--border)' }}>
                        <span className="small" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                          {r.label} <span className="muted">{short(r.id)}</span> <CopyButton text={r.id} label="Copy ID" />
                        </span>
                        <span className="muted small">was at {d.name(r.from)}</span>
                      </div>
                    ))}
                  </div>
                )}

                {/* Failed recalls */}
                {result.failed.length > 0 && (
                  <div style={{ padding: '10px 12px', borderRadius: 8, background: 'rgba(239,68,68,0.04)', border: '1px solid rgba(239,68,68,0.15)' }}>
                    <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6, color: '#ef4444' }}>
                      Failed to recall ({result.failed.length})
                    </div>
                    {result.failed.map(r => (
                      <div key={r.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '3px 0' }}>
                        <span className="small">{r.label} <span className="muted">{short(r.id)}</span></span>
                        <span className="muted small">at {d.name(r.from)}</span>
                      </div>
                    ))}
                  </div>
                )}

                {/* Sold units detail */}
                {soldInfo && soldInfo.length > 0 && (
                  <div style={{ padding: '10px 12px', borderRadius: 8, background: 'rgba(239,68,68,0.04)', border: '1px solid rgba(239,68,68,0.15)' }}>
                    <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6, color: '#ef4444' }}>
                      Units already sold to customers ({soldInfo.length})
                    </div>
                    <div style={{ maxHeight: 150, overflow: 'auto' }}>
                      {soldInfo.map(u => (
                        <div key={u.id} className="muted" style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 4, marginTop: 2 }}>
                          Case {u.caseSerial} / Unit {u.serial}: {short(u.id)} <CopyButton text={u.id} label="Copy unit ID" />
                          <span style={{ display: 'inline-block', padding: '0 6px', borderRadius: 8, fontSize: 10, fontWeight: 600, color: '#fff', background: '#ef4444', marginLeft: 4 }}>
                            Sold{u.count > 1 ? ` ${u.count}x` : ''}
                          </span>
                        </div>
                      ))}
                    </div>
                    <div className="muted small" style={{ marginTop: 6 }}>Sales are permanently recorded on-chain. Recall does not undo them.</div>
                  </div>
                )}

                <div className="row-between">
                  <div />
                  <Button onClick={handleClose}>Done</Button>
                </div>
              </>
            ) : pendingTransfer ? (
              <>
                <Alert type="warning">This cancels the pending transfer before it is accepted.</Alert>
                {progress && <p className="muted small">{progress}</p>}
                <div className="row-between">
                  <Button variant="ghost" disabled={recalling} onClick={handleClose}>Cancel</Button>
                  <Button loading={recalling} onClick={doCascadeRecall}>Cancel transfer</Button>
                </div>
              </>
            ) : items === null ? (
              <Loading />
            ) : (
              <>
                {items.length > 0 && (
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>Items to recall ({items.length} case{items.length > 1 ? 's' : ''} + pallet)</div>
                    {items.map(c => (
                      <div key={c.id} style={{ display: 'flex', justifyContent: 'space-between', padding: '4px 0', borderBottom: '1px solid var(--border)' }}>
                        <span className="small">Case {c.idx} <span className="muted">{short(c.id)}</span></span>
                        <span className="muted small">at {d.name(c.owner)}</span>
                      </div>
                    ))}
                    <div style={{ display: 'flex', justifyContent: 'space-between', padding: '4px 0' }}>
                      <span className="small">Pallet <span className="muted">{short(pallet.palletId)}</span></span>
                      <span className="muted small">at {d.name(pallet.holder)}</span>
                    </div>
                  </div>
                )}
                {items.length === 0 && (
                  <p className="muted small">Only the pallet at {d.name(pallet.holder)} needs to be recalled.</p>
                )}
                {soldInfo && soldInfo.length > 0 && (
                  <div style={{ padding: '10px 12px', borderRadius: 8, background: 'rgba(239,68,68,0.04)', border: '1px solid rgba(239,68,68,0.15)' }}>
                    <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6, color: '#ef4444' }}>
                      {soldInfo.length} of {pallet.numUnits} units already sold by downstream
                    </div>
                    <div style={{ maxHeight: 150, overflow: 'auto' }}>
                      {soldInfo.map(u => (
                        <div key={u.id} className="muted" style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 4, marginTop: 2 }}>
                          Case {u.caseSerial} / Unit {u.serial}: {short(u.id)} <CopyButton text={u.id} label="Copy unit ID" />
                          <span style={{ display: 'inline-block', padding: '0 6px', borderRadius: 8, fontSize: 10, fontWeight: 600, color: '#fff', background: '#ef4444', marginLeft: 4 }}>
                            Sold{u.count > 1 ? ` ${u.count}x` : ''}
                          </span>
                        </div>
                      ))}
                    </div>
                    <div className="muted small" style={{ marginTop: 6 }}>These units have already been sold to customers. Recalling the product will not undo completed sales.</div>
                  </div>
                )}
                {soldInfo && soldInfo.length === 0 && items.length > 0 && (
                  <Alert type="info">No units have been sold yet. All units are available.</Alert>
                )}
                <Field label="Reason for recall *">
                  <textarea className="input" rows={3} placeholder="e.g. Safety recall, contamination risk..." value={reason} onChange={e => setReason(e.target.value)} maxLength={200} />
                </Field>
                <Alert type="warning">Force recall immediately transfers ownership back to you without the holders' consent.</Alert>
                {progress && <p className="muted small">{progress}</p>}
                <div className="row-between">
                  <Button variant="ghost" disabled={recalling} onClick={handleClose}>Cancel</Button>
                  <Button disabled={!reason.trim()} loading={recalling} onClick={doCascadeRecall}>
                    Force recall{items?.length ? ` (${totalItems} items)` : ''}
                  </Button>
                </div>
              </>
            )}
          </div>
        </Modal>
      )}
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
    ipfsCID: p.ipfsCID,
    numCases: Number(p.numCases),
    numBoxes: Number(p.numBoxes),
    numUnits: Number(p.numUnits),
    committedAt: p.committedAt,
  }
}

function CopyId({ id }) {
  const [copied, setCopied] = useState(false)
  return (
    <div className="muted small" style={{ wordBreak: 'break-all', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4 }}>
      {short(id)}
      <button onClick={() => { navigator.clipboard.writeText(id); setCopied(true); setTimeout(() => setCopied(false), 1500) }}
        style={{ background: 'none', border: 'none', cursor: 'pointer', padding: 0, display: 'inline-flex' }} title="Copy full ID">
        {copied
          ? <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="#10b981" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
          : <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>}
      </button>
    </div>
  )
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
            <CopyId id={q.id} />
          </div>
        ))}
      </div>
      <p className="faint small" style={{ marginTop: 12 }}>Each QR encodes a verify URL with the pallet and item IDs. Scanning opens the public verify page.</p>
    </Modal>
  )
}
