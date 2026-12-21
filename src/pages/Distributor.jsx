import { useState } from 'react'
import { loadRequestsFor, reader } from '../lib/chain'
import { useLoad, useSession } from '../lib/app'
import { Tabs } from '../components/ui'
import { PageHead } from '../components/Layout'
import { LicenceApply, LicenceBanner, LicencePanel, LicenceStrip, useActiveLicensees, useStanding } from '../components/Licences'
import { EmailSettings } from '../components/EmailSettings'
import DashFrame from '../components/DashFrame'
import { V2TransferPanel, V2IncomingPanel } from '../components/V2Transfer'
import { V2ReturnPanel, usePendingReturnCount } from '../components/V2Return'

function usePendingIncomingCount(address) {
  return useLoad(async () => {
    const ids = await reader().ptv2.getPendingTransferIds()
    if (!ids.length) return 0
    const checks = await Promise.all(ids.map(async id => {
      const pt = await reader().ptv2.getPendingTransfer(id)
      return pt.to.toLowerCase() === address.toLowerCase()
    }))
    return checks.filter(Boolean).length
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

export default function Distributor() {
  const s = useSession()
  const standing = useStanding()
  const partners = useActiveLicensees()
  const requests = useLoad(() => loadRequestsFor(s.address), [s.address])
  const pendingIncoming = usePendingIncomingCount(s.address)
  const inCount = pendingIncoming.data || 0
  const pendingReturns = usePendingReturnCount(s.address)
  const returnBadge = (pendingReturns.data?.incoming || 0) + (pendingReturns.data?.outgoing || 0)
  const [tab, setTab] = useState('licences')
  const [productFilter, setProductFilter] = useState('pallets')
  const [palletCount, setPalletCount] = useState(null)

  const facts = {
    loading: standing.loading || partners.loading,
    licensed: !!standing.data?.ok,
    partners: partners.data?.length || 0,
  }

  return (
    <DashFrame facts={facts} onGo={setTab}>
      <PageHead session={s} title={s.company} />
      <LicenceStrip standing={standing} />

      <Tabs value={tab} onChange={setTab} tabs={[
        { id: 'licences', label: 'Licences', icon: '🪪', badge: requests.data?.length || 0 },
        { id: 'products', label: 'Products', icon: '📦' },
        { id: 'email', label: 'Notifications', icon: '📧' },
      ]} />

      {tab === 'products' && (
        <div className="stack">
          <FilterChips value={productFilter} onChange={setProductFilter} filters={[
            { id: 'pallets', label: 'Your pallets', count: palletCount },
            { id: 'incoming', label: 'Incoming', count: inCount, alert: true },
            { id: 'returns', label: 'Returns', count: returnBadge, alert: true },
          ]} />
          {productFilter === 'pallets' && <V2TransferPanel onLoaded={setPalletCount} />}
          {productFilter === 'incoming' && <V2IncomingPanel onAccepted={() => { pendingIncoming.reload() }} />}
          {productFilter === 'returns' && <V2ReturnPanel />}
        </div>
      )}
      {tab === 'licences' && (
        <div className="stack">
          <LicenceBanner standing={standing} />
          <LicenceApply />
          <LicencePanel standing={standing} onChange={() => { partners.reload(); requests.reload() }} />
        </div>
      )}
      {tab === 'email' && <EmailSettings address={s.address} signer={s.signer} />}
    </DashFrame>
  )
}
