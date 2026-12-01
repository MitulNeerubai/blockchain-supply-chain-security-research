import { useEffect, useState } from 'react'
import { loadProducts, loadRequestsFor, reader, storeOwnWrappedKey } from '../lib/chain'
import { uploadHybridJSON } from '../lib/ipfs'
import { useLoad, useSession, useTx } from '../lib/app'
import { ALL_PUBLIC, KIND, PRODUCT_LIMITS, PUBLIC_FIELDS, sameAddr, validateProduct } from '../lib/format'
import { Alert, Button, Card, Empty, Field, Loading, Stat, Tabs } from '../components/ui'
import { PageHead } from '../components/Layout'
import { LicenceApply, LicenceBanner, LicencePanel, useActiveLicensees, useStanding } from '../components/Licences'
import { ProductLookup } from '../components/Products'
import { EmailSettings } from '../components/EmailSettings'
import DashFrame from '../components/DashFrame'
import {
  CallBackBanner, CallBackButton, FilterChips, IncomingList, PACKAGING_LEVELS, ProductItem, ShipForm, SplitForm,
  canDelete, useDelete, useIncoming, useProductModals, useReclaimable,
} from '../components/ProductList'

const EMPTY_FORM = { name: '', quantity: '1', description: '', batch: '', show: ALL_PUBLIC, pkg: 'Pallet',
  ingredients: '', storageTemp: '', expiryDate: '', certifications: '', customCert: '',
  servingSize: '', calories: '', protein: '', fat: '', carbs: '', sodium: '',
  fiber: '', sugar: '', cholesterol: '' }
const CERT_OPTIONS = ['USDA Inspected', 'Certified Organic', 'Certified Angus', 'Halal', 'Kosher', 'Non-GMO', 'Grass Fed', 'Free Range']

export default function Manufacturer() {
  const s = useSession()
  const standing = useStanding()
  const partners = useActiveLicensees()
  const incoming = useIncoming()
  const { run, busy } = useTx()
  const { buttons, modals } = useProductModals()
  const [tab, setTab] = useState('products')
  const [filter, setFilter] = useState('all')
  const [prodSearch, setProdSearch] = useState('')
  const [form, setForm] = useState(EMPTY_FORM)
  const [touched, setTouched] = useState({})
  const [submitted, setSubmitted] = useState(false)
  const [showForm, setShowForm] = useState(false)
  const [showIpfs, setShowIpfs] = useState(false)
  const [ipfsWarn, setIpfsWarn] = useState('')

  const products = useLoad(async () => loadProducts(await reader().pt.getManufacturerProducts(s.address)), [s.address])
  const requests = useLoad(() => loadRequestsFor(s.address), [s.address])
  const list = products.data || []
  const mine = p => sameAddr(p.holder, s.address)
  const isReturn = p => p.status === 1 && p.last?.kind === KIND.RETURN
  const groups = {
    all: list.filter(p => p.status !== 3),
    stock: list.filter(p => p.status === 0 && mine(p) && Number(p.quantity) > 0),
    transit: list.filter(p => p.status === 1 && !isReturn(p)),
    returning: list.filter(isReturn),
    downstream: list.filter(p => p.status === 0 && !mine(p)),
    delivered: list.filter(p => p.status === 2),
    deleted: list.filter(p => p.status === 3 && !p.parent),
  }
  const shown = groups[filter]
  const canCreate = standing.data?.ok

  // Products whose licence situation lets us call them back
  const watch = list.filter(p => p.status === 1 || ((p.status === 0 || p.status === 2) && !mine(p)))
  const rc = useReclaimable(watch)
  const reloadAll = async () => { await Promise.all([products.reload(), incoming.reload()]); rc.reload() }
  const del = useDelete(reloadAll)

  // Live check: batch numbers are unique per manufacturer (enforced by the contract too)
  const [batchTaken, setBatchTaken] = useState(null) // product id using it, or null
  const batchClean = form.batch.trim()
  useEffect(() => {
    setBatchTaken(null)
    if (!batchClean) return
    const t = setTimeout(async () => {
      try { const id = Number(await reader().pt.batchUsedBy(s.address, batchClean)); setBatchTaken(id || null) }
      catch { /* older contract without the check */ }
    }, 350)
    return () => clearTimeout(t)
  }, [batchClean, s.address, products.data])

  const errors = validateProduct(form)
  if (!errors.batch && batchTaken) errors.batch = `You already used batch “${batchClean}” for product #${batchTaken}. Batch numbers must be unique.`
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
  const showErr = k => (touched[k] || submitted || (k === 'batch' && batchTaken)) && errors[k]
  const set = k => e => setForm(f => ({ ...f, [k]: e.target.value }))
  const blur = k => () => setTouched(t => ({ ...t, [k]: true }))

  async function create(e) {
    e.preventDefault()
    setSubmitted(true)
    setIpfsWarn('')
    if (Object.keys(errors).length) return
    const f = { name: form.name.trim(), batch: form.batch.trim(), description: form.description.trim(), qty: BigInt(form.quantity.trim()) }

    // Encrypt off-chain record with hybrid encryption (v2: random DEK + ECDH key wrapping)
    let pointer = ''
    let pendingDEK = null
    let pendingCID = null
    try {
      const ipfsPayload = {
        name: f.name, batchNumber: f.batch, description: f.description,
        quantity: f.qty.toString(), createdAt: new Date().toISOString(), manufacturer: s.address,
      }
      if (form.ingredients.trim()) ipfsPayload.ingredients = form.ingredients.trim()
      if (form.storageTemp.trim()) ipfsPayload.storageTemp = form.storageTemp.trim()
      if (form.expiryDate) ipfsPayload.expiryDate = form.expiryDate
      if (form.certifications.trim()) ipfsPayload.certifications = form.certifications.trim()
      const nutrition = {}
      if (form.servingSize.trim()) nutrition.servingSize = form.servingSize.trim()
      if (form.calories) nutrition.calories = Number(form.calories)
      if (form.protein) nutrition.protein = Number(form.protein)
      if (form.fat) nutrition.fat = Number(form.fat)
      if (form.carbs) nutrition.carbs = Number(form.carbs)
      if (form.sodium) nutrition.sodium = Number(form.sodium)
      if (form.fiber) nutrition.fiber = Number(form.fiber)
      if (form.sugar) nutrition.sugar = Number(form.sugar)
      if (form.cholesterol) nutrition.cholesterol = Number(form.cholesterol)
      if (Object.keys(nutrition).length) ipfsPayload.nutrition = nutrition
      const ref = await uploadHybridJSON(s.signer, ipfsPayload)
      pointer = JSON.stringify({ cid: ref.cid, iv: ref.iv, sha: ref.sha, v: 2, pkg: form.pkg })
      pendingDEK = ref.dek
      pendingCID = ref.cid
    } catch (err) {
      setIpfsWarn('Could not store the IPFS record (' + (err.message || 'upload failed') + '). The product will still be created on-chain.')
    }
    if (!pointer) pointer = JSON.stringify({ pkg: form.pkg })

    await run('create', () => s.write.pt.createProduct(f.name, pointer, f.qty, f.description, f.batch, form.show), {
      success: `${form.pkg} “${f.name}” created${pendingCID ? ' with an encrypted IPFS record' : ''}.`,
      onDone: async () => {
        if (pendingDEK && pendingCID) {
          try { await storeOwnWrappedKey(s.signer, pendingCID, pendingDEK) }
          catch (e) { console.warn('Could not store wrapped key:', e) }
        }
        setForm(EMPTY_FORM); setTouched({}); setSubmitted(false); setShowIpfs(false); setFilter('stock'); await products.reload()
      },
    })
  }

  const recall = p => run('recall:' + p.id, () => s.write.pt.forceRecall(p.id), { success: `“${p.name}” recalled to your inventory.`, onDone: reloadAll })
  const cancel = p => run('cancel:' + p.id, () => s.write.pt.cancelShipment(p.id), { success: 'Shipment cancelled - product is back in stock.', onDone: reloadAll })

  function actionsFor(p) {
    const info = rc.data?.[p.id]
    return (
      <>
        {buttons(p)}
        {p.status === 1 && mine(p) && !info?.ok && <Button variant="danger" size="sm" disabled={!!busy} loading={busy === 'cancel:' + p.id} onClick={() => cancel(p)}>Cancel shipment</Button>}
        <CallBackButton p={p} info={info} onDone={reloadAll} />
        {p.status !== 3 && !mine(p) && !info?.ok && <Button variant="danger" size="sm" disabled={!!busy} loading={busy === 'recall:' + p.id} onClick={() => recall(p)} title="Pull this product back from wherever it is">Force recall</Button>}
        {canDelete(p, s.address) && del.button(p)}
      </>
    )
  }

  const facts = {
    loading: standing.loading || products.loading || partners.loading,
    licensed: !!standing.data?.ok,
    partners: partners.data?.length || 0,
    products: list.length,
    shipped: list.some(p => p.status !== 3 && (p.status !== 0 || !mine(p))),
    delivered: groups.delivered.length > 0,
  }

  return (
    <DashFrame facts={facts} onGo={setTab}>
      <PageHead session={s} title={s.company} />
      <div style={{ marginBottom: 20 }}><LicenceBanner standing={standing} /></div>
      {!canCreate && <div style={{ marginBottom: 20 }}><LicenceApply /></div>}

      <div className="grid grid-stats" style={{ marginBottom: 20 }}>
        <Stat label="In stock" value={groups.stock.length} />
        <Stat label="In transit" value={groups.transit.length} />
        <Stat label="Returning" value={groups.returning.length} hint="being sent back to you" />
        <Stat label="With partners" value={groups.downstream.length + groups.delivered.length} hint={`${groups.delivered.length} delivered to retailers`} />
        <Stat label="Returns waiting" value={incoming.data?.length ?? '…'} hint="accept on Returns tab" />
        <Stat label="Active distributors" value={partners.data?.length ?? '…'} />
      </div>

      <Tabs value={tab} onChange={setTab} tabs={[
        { id: 'products', label: 'Products', icon: '📦', count: groups.all.length },
        { id: 'returns', label: 'Returns', icon: '↩', count: incoming.data?.length },
        { id: 'partners', label: 'Distributors', icon: '🚚', count: partners.data?.length, badge: requests.data?.length || 0 },
        { id: 'lookup', label: 'Product lookup', icon: '🔍' },
        { id: 'email', label: 'Notifications', icon: '📧' },
      ]} />

      {tab === 'products' && (
        <div className="stack">
          <CallBackBanner items={watch} info={rc.data} onDone={reloadAll} />
          <div className="stack">
            <Card title="Create a product" subtitle="Mints a product token in your name. All fields are required."
              actions={<Button variant="ghost" size="sm" onClick={() => setShowForm(v => !v)}>{showForm ? 'Hide form ▴' : '+ New product ▾'}</Button>}>
              {!showForm ? <p className="faint small">Click “+ New product” to open the form.</p> : <>
              {!canCreate && !standing.loading && <div style={{ marginBottom: 14 }}><Alert type="warning">You need an active Manufacturing License to create products.</Alert></div>}
              <form className="form" onSubmit={create} noValidate>
                <div className="form-grid">
                  <Field label="Product name *" error={showErr('name')} hint={`${form.name.trim().length}/${PRODUCT_LIMITS.name}`}>
                    <input className={`input${showErr('name') ? ' invalid' : ''}`} placeholder="e.g. Widget Model X" value={form.name} onChange={set('name')} onBlur={blur('name')} disabled={!canCreate} maxLength={PRODUCT_LIMITS.name} />
                  </Field>
                  <Field label="Quantity *" error={showErr('quantity')}>
                    <input className={`input${showErr('quantity') ? ' invalid' : ''}`} type="number" min="1" step="1" value={form.quantity} onChange={set('quantity')} onBlur={blur('quantity')} disabled={!canCreate} />
                  </Field>
                  <Field label="Packaging level" hint="Pallet > Case > Box > Unit">
                    <select className="select" value={form.pkg} onChange={set('pkg')} disabled={!canCreate}>
                      {PACKAGING_LEVELS.map(l => <option key={l} value={l}>{l}</option>)}
                    </select>
                  </Field>
                  <Field label="Batch number *" error={showErr('batch')}>
                    <input className={`input${showErr('batch') ? ' invalid' : ''}`} placeholder="BATCH-001" value={form.batch} onChange={set('batch')} onBlur={blur('batch')} disabled={!canCreate} maxLength={PRODUCT_LIMITS.batch} />
                  </Field>
                  <div className="span-all">
                    <Field label="Description *" error={showErr('description')} hint={`${form.description.trim().length}/${PRODUCT_LIMITS.description}`}>
                      <textarea className={`input${showErr('description') ? ' invalid' : ''}`} rows={2} placeholder="e.g. Electronics, 12V, 500 g" value={form.description} onChange={set('description')} onBlur={blur('description')} disabled={!canCreate} maxLength={PRODUCT_LIMITS.description} />
                    </Field>
                  </div>
                  <div className="span-all">
                    <details className="ipfs-details-section" open={showIpfs || (submitted && (errors.ingredients || errors.storageTemp || errors.expiryDate || errors.certifications || errors.servingSize || errors.calories || errors.protein || errors.fat || errors.carbs || errors.sodium || errors.fiber || errors.sugar || errors.cholesterol))}
                      onToggle={e => setShowIpfs(e.target.open)}>
                      <summary className="field-label" style={{ cursor: 'pointer', userSelect: 'none' }}>Product details (stored on IPFS only, not on-chain) * {showIpfs ? '▴' : '▾'}</summary>
                      <div className="form-grid" style={{ marginTop: 10 }}>
                        <div className="span-all">
                          <Field label="Ingredients *" error={showErr('ingredients')} hint="Comma-separated list of ingredients">
                            <textarea className={`input${showErr('ingredients') ? ' invalid' : ''}`} rows={2} placeholder="e.g. USDA Choice Beef, Salt, Black Pepper, Garlic Powder" value={form.ingredients} onChange={set('ingredients')} onBlur={blur('ingredients')} disabled={!canCreate} maxLength={500} />
                          </Field>
                        </div>
                        <Field label="Storage temperature *" error={showErr('storageTemp')} hint="How the product should be stored">
                          <input className={`input${showErr('storageTemp') ? ' invalid' : ''}`} placeholder="e.g. Keep refrigerated at 35-40°F" value={form.storageTemp} onChange={set('storageTemp')} onBlur={blur('storageTemp')} disabled={!canCreate} maxLength={100} />
                        </Field>
                        <Field label="Expiry date *" error={showErr('expiryDate')}>
                          <input className={`input${showErr('expiryDate') ? ' invalid' : ''}`} type="date" value={form.expiryDate} onChange={set('expiryDate')} onBlur={blur('expiryDate')} disabled={!canCreate} min={new Date().toISOString().slice(0, 10)} />
                        </Field>
                        <div className="span-all">
                          <div className="field-label" style={{ marginBottom: 6 }}>Certifications *</div>
                          {showErr('certifications') && <div className="field-error" style={{ marginBottom: 6 }}>{errors.certifications}</div>}
                          {(() => {
                            const active = form.certifications.split(',').map(s => s.trim()).filter(Boolean)
                            const custom = active.filter(c => !CERT_OPTIONS.includes(c))
                            const allOptions = [...CERT_OPTIONS, ...custom]
                            const toggleCert = c => setForm(f => {
                              const list = f.certifications.split(',').map(s => s.trim()).filter(Boolean)
                              const next = list.includes(c) ? list.filter(x => x !== c) : [...list, c]
                              return { ...f, certifications: next.join(', ') }
                            })
                            return (
                              <>
                                <div className="check-row">
                                  {allOptions.map(c => (
                                    <label key={c} className="check">
                                      <input type="checkbox" disabled={!canCreate} checked={active.includes(c)} onChange={() => toggleCert(c)} />
                                      <span>{c}</span>
                                    </label>
                                  ))}
                                </div>
                                <div className="row" style={{ gap: 8, marginTop: 8 }}>
                                  <input className="input" style={{ flex: 1 }} placeholder="Other certification..." value={form.customCert} onChange={set('customCert')} disabled={!canCreate} maxLength={80}
                                    onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); document.getElementById('add-cert-btn')?.click() } }} />
                                  <Button type="button" id="add-cert-btn" size="sm" disabled={!canCreate || !form.customCert.trim()} onClick={() => setForm(f => {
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
                            <Field label="Serving size *" error={showErr('servingSize')}><input className={`input${showErr('servingSize') ? ' invalid' : ''}`} placeholder="e.g. 4 oz (113g)" value={form.servingSize} onChange={set('servingSize')} onBlur={blur('servingSize')} disabled={!canCreate} maxLength={50} /></Field>
                            <Field label="Calories *" error={showErr('calories')}><input className={`input${showErr('calories') ? ' invalid' : ''}`} type="number" placeholder="0" value={form.calories} onChange={set('calories')} onBlur={blur('calories')} disabled={!canCreate} /></Field>
                            <Field label="Protein (g) *" error={showErr('protein')}><input className={`input${showErr('protein') ? ' invalid' : ''}`} type="number" step="0.1" placeholder="0" value={form.protein} onChange={set('protein')} onBlur={blur('protein')} disabled={!canCreate} /></Field>
                            <Field label="Total fat (g) *" error={showErr('fat')}><input className={`input${showErr('fat') ? ' invalid' : ''}`} type="number" step="0.1" placeholder="0" value={form.fat} onChange={set('fat')} onBlur={blur('fat')} disabled={!canCreate} /></Field>
                            <Field label="Carbs (g) *" error={showErr('carbs')}><input className={`input${showErr('carbs') ? ' invalid' : ''}`} type="number" step="0.1" placeholder="0" value={form.carbs} onChange={set('carbs')} onBlur={blur('carbs')} disabled={!canCreate} /></Field>
                            <Field label="Sodium (mg) *" error={showErr('sodium')}><input className={`input${showErr('sodium') ? ' invalid' : ''}`} type="number" placeholder="0" value={form.sodium} onChange={set('sodium')} onBlur={blur('sodium')} disabled={!canCreate} /></Field>
                            <Field label="Fiber (g) *" error={showErr('fiber')}><input className={`input${showErr('fiber') ? ' invalid' : ''}`} type="number" step="0.1" placeholder="0" value={form.fiber} onChange={set('fiber')} onBlur={blur('fiber')} disabled={!canCreate} /></Field>
                            <Field label="Sugar (g) *" error={showErr('sugar')}><input className={`input${showErr('sugar') ? ' invalid' : ''}`} type="number" step="0.1" placeholder="0" value={form.sugar} onChange={set('sugar')} onBlur={blur('sugar')} disabled={!canCreate} /></Field>
                            <Field label="Cholesterol (mg) *" error={showErr('cholesterol')}><input className={`input${showErr('cholesterol') ? ' invalid' : ''}`} type="number" placeholder="0" value={form.cholesterol} onChange={set('cholesterol')} onBlur={blur('cholesterol')} disabled={!canCreate} /></Field>
                          </div>
                        </div>
                      </div>
                      <p className="faint small" style={{ marginTop: 8 }}>These details are encrypted and stored only on IPFS - they do not go on the blockchain. Supply chain participants with access can decrypt and view them.</p>
                    </details>
                  </div>
                  <div className="span-all">
                    <div className="field-label">What customers see when they scan the QR code</div>
                    <div className="check-row">
                      {PUBLIC_FIELDS.map(x => (
                        <label key={x.key} className="check">
                          <input type="checkbox" disabled={!canCreate} checked={(form.show & x.bit) !== 0}
                            onChange={e => setForm(v => ({ ...v, show: e.target.checked ? v.show | x.bit : v.show & ~x.bit }))} />
                          <span>{x.label}</span>
                        </label>
                      ))}
                    </div>
                    <span className="field-hint">The product name, your company, the verification result and the chain of custody are always shown. Untick a detail to leave it off the public page; this cannot be changed after the product is created. Unticked details are hidden on this website only: they are still stored on the blockchain.</span>
                  </div>
                </div>
                {submitted && Object.keys(errors).length > 0 && <Alert type="error">Fill in all required fields before creating the product.</Alert>}
                {ipfsWarn && <Alert type="warning">{ipfsWarn}</Alert>}
                <div className="row-between">
                  <p className="faint small">Created one by mistake? You can delete it while it is still in your stock and has never been received by a distributor.</p>
                  <Button type="submit" loading={busy === 'create'} disabled={!canCreate}>📦 Create product</Button>
                </div>
              </form>
              </>}
            </Card>

            <Card title="Your products" actions={<Button variant="ghost" size="sm" onClick={() => { reloadAll(); partners.reload() }}>↻ Refresh</Button>}>
              <div style={{ marginBottom: 14 }}>
                <FilterChips value={filter} onChange={setFilter} options={[
                  ['all', 'All', groups.all.length], ['stock', 'In stock', groups.stock.length], ['transit', 'In transit', groups.transit.length], ['returning', 'Returning', groups.returning.length],
                  ['downstream', 'At distributor', groups.downstream.length], ['delivered', 'Delivered', groups.delivered.length], ['deleted', 'Deleted', groups.deleted.length],
                ]} />
                {shown && shown.length > 2 && <input className="input" style={{ marginTop: 8 }} placeholder="Search by name or batch..." value={prodSearch} onChange={e => setProdSearch(e.target.value)} />}
              </div>
              <ProductList products={products} shown={shown} search={prodSearch} listLen={list.length} actionsFor={actionsFor} rc={rc} mine={mine} partners={partners} reloadAll={reloadAll} />
            </Card>
          </div>
        </div>
      )}

      {tab === 'returns' && (
        <Card title="Returns from distributors" subtitle="Products a distributor sent back to you, with their reason. Accept to take them back into stock." actions={<Button variant="ghost" size="sm" onClick={incoming.reload}>↻ Refresh</Button>}>
          <IncomingList incoming={incoming} onAccepted={reloadAll} emptyText="When a distributor returns one of your products it appears here." groupKey={p => p.holder} groupTitle="Returning distributor" />
        </Card>
      )}

      {tab === 'partners' && <LicencePanel standing={standing} onChange={() => { partners.reload(); requests.reload() }} />}
      {tab === 'lookup' && <ProductLookup />}
      {tab === 'email' && <EmailSettings address={s.address} signer={s.signer} />}
      {modals}
      {del.modal}
    </DashFrame>
  )
}

function ProductList({ products, shown, search, listLen, actionsFor, rc, mine, partners, reloadAll }) {
  if (products.loading) return <Loading />
  if (products.error) return <Alert type="error">{products.error}</Alert>
  const filtered = search.trim()
    ? (shown || []).filter(p => p.name.toLowerCase().includes(search.toLowerCase()) || (p.batchNumber || '').toLowerCase().includes(search.toLowerCase()))
    : (shown || [])
  if (!filtered.length) return <Empty icon="📦" title={listLen ? 'Nothing in this view' : 'No products yet'}>{listLen ? (search.trim() ? 'No matches.' : 'Try another filter.') : 'Create your first product above.'}</Empty>
  return filtered.map(p => (
    <ProductItem key={p.id} p={p} actions={actionsFor(p)}
      warn={rc.data?.[p.id]?.ok ? rc.data[p.id].reason : null}
      foot={p.status === 0 && mine(p) && (
        <div className="foot-actions">
          <ShipForm product={p} partners={partners.data || []} partnerLabel="Distributor" onShipped={reloadAll} />
          {Number(p.quantity) >= 1 && p.packagingLevel !== 'Unit' && <SplitForm product={p} onSplit={reloadAll} />}
        </div>
      )} />
  ))
}
