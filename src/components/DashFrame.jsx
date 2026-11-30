import { useState } from 'react'
import { useSession } from '../lib/app'
import { TrustPath } from './Network'
import { ROLE_GUIDE } from '../lib/guide'
import { Modal } from './ui'

export default function DashFrame({ facts, onGo, children }) {
  const s = useSession()
  const guide = ROLE_GUIDE[s.role]
  const k = `sc_gsbar_${(s.address || '').toLowerCase()}`
  const [open, setOpen] = useState(() => { try { return localStorage.getItem(k) === 'open' } catch { return false } })
  const toggle = () => setOpen(v => { try { localStorage.setItem(k, v ? 'closed' : 'open') } catch {} return !v })
  const [showHelp, setShowHelp] = useState(false)

  return (
    <div className="page">
      <section className="gs-strip" style={{ marginBottom: 16 }}>
        <div className="gs-strip-main">
          <div className="gs-strip-left" style={{ flex: 1 }}>
            <span className="gs-strip-label">How it works</span>
          </div>
          <div className="gs-strip-actions">
            {guide && <button className="icon-btn gs-help" title="Full guide" onClick={() => setShowHelp(true)}>?</button>}
            {guide && <button className="icon-btn" onClick={toggle} title={open ? 'Collapse' : 'Expand'}>{open ? '▴' : '▾'}</button>}
          </div>
        </div>

        {open && guide && (
          <div className="gs-strip-detail" style={{ padding: '12px 16px' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {guide.steps.map(step => (
                <div key={step.id} style={{ borderLeft: '3px solid var(--border, #ddd)', paddingLeft: 12 }}>
                  <div style={{ fontWeight: 600, marginBottom: 2 }}>{step.title}</div>
                  <p className="muted small" style={{ margin: 0 }}>{step.do}</p>
                </div>
              ))}
            </div>
          </div>
        )}

        {open && (
          <div className="gs-strip-detail" style={{ padding: '12px 16px', borderTop: guide ? '1px solid var(--border, #ddd)' : 'none' }}>
            <div className="gs-trust">
              <div className="field-label" style={{ marginBottom: 8 }}>Your place in the trust chain</div>
              <TrustPath address={s.address} />
            </div>
          </div>
        )}
      </section>

      {showHelp && guide && (
        <Modal title="Full guide" onClose={() => setShowHelp(false)} width={620}>
          <div className="stack">
            <p className="muted">{guide.intro}</p>
            {guide.steps.map(step => (
              <div key={step.id} style={{ borderLeft: '3px solid var(--border, #ddd)', paddingLeft: 12, marginBottom: 8 }}>
                <div style={{ fontWeight: 600, marginBottom: 2 }}>{step.title}{step.optional ? <span className="faint small"> - optional</span> : ''}</div>
                <div className="small"><b>What you do:</b> {step.do}</div>
                <div className="faint small"><b>What happens on-chain:</b> {step.happens}</div>
              </div>
            ))}
            <p className="faint small">The full public guide is under <a href="#/guide">How it works</a>.</p>
          </div>
        </Modal>
      )}

      {children}
    </div>
  )
}
