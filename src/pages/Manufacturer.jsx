import { useState } from 'react'
import { loadRequestsFor } from '../lib/chain'
import { useLoad, useSession } from '../lib/app'
import { SearchBar, Stat, Tabs } from '../components/ui'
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
  const [tab, setTab] = useState('licences')
  const pendingReturns = usePendingReturnCount(s.address)
  const returnBadge = pendingReturns.data?.incoming || 0
  const [palletCount, setPalletCount] = useState(0)
  const [refreshKey, setRefreshKey] = useState(0)
  const refresh = () => setRefreshKey(k => k + 1)
  const [search, setSearch] = useState('')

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
        { id: 'products', label: 'Products', icon: '📦' },
        { id: 'email', label: 'Notifications', icon: '📧' },
      ]} />

      {tab === 'products' && (
        <div className="stack">
          <V2PalletForm onCommitted={() => { setPalletCount(c => c + 1); refresh() }} />
          <SearchBar value={search} onChange={setSearch} placeholder="Search by product name, batch, or ID..." />
          <V2PalletList address={s.address} onLoaded={setPalletCount} refreshKey={refreshKey} returnBadge={returnBadge} onRefresh={refresh} search={search} />
        </div>
      )}

      {tab === 'licences' && (
        <div className="stack">
          <LicenceBanner standing={standing} />
          <LicenceApply />
          <SearchBar value={search} onChange={setSearch} placeholder="Search licences..." />
          <LicencePanel standing={standing} onChange={() => { partners.reload(); requests.reload() }} search={search} />
        </div>
      )}
      {tab === 'email' && <EmailSettings address={s.address} signer={s.signer} />}
    </DashFrame>
  )
}
