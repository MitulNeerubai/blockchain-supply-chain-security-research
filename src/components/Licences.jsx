import { useMemo, useState } from 'react'
import { reader, loadIssuedBy, loadMyLicences, loadRequestsFor } from '../lib/chain'
import { useDirectory, useLoad, useNetwork, useSession, useTx } from '../lib/app'
import { DAY, ISSUER_OF, LICENSES, LICENSE_LABEL, ROLE_LABEL, daysLeft, fmtDate, nowSec, short, sameAddr } from '../lib/format'
import { Alert, Button, Card, CompanyLink, CredPill, Empty, Entity, Field, Loading, Pill } from './ui'

/** Loads whether the signed-in wallet may act (LG: rootGA licence, others: own live licence). */
export function useStanding() {
  const s = useSession()
  return useLoad(async () => {
    if (s.role === 'LocalGovt') {
      const { trust } = reader()
      const [ok, at] = await Promise.all([trust.isAuthorizedIssuer(s.address), trust.authorizedAt(s.address)])
      return { ok, kind: 'lg', since: Number(at) }
    }
    const lics = await loadMyLicences(s.address)
    const live = lics.filter(l => l.status === 'active')
    return { ok: live.length > 0, kind: 'cred', lics, lic: live[0] || lics[0] || null }
  }, [s.address, s.role])
}

/** Banner at the top of each dashboard explaining the wallet's licence. */
export function LicenceBanner({ standing }) {
  const s = useSession()
  const d = useDirectory()
  if (standing.loading) return <div className="card"><Loading>Checking your licence…</Loading></div>
  const st = standing.data

  if (st.kind === 'lg') {
    return (
      <div className={`card licence ${st.ok ? 'ok' : st.since ? 'bad' : 'wait'}`}>
        <div className="licence-icon">{st.ok ? '🏛️' : st.since ? '⛔' : '⏳'}</div>
        <div className="grow">
          <div className="row"><b>Local Government Licence</b><Pill tone={st.ok ? 'green' : st.since ? 'red' : 'amber'} dot>{st.ok ? 'Active' : st.since ? 'Revoked' : 'Pending approval'}</Pill></div>
          <div className="muted small" style={{ marginTop: 2 }}>
            {st.ok ? `Granted by the Root Governance Authority on ${fmtDate(st.since)}. You can license Manufacturers.`
              : st.since ? 'The Root Governance Authority revoked your licence. Manufacturers you licensed are suspended.'
              : 'Your registration is on-chain. The Root Governance Authority must grant your LG licence before you can license Manufacturers.'}
          </div>
        </div>
      </div>
    )
  }

  const lics = st.lics || []
  const issuerRole = ISSUER_OF[s.role]
  const licName = s.role === 'Manufacturer' ? 'Manufacturing License' : 'Trade License'
  if (!lics.length) {
    return (
      <div className="card licence wait">
        <div className="licence-icon">⏳</div>
        <div className="grow">
          <div className="row"><b>No licence yet</b><Pill tone="amber" dot>Waiting</Pill></div>
          <div className="muted small" style={{ marginTop: 2 }}>
            Ask a {ROLE_LABEL[issuerRole]} to issue your {licName}. They will find you by company name in their licensing tab (your wallet: <code>{short(s.address)}</code>).
          </div>
        </div>
      </div>
    )
  }
  const reasonOf = lic => ({
    active: `Valid until ${fmtDate(lic.expiresAt)} (${daysLeft(lic.expiresAt)} days left).`,
    suspended: `Suspended because ${d.name(lic.issuer)}'s own licence is no longer valid. It reactivates automatically if theirs is restored.`,
    revoked: `Revoked by ${d.name(lic.issuer)}${lic.revokedAt ? ` on ${fmtDate(lic.revokedAt)}` : ''}.`,
    expired: `Expired on ${fmtDate(lic.expiresAt)}. Ask ${d.name(lic.issuer)} to renew it.`,
  }[lic.status])
  const live = lics.filter(l => l.status === 'active').length
  const multi = s.role !== 'Manufacturer'
  return (
    <div className={`card licence ${live ? 'ok' : 'bad'}`} style={{ alignItems: 'flex-start' }}>
      <div className="licence-icon">{live ? '🪪' : '⛔'}</div>
      <div className="grow">
        <div className="row">
          <b>{multi ? `Your ${licName}s` : licName}</b>
          <Pill tone={live ? 'green' : 'red'} dot>{live ? `${live} active` : 'None active'}</Pill>
          {multi && <span className="faint small">One licence per {ROLE_LABEL[issuerRole]} you work with</span>}
        </div>
        <div className="lic-list">
          {lics.map(lic => (
            <div className="lic-row" key={lic.id}>
              <span className="grow">
                <b>From <CompanyLink address={lic.issuer}>{d.name(lic.issuer)}</CompanyLink></b>
                <span className="muted small"> - {reasonOf(lic)}</span>
              </span>
              <CredPill status={lic.status} />
            </div>
          ))}
        </div>
        {!live && <div className="muted small" style={{ marginTop: 6 }}>Until a {ROLE_LABEL[issuerRole]} gives you an active licence you cannot receive or ship products. You can always return products upstream.</div>}
      </div>
    </div>
  )
}

/** Compact one-line licence strip for the top of each dashboard. */
export function LicenceStrip({ standing }) {
  const s = useSession()
  const d = useDirectory()
  if (standing.loading) return null
  const st = standing.data

  if (st.kind === 'lg') {
    return (
      <div className="licence-strip" style={{ marginBottom: 16 }}>
        <span className={`licence-dot ${st.ok ? 'green' : 'red'}`} />
        <span>{st.ok ? 'Licensed by Root Governance Authority' : 'Licence revoked'}</span>
      </div>
    )
  }

  const lics = st.lics || []
  const live = lics.filter(l => l.status === 'active')
  if (!lics.length) {
    return (
      <div className="licence-strip" style={{ marginBottom: 16 }}>
        <span className="licence-dot amber" />
        <span>No licence yet - apply in the Licences tab</span>
      </div>
    )
  }
  return (
    <div className="licence-strip" style={{ marginBottom: 16 }}>
      <span className={`licence-dot ${live.length ? 'green' : 'red'}`} />
      <span>
        {live.length
          ? live.map(l => `Licensed by ${d.name(l.issuer)}`).join(', ')
          : `Licence ${lics[0].status} - check the Licences tab`}
      </span>
    </div>
  )
}

/** Licensees of the signed-in wallet that are currently active (for "ship to" dropdowns). */
export function useActiveLicensees() {
  const s = useSession()
  return useLoad(async () => {
    const issued = await loadIssuedBy(s.address)
    const seen = new Set()
    return issued.filter(c => c.status === 'active' && !seen.has(c.holder.toLowerCase()) && seen.add(c.holder.toLowerCase()))
  }, [s.address])
}

/**
 * Issuer side: companies that applied to you for a licence (pull/apply flow).
 * Approve issues the licence (with the panel's expiry); decline removes the request.
 */
function RequestsInbox({ onApproved }) {
  const s = useSession()
  const d = useDirectory()
  const { run, busy } = useTx()
  const reqs = useLoad(() => loadRequestsFor(s.address), [s.address])
  const list = reqs.data || []
  const [reqDays, setReqDays] = useState({})
  if (!reqs.loading && !list.length) return null

  const getDays = addr => reqDays[addr] || '365'
  const setDaysFor = (addr, v) => setReqDays(d => ({ ...d, [addr]: v }))

  const approve = addr => {
    const n = Number(getDays(addr))
    if (!(n >= 1 && n <= 3650)) return
    const expires = BigInt(nowSec() + n * DAY)
    return run('approve:' + addr, () => s.write.cred.issueCredential(addr, expires), {
      success: `${d.name(addr)} approved and licensed for ${n} days.`,
      onDone: async () => { await reqs.reload(); await onApproved?.() },
    })
  }
  const decline = addr => run('decline:' + addr, () => s.write.cred.declineRequest(addr), {
    success: `Declined ${d.name(addr)}'s request.`, onDone: reqs.reload,
  })

  return (
    <Card title="Licence requests" subtitle={`${list.length} compan${list.length === 1 ? 'y has' : 'ies have'} applied. Set the duration and approve.`}>
      {reqs.loading ? <Loading /> : (
        <div className="lic-list">
          {list.map(addr => {
            const who = d.get(addr)
            const n = Number(getDays(addr))
            return (
              <div className="lic-row" key={addr} style={{ flexWrap: 'wrap', gap: 8 }}>
                <Entity address={addr} name={who?.company} role={who?.role} size={28} />
                <div className="row" style={{ gap: 8 }}>
                  <input className="input" type="number" min="1" max="3650" value={getDays(addr)} onChange={e => setDaysFor(addr, e.target.value)} style={{ width: 80 }} />
                  <span className="faint small" style={{ whiteSpace: 'nowrap' }}>{n >= 1 ? `${n} days` : ''}</span>
                  <Button size="sm" loading={busy === 'approve:' + addr} disabled={!!busy || !(n >= 1 && n <= 3650)} onClick={() => approve(addr)}>Approve</Button>
                  <Button variant="ghost" size="sm" loading={busy === 'decline:' + addr} disabled={!!busy} onClick={() => decline(addr)}>Decline</Button>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </Card>
  )
}

/**
 * Issue / revoke licences to the next role down the chain.
 * LG → Manufacturers, Manufacturer → Distributors, Distributor → Retailers.
 */
export function LicencePanel({ standing, onChange }) {
  const s = useSession()
  const d = useDirectory()
  const net = useNetwork()
  const { run, busy } = useTx()
  const cfg = LICENSES[s.role]
  const targetLabel = ROLE_LABEL[cfg.target]
  const [holder, setHolder] = useState('')
  const [days, setDays] = useState('365')

  const issued = useLoad(() => loadIssuedBy(s.address), [s.address])
  // licensedBy for every registered company of the target role
  const candidates = useLoad(async () => {
    const { cred } = reader()
    const list = d.byRole(cfg.target).filter(x => x.active)
    const mine = await Promise.all(list.map(x => cred.isLicensedBy(x.address, s.address)))
    return list.map((x, i) => ({ ...x, mine: mine[i], others: net.held(x.address).filter(c => c.active && !sameAddr(c.issuer, s.address)) }))
  }, [d.dir, cfg.target, issued.data, net.creds])

  const available = useMemo(() => (candidates.data || []).filter(c => !c.mine), [candidates.data])
  const canIssue = standing.data?.ok

  async function issue(e) {
    e.preventDefault()
    const n = Number(days)
    if (!holder || !(n >= 1 && n <= 3650)) return
    const expires = BigInt(nowSec() + n * DAY)
    const company = d.name(holder)
    await run('issue', () => s.write.cred.issueCredential(holder, expires), {
      success: `${cfg.label} issued to ${company}.`,
      onDone: async () => { setHolder(''); await Promise.all([issued.reload(), candidates.reload()]); onChange?.() },
    })
  }

  async function revoke(c) {
    await run('revoke:' + c.id, () => s.write.cred.revokeCredential(c.id), {
      success: `Licence of ${d.name(c.holder)} revoked.`,
      onDone: async () => { await Promise.all([issued.reload(), candidates.reload()]); onChange?.() },
    })
  }

  const rows = issued.data || []
  const activeCount = rows.filter(r => r.status === 'active').length
  const [licSearch, setLicSearch] = useState('')
  const [extendId, setExtendId] = useState(null)
  const [extendDays, setExtendDays] = useState('365')

  async function extend(c) {
    const n = Number(extendDays)
    if (!(n >= 1 && n <= 3650)) return
    const company = d.name(c.holder)
    if (c.status === 'active') {
      const newExpiry = BigInt(Number(c.expiresAt) + n * DAY)
      await run('extend:' + c.id, () => s.write.cred.extendCredential(c.id, newExpiry), {
        success: `Licence for ${company} extended by ${n} days.`,
        onDone: async () => { setExtendId(null); await Promise.all([issued.reload(), candidates.reload()]); onChange?.() },
      })
    } else {
      const expires = BigInt(nowSec() + n * DAY)
      await run('reissue:' + c.holder, () => s.write.cred.issueCredential(c.holder, expires), {
        success: `Licence for ${company} renewed for ${n} days.`,
        onDone: async () => { setExtendId(null); await Promise.all([issued.reload(), candidates.reload()]); onChange?.() },
      })
    }
  }

  return (
    <div className="stack">
      <RequestsInbox onApproved={async () => { await Promise.all([issued.reload(), candidates.reload()]); onChange?.() }} />
      <Card title={`License a ${targetLabel}`} subtitle={`Issue a ${cfg.label}. Lists registered ${targetLabel}s that do not hold an active licence from you yet${s.role === 'LocalGovt' ? '' : ' (they may also work for others)'}.`}>
        {!canIssue && !standing.loading && (
          <div style={{ marginBottom: 14 }}>
            <Alert type="warning">You can issue licences once your own {s.role === 'LocalGovt' ? 'LG licence' : 'licence'} is active.</Alert>
          </div>
        )}
        <form className="form-inline" onSubmit={issue}>
          <Field
            label={targetLabel}
            hint={candidates.loading ? 'Loading companies…' : available.length ? `${available.length} ${targetLabel.toLowerCase()}${available.length === 1 ? '' : 's'} available` : undefined}
          >
            <select className="select" value={holder} onChange={e => setHolder(e.target.value)} disabled={!canIssue || !available.length}>
              <option value="">{available.length ? `Select a ${targetLabel.toLowerCase()}…` : `No ${targetLabel.toLowerCase()}s without a licence from you`}</option>
              {available.map(c => <option key={c.address} value={c.address}>{c.company} - {short(c.address)}{c.others.length ? ` (also works with ${c.others.length} other${c.others.length === 1 ? '' : 's'})` : ''}</option>)}
            </select>
          </Field>
          <Field label="Valid for (days)" hint={`Expires ${fmtDate(nowSec() + Number(days || 0) * DAY)}`}>
            <input className="input" type="number" min="1" max="3650" value={days} onChange={e => setDays(e.target.value)} disabled={!canIssue} />
          </Field>
          <div className="form-inline-btn">
            <Button type="submit" block loading={busy === 'issue'} disabled={!canIssue || !holder || !(Number(days) >= 1)}>
              🪪 Issue {cfg.label}
            </Button>
          </div>
        </form>

        {(candidates.data || []).some(c => c.others.length > 0) && (
          <div style={{ marginTop: 16 }}>
            <div className="field-label" style={{ marginBottom: 8 }}>Also licensed by others</div>
            <div className="row" style={{ gap: 18 }}>
              {candidates.data.filter(c => c.others.length > 0).map(c => (
                <Entity key={c.address} address={c.address} name={c.company} role={c.role} size={28} sub={`also with ${c.others.map(o => d.name(o.issuer)).join(', ')}`} />
              ))}
            </div>
          </div>
        )}
      </Card>

      <Card
        title={`${targetLabel}s you licensed`}
        subtitle={`${activeCount} active · ${rows.length} total`}
        bodyClass="tight"
        actions={<Button variant="ghost" size="sm" onClick={() => { issued.reload(); candidates.reload() }}>↻ Refresh</Button>}
      >
        {issued.loading ? <Loading /> : issued.error ? <div className="card-body"><Alert type="error">{issued.error}</Alert></div>
          : !rows.length ? <Empty icon="🪪" title="No licences issued yet">Licences you issue will appear here.</Empty>
          : (
            <>
            {rows.length > 0 && <div style={{ padding: '0 16px 8px' }}><input className="input" placeholder="Search by company name..." value={licSearch} onChange={e => setLicSearch(e.target.value)} /></div>}
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Company</th><th>Licence</th><th>Issued</th><th>Expires</th><th>Status</th><th /></tr></thead>
                <tbody>
                  {rows.filter(c => { if (!licSearch.trim()) return true; const who = d.get(c.holder); return (who?.company || '').toLowerCase().includes(licSearch.toLowerCase()) }).map(c => {
                    const who = d.get(c.holder)
                    return (
                      <tr key={c.id}>
                        <td><Entity address={c.holder} name={who?.company} role={who?.role} /></td>
                        <td className="nowrap">{LICENSE_LABEL[c.type] || c.type}</td>
                        <td className="nowrap">{fmtDate(c.issuedAt)}</td>
                        <td className="nowrap">{fmtDate(c.expiresAt)}</td>
                        <td><CredPill status={c.status} /></td>
                        <td style={{ textAlign: 'right' }}>
                          <div className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
                            {(c.status === 'active' || c.status === 'expired') && (
                              <Button size="sm" disabled={!!busy} onClick={() => { setExtendId(extendId === c.id ? null : c.id); setExtendDays('365') }}>
                                {c.status === 'expired' ? 'Renew' : 'Extend'}
                              </Button>
                            )}
                            {!c.revoked && (
                              <Button variant="danger" size="sm" loading={busy === 'revoke:' + c.id} disabled={!!busy} onClick={() => revoke(c)}>Revoke</Button>
                            )}
                          </div>
                          {extendId === c.id && (
                            <div className="row" style={{ gap: 6, marginTop: 6, justifyContent: 'flex-end' }}>
                              <input className="input" type="number" min="1" max="3650" value={extendDays} onChange={e => setExtendDays(e.target.value)} style={{ width: 80 }} />
                              <span className="faint small">days</span>
                              <Button size="sm" loading={busy === 'extend:' + c.id || busy === 'reissue:' + c.holder} disabled={!!busy || !(Number(extendDays) >= 1)} onClick={() => extend(c)}>Confirm</Button>
                              <Button variant="ghost" size="sm" disabled={!!busy} onClick={() => setExtendId(null)}>Cancel</Button>
                            </div>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            </>
          )}
      </Card>
    </div>
  )
}

/**
 * Holder side: apply to a prospective issuer for a licence (pull/apply flow).
 * Manufacturer → Local Governments, Distributor → Manufacturers, Retailer → Distributors.
 * Renders nothing for Local Governments (they are licensed by the Root Authority).
 */
export function LicenceApply() {
  const s = useSession()
  const d = useDirectory()
  const net = useNetwork()
  const { run, busy } = useTx()
  const issuerRole = ISSUER_OF[s.role]
  const licName = s.role === 'Manufacturer' ? 'Manufacturing License' : 'Trade License'

  const data = useLoad(async () => {
    if (!issuerRole) return []
    const { cred } = reader()
    const list = d.byRole(issuerRole).filter(x => x.active)
    const [lic, req] = await Promise.all([
      Promise.all(list.map(x => cred.isLicensedBy(s.address, x.address))),
      Promise.all(list.map(x => cred.hasRequested(x.address, s.address))),
    ])
    return list.map((x, i) => ({ ...x, licensed: lic[i], requested: req[i] }))
  }, [d.dir, s.address, s.role, net.creds])

  if (!issuerRole) return null
  const rows = (data.data || []).filter(x => !x.licensed)   // only ones that have not licensed me yet
  if (!data.loading && !rows.length) return null

  const apply = x => run('apply:' + x.address, () => s.write.cred.requestLicence(x.address), {
    success: `Applied to ${x.company}. They will see your request in their dashboard.`, onDone: data.reload,
  })
  const withdraw = x => run('withdraw:' + x.address, () => s.write.cred.cancelRequest(x.address), {
    success: `Withdrew your application to ${x.company}.`, onDone: data.reload,
  })

  const pending = rows.filter(x => x.requested)
  const available = rows.filter(x => !x.requested)
  const [selected, setSelected] = useState('')

  return (
    <div className="apply-banner card">
      <div className="apply-banner-head">
        <span className="apply-banner-icon">🪪</span>
        <div className="grow">
          <b>Apply for a {licName}</b>
          <span className="muted small" style={{ marginLeft: 8 }}>Send a request to a {ROLE_LABEL[issuerRole]}</span>
        </div>
      </div>
      {data.loading ? <Loading>Loading…</Loading> : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {available.length > 0 && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <select className="select" style={{ flex: 1 }} value={selected} onChange={e => setSelected(e.target.value)}>
                <option value="">Select a {ROLE_LABEL[issuerRole].toLowerCase()}...</option>
                {available.map(x => <option key={x.address} value={x.address}>{x.company} ({short(x.address)})</option>)}
              </select>
              <Button size="sm" disabled={!selected || !!busy} loading={busy === 'apply:' + selected} onClick={() => { const x = available.find(r => r.address === selected); if (x) apply(x).then(() => setSelected('')) }}>Apply</Button>
            </div>
          )}
          {pending.map(x => (
            <div key={x.address} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 0', borderTop: '1px solid var(--border)' }}>
              <div className="row" style={{ gap: 8 }}>
                <Entity address={x.address} name={x.company} role={x.role} size={26} />
                <Pill tone="amber" dot>Applied</Pill>
              </div>
              <Button variant="ghost" size="sm" loading={busy === 'withdraw:' + x.address} disabled={!!busy} onClick={() => withdraw(x)}>Withdraw</Button>
            </div>
          ))}
          {!available.length && !pending.length && <p className="muted small">No {ROLE_LABEL[issuerRole].toLowerCase()}s available to apply to.</p>}
        </div>
      )}
    </div>
  )
}
