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

export default function Retailer() {
  const s = useSession()
  const standing = useStanding()
  const pendingIncoming = usePendingIncomingCount(s.address)
  const inCount = pendingIncoming.data || 0
  const pendingReturns = usePendingReturnCount(s.address)
  const returnBadge = (pendingReturns.data?.incoming || 0) + (pendingReturns.data?.outgoing || 0)
  const [tab, setTab] = useState('licences')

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
        { id: 'incoming', label: 'Incoming', icon: '📥', badge: inCount },
        { id: 'sell', label: 'Products', icon: '🛒' },
        { id: 'sold', label: 'Sold', icon: '✅' },
        { id: 'returns', label: 'Returns', icon: '↩', badge: returnBadge },
        { id: 'email', label: 'Notifications', icon: '📧' },
      ]} />

      {tab === 'incoming' && <V2IncomingPanel onAccepted={() => pendingIncoming.reload()} />}
      {tab === 'sell' && <V2SellPanel />}
      {tab === 'sold' && <V2SoldPanel />}
      {tab === 'returns' && <V2ReturnPanel />}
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
