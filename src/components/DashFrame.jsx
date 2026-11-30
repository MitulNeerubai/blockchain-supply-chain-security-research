import { useSession } from '../lib/app'
import { TrustPath } from './Network'
import { ROLE_GUIDE } from '../lib/guide'

export default function DashFrame({ facts, onGo, children }) {
  const s = useSession()
  const guide = ROLE_GUIDE[s.role]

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

      {guide && (
        <section className="gs-strip" style={{ marginBottom: 16 }}>
          <div className="gs-strip-detail" style={{ padding: '12px 16px' }}>
            <div className="field-label" style={{ marginBottom: 8 }}>How it works</div>
            <p className="muted small" style={{ margin: '0 0 10px' }}>{guide.intro}</p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {guide.steps.map(step => (
                <div key={step.id} style={{ borderLeft: '3px solid var(--border, #ddd)', paddingLeft: 12 }}>
                  <div style={{ fontWeight: 600, marginBottom: 2 }}>{step.title}</div>
                  <p className="muted small" style={{ margin: 0 }}>{step.do}</p>
                  <p className="faint small" style={{ margin: '4px 0 0', fontStyle: 'italic' }}>{step.happens}</p>
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      {children}
    </div>
  )
}
