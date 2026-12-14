import { useState } from 'react'
import { loadAuditWithLineage, loadProducts, reader } from '../lib/chain'
import { useDirectory, useLoad, useSession, useTx } from '../lib/app'
import { KIND, errMsg, sameAddr } from '../lib/format'
import { Alert, Button, Card, Empty, Entity, Field, Loading, Stat, Tabs } from '../components/ui'
import { PageHead } from '../components/Layout'
import { LicenceApply, LicenceBanner, LicenceStrip, useStanding } from '../components/Licences'
import { AuditVerdict, ProductLookup } from '../components/Products'
import { EmailSettings } from '../components/EmailSettings'
import DashFrame from '../components/DashFrame'
import { GroupBox, IncomingList, PairPill, ProductItem, SplitForm, groupBy, useIncoming, useProductModals, useReturn } from '../components/ProductList'
import { V2SellPanel } from '../components/V2Sell'

export default function Retailer() {
  const s = useSession()
  const d = useDirectory()
  const standing = useStanding()
  const incoming = useIncoming()
  const { run, busy } = useTx()
  const { buttons, modals } = useProductModals()
  const [tab, setTab] = useState('incoming')
  const [audits, setAudits] = useState({})
  const dismissAudit = id => setAudits(prev => { const n = { ...prev }; delete n[id]; return n })
  const [prodSearch, setProdSearch] = useState('')

  const inv = useLoad(async () => { const { pt } = reader(); if (!pt) return []; return (await loadProducts(await pt.getHolderProducts(s.address))).filter(p => sameAddr(p.holder, s.address)) }, [s.address])
  const list = inv.data || []
  const inStore = list.filter(p => (p.status === 0 || p.status === 2) && Number(p.quantity) > 0)
  const soldList = list.filter(p => p.status === 4)
  const returning = list.filter(p => p.status === 1)
  const verifiedCount = Object.values(audits).filter(a => a?.verified).length
  const reloadAll = () => Promise.all([inv.reload(), incoming.reload()])
  const ret = useReturn(reloadAll)
  const cancel = p => run('cancel:' + p.id, () => s.write.pt.cancelShipment(p.id), { success: 'Return cancelled - product is back in your store.', onDone: reloadAll })

  async function verify(p) {
    setAudits(a => ({ ...a, [p.id]: 'loading' }))
    try {
      const { audit } = await loadAuditWithLineage(p.id)
      setAudits(a => ({ ...a, [p.id]: audit }))
    } catch (e) { setAudits(a => ({ ...a, [p.id]: { verified: false, failReason: errMsg(e) } })) }
  }

  const facts = {
    loading: standing.loading || inv.loading,
    licensed: !!standing.data?.ok,
    received: list.length > 0,
    verified: verifiedCount > 0,
  }

  return (
    <DashFrame facts={facts} onGo={setTab}>
      <PageHead session={s} title={s.company} />
      <LicenceStrip standing={standing} />

      <div className="grid grid-stats" style={{ marginBottom: 20 }}>
        <Stat label="Incoming" value={incoming.data?.length ?? '…'} hint="awaiting your confirmation" />
        <Stat label="In store" value={inStore.length} />
        <Stat label="Sold" value={soldList.length} />
        <Stat label="Being returned" value={returning.length} />
        <Stat label="Verified this session" value={verifiedCount} />
      </div>

      <Tabs value={tab} onChange={setTab} tabs={[
        { id: 'incoming', label: 'Incoming', icon: '📬', count: incoming.data?.length },
        { id: 'inventory', label: 'In store', icon: '🏪', count: inStore.length },
        { id: 'sold', label: 'Sold', icon: '✓', count: soldList.length },
        { id: 'v2sell', label: 'Merkle Sell', icon: '🔐' },
        { id: 'licences', label: 'Licences', icon: '🪪' },
        { id: 'lookup', label: 'Product lookup', icon: '🔍' },
        { id: 'email', label: 'Notifications', icon: '📧' },
      ]} />

      {tab === 'incoming' && (
        <Card title="Incoming shipments" subtitle="One box per Distributor. Accepting marks the product as delivered." actions={<Button variant="ghost" size="sm" onClick={incoming.reload}>↻ Refresh</Button>}>
          <IncomingList incoming={incoming} onAccepted={reloadAll} emptyText="Shipments from the Distributors that licensed you appear here."
            groupKey={p => p.holder} groupTitle="Distributor" groupExtra={dt => <PairPill issuer={dt} holder={s.address} />} />
        </Card>
      )}

      {tab === 'inventory' && (
        <Card title="In store" subtitle="Verify each product's full chain of custody, share its QR code with customers, or return it to the distributor." actions={<Button variant="ghost" size="sm" onClick={inv.reload}>↻ Refresh</Button>}>
          {(inStore.length + returning.length) > 2 && <div style={{ marginBottom: 14 }}><input className="input" placeholder="Search by name or batch..." value={prodSearch} onChange={e => setProdSearch(e.target.value)} /></div>}
          <StoreList inv={inv} inStore={inStore} returning={returning} search={prodSearch} audits={audits} dismissAudit={dismissAudit} buttons={buttons} verify={verify} ret={ret} cancel={cancel} busy={busy} address={s.address} reloadAll={reloadAll} />
        </Card>
      )}

      {tab === 'sold' && (
        <Card title="Sold products" subtitle="Products marked as sold on-chain. The blockchain record stays intact for customer verification via QR code." actions={<Button variant="ghost" size="sm" onClick={inv.reload}>↻ Refresh</Button>}>
          {inv.loading ? <Loading /> : !soldList.length ? <Empty icon="✓" title="No sold products yet">Mark a product as sold from the In Store tab.</Empty>
            : soldList.map(p => {
              const a = audits[p.id]
              return (
                <ProductItem key={p.id} p={p}
                  actions={<>
                    {buttons(p)}
                    <Button size="sm" loading={a === 'loading'} onClick={() => verify(p)}>🔍 Verify chain</Button>
                    {ret.button(p)}
                  </>}
                  foot={a && a !== 'loading' && <div style={{ position: 'relative' }}>
                    <button className="icon-btn" style={{ position: 'absolute', top: 0, right: 0, zIndex: 1 }} onClick={() => dismissAudit(p.id)} aria-label="Dismiss">✕</button>
                    <AuditVerdict audit={a} compact />
                  </div>}
                />
              )
            })}
        </Card>
      )}

      {tab === 'v2sell' && <V2SellPanel />}
      {tab === 'licences' && (
        <div className="stack">
          <LicenceBanner standing={standing} />
          <LicenceApply />
        </div>
      )}
      {tab === 'lookup' && <ProductLookup />}
      {tab === 'email' && <EmailSettings address={s.address} signer={s.signer} />}
      {modals}
      {ret.modal}
    </DashFrame>
  )
}

function SellForm({ product, onSold }) {
  const s = useSession()
  const { run, busy } = useTx()
  const [open, setOpen] = useState(false)
  const [qty, setQty] = useState('')
  const max = Number(product.quantity)
  const n = Number(qty)
  const valid = n >= 1 && n <= max && Number.isInteger(n)
  const key = 'sell:' + product.id

  const sell = async e => {
    e.preventDefault()
    const call = n === max
      ? () => s.write.pt.markSold(product.id)
      : () => s.write.pt.sellQuantity(product.id, n)
    await run(key, call, {
      success: n === max ? `"${product.name}" fully sold (${n} units).` : `Sold ${n} of ${max} units from "${product.name}".`,
      onDone: () => { setQty(''); setOpen(false); onSold?.() },
    })
  }

  if (!open) return <Button size="sm" variant="success" onClick={() => { setOpen(true); setQty(String(max)) }}>Sell</Button>
  return (
    <form className="split-form" onSubmit={sell} style={{ marginTop: 8 }}>
      <Field label={`Sell units (max ${max})`}>
        <div className="row">
          <input className="input grow" type="number" min={1} max={max} value={qty} onChange={e => setQty(e.target.value)} autoFocus style={{ width: 90 }} />
          <Button size="sm" variant="success" disabled={!valid} loading={busy === key}>Sell {n === max ? 'all' : n || '...'}</Button>
          <Button size="sm" variant="ghost" type="button" onClick={() => setOpen(false)}>Cancel</Button>
        </div>
      </Field>
    </form>
  )
}

function StoreList({ inv, inStore, returning, search, audits, dismissAudit, buttons, verify, ret, cancel, busy, address, reloadAll }) {
  const d = useDirectory()
  const s = useSession()
  if (inv.loading) return <Loading />
  if (inv.error) return <Alert type="error">{inv.error}</Alert>
  const allStore = [...inStore, ...returning]
  const filtered = search.trim()
    ? allStore.filter(p => p.name.toLowerCase().includes(search.toLowerCase()) || (p.batchNumber || '').toLowerCase().includes(search.toLowerCase()))
    : allStore
  if (!filtered.length) return <Empty icon="🏪" title={allStore.length ? 'No matches' : 'No products in store'}>{allStore.length ? 'Try a different search.' : 'Accepted shipments appear here.'}</Empty>
  const allProducts = inv.data || []
  const distributorOf = p => {
    if (p.last) return p.last.kind === KIND.SHIP ? p.last.from : p.last.to
    if (p.parent) {
      const parent = allProducts.find(x => String(x.id) === String(p.parent))
      if (parent) return distributorOf(parent)
    }
    return p.manufacturer
  }
  return groupBy(filtered, distributorOf).map(([k, items]) => {
    const dt = distributorOf(items[0])
    return (
      <GroupBox key={k} address={dt} title="Distributor" count={items.length} extra={<PairPill issuer={dt} holder={address} />}>
        {groupBy(items, p => p.manufacturer).map(([mk, sub]) => {
          const mf = sub[0].manufacturer
          const who = d.get(mf)
          const storeCount = sub.filter(p => p.status === 2).length
          const back = sub.filter(p => p.status === 1).length
          return (
            <div className="subgroup" key={mk}>
              <div className="subgroup-head">
                <Entity address={mf} name={who?.company} role={who?.role} size={26}
                  sub={['Manufacturer', storeCount && `${storeCount} in store`, back && `${back} being returned`].filter(Boolean).join(' · ')} />
                <span className="tab-count">{sub.length}</span>
              </div>
              {sub.map(p => {
                const a = audits[p.id]
                return (
                  <ProductItem key={p.id} p={p}
                    actions={<>
                      {buttons(p)}
                      {(p.status === 0 || p.status === 2) && <Button size="sm" loading={a === 'loading'} onClick={() => verify(p)}>🔍 Verify chain</Button>}
                      {(p.status === 0 || p.status === 2) && <SellForm product={p} onSold={reloadAll} />}
                      {(p.status === 0 || p.status === 2) && ret.button(p)}
                      {p.status === 1 && <Button variant="danger" size="sm" disabled={!!busy} loading={busy === 'cancel:' + p.id} onClick={() => cancel(p)}>Cancel return</Button>}
                    </>}
                    foot={<>
                      {a && a !== 'loading' && <div style={{ position: 'relative' }}>
                        <button className="icon-btn" style={{ position: 'absolute', top: 0, right: 0, zIndex: 1 }} onClick={() => dismissAudit(p.id)} aria-label="Dismiss">✕</button>
                        <AuditVerdict audit={a} compact />
                      </div>}
                      {(p.status === 0 || p.status === 2) && Number(p.quantity) >= 1 && p.packagingLevel !== 'Unit' && <SplitForm product={p} onSplit={reloadAll} />}
                    </>}
                  />
                )
              })}
            </div>
          )
        })}
      </GroupBox>
    )
  })
}
