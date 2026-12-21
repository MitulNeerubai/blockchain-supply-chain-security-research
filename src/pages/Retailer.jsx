import { useState } from 'react'
import { reader } from '../lib/chain'
import { useLoad, useSession } from '../lib/app'
import { Tabs } from '../components/ui'
import { PageHead } from '../components/Layout'
import { LicenceApply, LicenceBanner, LicenceStrip, useStanding } from '../components/Licences'
import { EmailSettings } from '../components/EmailSettings'
import DashFrame from '../components/DashFrame'
import { V2SellPanel, V2SoldPanel } from '../components/V2Sell'
import { V2IncomingPanel } from '../components/V2Transfer'

function usePendingIncomingCount(address) {
  return useLoad(async () => {
    const [transferIds, returnIds] = await Promise.all([
      reader().ptv2.getPendingTransferIds(),
      reader().ptv2.getPendingReturnIds(),
    ])
    let count = 0
    if (transferIds.length) {
      const checks = await Promise.all(transferIds.map(async id => {
        const pt = await reader().ptv2.getPendingTransfer(id)
        return pt.to.toLowerCase() === address.toLowerCase()
      }))
      count += checks.filter(Boolean).length
    }
    if (returnIds.length) {
      const checks = await Promise.all(returnIds.map(async id => {
        const req = await reader().ptv2.getPendingReturn(id)
        return req.to.toLowerCase() === address.toLowerCase()
      }))
      count += checks.filter(Boolean).length
    }
    return count
  }, [address])
}

function FilterChips({ value, onChange, filters }) {
  return (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 12 }}>
      {filters.map(f => {
        const active = value === f.id
        const hasAlert = f.alert && f.count > 0
        return (
          <button key={f.id} onClick={() => onChange(f.id)} style={{
            padding: '4px 12px', borderRadius: 16, border: '1px solid var(--border)', cursor: 'pointer',
            fontSize: 13, fontWeight: 500,
            background: active ? 'var(--text)' : 'transparent',
            color: active ? 'var(--bg)' : 'var(--text)',
            display: 'inline-flex', alignItems: 'center', gap: 6,
          }}>
            {f.label}{f.count != null && !hasAlert ? ` (${f.count})` : ''}
            {hasAlert && <span style={{ background: active ? 'var(--bg)' : 'var(--red, #ef4444)', color: active ? 'var(--text)' : '#fff', borderRadius: 999, padding: '0 6px', fontSize: 11, fontWeight: 700, minWidth: 18, textAlign: 'center' }}>{f.count}</span>}
          </button>
        )
      })}
    </div>
  )
}

export default function Retailer() {
  const s = useSession()
  const standing = useStanding()
  const pendingIncoming = usePendingIncomingCount(s.address)
  const inCount = pendingIncoming.data || 0
  const [tab, setTab] = useState('products')
  const [productFilter, setProductFilter] = useState('sell')
  const [sellCount, setSellCount] = useState(null)
  const [soldCount, setSoldCount] = useState(null)
  const [refreshKey, setRefreshKey] = useState(0)
  const facts = {
    loading: standing.loading,
    licensed: !!standing.data?.ok,
  }

  return (
    <DashFrame facts={facts} onGo={setTab}>
      <PageHead session={s} title={s.company} />
      <LicenceStrip standing={standing} />

      <Tabs value={tab} onChange={setTab} tabs={[
        { id: 'licences', label: 'Licences', icon: '🪪' },
        { id: 'products', label: 'Products', icon: '🛒', badge: inCount },
        { id: 'email', label: 'Notifications', icon: '📧' },
      ]} />

      {tab === 'products' && (
        <div className="stack">
          <FilterChips value={productFilter} onChange={setProductFilter} filters={[
            { id: 'incoming', label: 'Incoming', count: inCount, alert: true },
            { id: 'sell', label: 'Your products', count: sellCount },
            { id: 'sold', label: 'Sold', count: soldCount },
          ]} />
          <div style={{ display: productFilter === 'sell' ? undefined : 'none' }}><V2SellPanel onLoaded={setSellCount} refreshKey={refreshKey} /></div>
          <div style={{ display: productFilter === 'incoming' ? undefined : 'none' }}><V2IncomingPanel onAccepted={() => { pendingIncoming.reload(); setRefreshKey(k => k + 1) }} /></div>
          <div style={{ display: productFilter === 'sold' ? undefined : 'none' }}><V2SoldPanel onLoaded={setSoldCount} refreshKey={refreshKey} /></div>
        </div>
      )}
      {tab === 'licences' && (
        <div className="stack">
          <LicenceBanner standing={standing} />
          <LicenceApply />
        </div>
      )}
      {tab === 'email' && <EmailSettings address={s.address} signer={s.signer} />}
    </DashFrame>
  )
}
