import { useState, useEffect } from 'react'
import { loadRequestsFor, reader } from '../lib/chain'
import { useLoad, useSession } from '../lib/app'
import { Button, Stat, Tabs } from '../components/ui'
import { PageHead } from '../components/Layout'
import { LicenceApply, LicenceBanner, LicencePanel, LicenceStrip, useActiveLicensees, useStanding } from '../components/Licences'
import { EmailSettings } from '../components/EmailSettings'
import DashFrame from '../components/DashFrame'
import { V2PalletForm, V2PalletList } from '../components/V2PalletForm'
import { usePendingReturnCount } from '../components/V2Return'

export default function Manufacturer() {
  const s = useSession()
  const standing = useStanding()
  const partners = useActiveLicensees()
  const requests = useLoad(() => loadRequestsFor(s.address), [s.address])
  const [tab, setTab] = useState('products')
  const pendingReturns = usePendingReturnCount(s.address)
  const returnBadge = pendingReturns.data?.incoming || 0
  const [palletCount, setPalletCount] = useState(0)
  const [refreshKey, setRefreshKey] = useState(0)
  const refresh = () => setRefreshKey(k => k + 1)
  const [polledReturns, setPolledReturns] = useState(null)
  const hasNewReturns = polledReturns !== null && polledReturns > returnBadge

  useEffect(() => { setPolledReturns(null) }, [returnBadge])
  useEffect(() => {
    const addr = s.address.toLowerCase()
    const poll = async () => {
      try {
        const rIds = await reader().ptv2.getPendingReturnIds()
        if (!rIds.length) { setPolledReturns(0); return }
        const checks = await Promise.all(rIds.map(async id => {
          const r = await reader().ptv2.getPendingReturn(id)
          return r.to.toLowerCase() === addr
        }))
        setPolledReturns(checks.filter(Boolean).length)
      } catch {}
    }
    const iv = setInterval(poll, 30000)
    return () => clearInterval(iv)
  }, [s.address])

  function refreshAll() { pendingReturns.reload(); refresh(); setPolledReturns(null) }

  const facts = {
    loading: standing.loading || partners.loading,
    licensed: !!standing.data?.ok,
    partners: partners.data?.length || 0,
    products: palletCount > 0,
  }

  return (
    <DashFrame facts={facts} onGo={setTab}>
      <PageHead session={s} title={s.company} />
      <LicenceStrip standing={standing} />

      <div className="grid grid-stats" style={{ marginBottom: 20 }}>
        <Stat label="Pallets committed" value={palletCount} />
        <Stat label="Active distributors" value={partners.data?.length ?? '...'} />
      </div>

      <Tabs value={tab} onChange={setTab} tabs={[
        { id: 'licences', label: 'Licences', icon: '🪪', badge: requests.data?.length || 0 },
        { id: 'products', label: 'Products', icon: '📦', badge: returnBadge },
        { id: 'email', label: 'Notifications', icon: '📧' },
      ]} />

      {tab === 'products' && (
        <div className="stack">
          {hasNewReturns && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 14px', borderRadius: 8, background: 'rgba(59,130,246,0.08)', border: '1px solid #3b82f6' }}>
              <span style={{ fontSize: 14, fontWeight: 500 }}>New return requests available</span>
              <Button size="sm" onClick={refreshAll}>Refresh now</Button>
            </div>
          )}
          <V2PalletForm onCommitted={() => { setPalletCount(c => c + 1); refresh() }} />
          <V2PalletList address={s.address} onLoaded={setPalletCount} refreshKey={refreshKey} returnBadge={returnBadge} onRefresh={() => { refresh(); pendingReturns.reload() }} />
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
