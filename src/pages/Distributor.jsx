import { useState } from 'react'
import { loadRequestsFor } from '../lib/chain'
import { useLoad, useSession } from '../lib/app'
import { Tabs } from '../components/ui'
import { PageHead } from '../components/Layout'
import { LicenceApply, LicenceBanner, LicencePanel, LicenceStrip, useActiveLicensees, useStanding } from '../components/Licences'
import { EmailSettings } from '../components/EmailSettings'
import DashFrame from '../components/DashFrame'
import { V2TransferPanel, V2IncomingPanel } from '../components/V2Transfer'
import { V2ReturnPanel } from '../components/V2Return'

export default function Distributor() {
  const s = useSession()
  const standing = useStanding()
  const partners = useActiveLicensees()
  const requests = useLoad(() => loadRequestsFor(s.address), [s.address])
  const [tab, setTab] = useState('ship')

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
        { id: 'ship', label: 'Ship', icon: '🚚' },
        { id: 'incoming', label: 'Incoming', icon: '📥' },
        { id: 'returns', label: 'Returns', icon: '↩' },
        { id: 'partners', label: 'Retailers', icon: '🏪', count: partners.data?.length, badge: requests.data?.length || 0 },
        { id: 'licences', label: 'Licences', icon: '🪪' },
        { id: 'email', label: 'Notifications', icon: '📧' },
      ]} />

      {tab === 'ship' && <V2TransferPanel />}
      {tab === 'incoming' && <V2IncomingPanel />}
      {tab === 'returns' && <V2ReturnPanel />}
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
