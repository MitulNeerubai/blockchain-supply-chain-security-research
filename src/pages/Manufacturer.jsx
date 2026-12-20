import { useState } from 'react'
import { loadRequestsFor } from '../lib/chain'
import { useLoad, useSession } from '../lib/app'
import { Alert, Button, Card, Stat, Tabs } from '../components/ui'
import { PageHead } from '../components/Layout'
import { LicenceApply, LicenceBanner, LicencePanel, LicenceStrip, useActiveLicensees, useStanding } from '../components/Licences'
import { EmailSettings } from '../components/EmailSettings'
import DashFrame from '../components/DashFrame'
import { V2PalletForm, V2PalletList } from '../components/V2PalletForm'
import { V2RecallPanel, usePendingReturnCount } from '../components/V2Return'

export default function Manufacturer() {
  const s = useSession()
  const standing = useStanding()
  const partners = useActiveLicensees()
  const requests = useLoad(() => loadRequestsFor(s.address), [s.address])
  const [tab, setTab] = useState('licences')
  const pendingReturns = usePendingReturnCount(s.address)
  const returnBadge = pendingReturns.data?.incoming || 0
  const [palletCount, setPalletCount] = useState(0)
  const [refreshKey, setRefreshKey] = useState(0)
  const refresh = () => setRefreshKey(k => k + 1)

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
        { id: 'licences', label: 'Licences', icon: '🪪' },
        { id: 'products', label: 'Products', icon: '📦' },
        { id: 'partners', label: 'Distributors', icon: '🤝', count: partners.data?.length, badge: requests.data?.length || 0 },
        { id: 'returns', label: 'Returns / Recall', icon: '↩', badge: returnBadge },
        { id: 'email', label: 'Notifications', icon: '📧' },
      ]} />

      {tab === 'products' && (
        <div className="stack">
          <V2PalletForm onCommitted={() => { setPalletCount(c => c + 1); refresh() }} />
          <Card title="Your pallets" actions={<Button variant="ghost" size="sm" onClick={refresh}>Refresh</Button>}>
            <V2PalletList address={s.address} onLoaded={setPalletCount} refreshKey={refreshKey} />
          </Card>
        </div>
      )}

      {tab === 'returns' && <V2RecallPanel />}

      {tab === 'licences' && (
        <div className="stack">
          <LicenceBanner standing={standing} />
          <LicenceApply />
        </div>
      )}
      {tab === 'partners' && <LicencePanel standing={standing} onChange={() => { partners.reload(); requests.reload() }} />}
      {tab === 'email' && <EmailSettings address={s.address} signer={s.signer} />}
    </DashFrame>
  )
}
