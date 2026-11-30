import { useSession } from '../lib/app'
import { TrustPath } from './Network'

export default function DashFrame({ facts, onGo, children }) {
  const s = useSession()
  return (
    <div className="page">
      <section className="gs-strip" style={{ marginBottom: 16 }}>
        <div className="gs-strip-detail" style={{ padding: '12px 16px' }}>
          <div className="gs-trust">
            <div className="field-label" style={{ marginBottom: 8 }}>Your place in the trust chain</div>
            <TrustPath address={s.address} />
          </div>
        </div>
      </section>
      {children}
    </div>
  )
}
