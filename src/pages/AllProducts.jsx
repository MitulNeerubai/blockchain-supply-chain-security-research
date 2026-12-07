import { useMemo, useState } from 'react'
import { loadAllProducts, loadProduct, loadAuditWithLineage } from '../lib/chain'
import { go, useDirectory, useLoad } from '../lib/app'
import { STATUS, errMsg, fmtDate, shortId } from '../lib/format'
import { Alert, Button, Card, CompanyLink, Empty, Loading } from '../components/ui'
import { StatusPill, locationOf } from '../components/Products'
import { FilterChips } from '../components/ProductList'
import { ScanButton } from '../components/QRScanner'

export const useAllProducts = () => useLoad(loadAllProducts, [])

/** Compact product table, used by the Products page. */
export function ProductTable({ rows }) {
  const d = useDirectory()
  return (
    <div className="table-wrap">
      <table className="table clickable">
        <thead><tr><th>#</th><th>Product</th><th>Manufacturer</th><th>Where it is now</th><th>Status</th><th>Created</th></tr></thead>
        <tbody>
          {rows.map(p => (
            <tr key={p.id} onClick={() => go('/product/' + p.id)} title="Open product page">
              <td className="pid">{shortId(p.id)}</td>
              <td>
                <a href={`#/product/${p.id}`} className="strong" onClick={e => e.stopPropagation()}>{p.name}</a>
                <div className="faint small">
                  Batch {p.batchNumber || '-'} · Qty {p.quantity}
                </div>
                {p.last?.note && p.last.note !== 'Cancelled by sender' && <div className="small note-inline">"{p.last.note}"</div>}
              </td>
              <td onClick={e => e.stopPropagation()}><CompanyLink address={p.manufacturer}>{d.name(p.manufacturer)}</CompanyLink></td>
              <td className="small">{locationOf(p, null, d.name)}</td>
              <td><StatusPill status={p.status} /></td>
              <td className="nowrap small">{fmtDate(p.createdAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export default function AllProducts() {
  const d = useDirectory()
  const all = useAllProducts()
  const [q, setQ] = useState('')
  const [searched, setSearched] = useState(false)
  const [result, setResult] = useState(null)
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState('')

  const list = useMemo(() => all.data || [], [all.data])

  const matches = useMemo(() => {
    const term = q.trim().toLowerCase()
    if (!term) return []
    return list.filter(p =>
      p.id === term.replace('#', '') ||
      p.name.toLowerCase().includes(term) ||
      (p.batchNumber || '').toLowerCase().includes(term) ||
      d.name(p.manufacturer).toLowerCase().includes(term))
  }, [list, q, d])

  async function search(e) {
    e.preventDefault()
    const term = q.trim().replace(/^#/, '')
    if (!term) return
    setSearched(true)
    setErr('')
    setResult(null)

    if (/^\d+$/.test(term) && term !== '0') {
      setLoading(true)
      try {
        const [product, auditResult] = await Promise.all([loadProduct(term), loadAuditWithLineage(term)])
        setResult({ product, audit: auditResult.audit, inheritedFrom: auditResult.inheritedFrom })
        setLoading(false)
      } catch (e2) {
        setLoading(false)
        if (/not found/i.test(errMsg(e2))) {
          setErr('')
        } else {
          setErr(errMsg(e2))
        }
      }
    }
  }

  const showResults = searched && q.trim()

  return (
    <div className="page home">
      <section className={`products-search-hero${showResults ? ' compact' : ''}`}>
        {!showResults && <h1 className="hero-title">Find a product</h1>}
        {!showResults && <p className="hero-sub">Search by product name, batch number, ID, or manufacturer. No account needed.</p>}

        <form className="home-verify" onSubmit={search} noValidate>
          <input className="input home-input" autoFocus aria-label="Search products"
            placeholder="Search product name, batch, or ID..."
            value={q} onChange={e => { setQ(e.target.value); if (!e.target.value.trim()) { setSearched(false); setResult(null); setErr('') } }} />
          <Button type="submit" size={showResults ? 'md' : 'lg'} loading={loading}>Search</Button>
          <ScanButton size={showResults ? 'md' : 'lg'} label="Scan" />
        </form>
        {!showResults && <p className="faint small home-note">Or scan a QR code on the product packaging to verify it instantly.</p>}
      </section>

      {showResults && (
        <div className="stack" style={{ width: '100%', maxWidth: 720, marginTop: 16 }}>
          {loading && <div className="card"><Loading>Searching the blockchain...</Loading></div>}
          {err && <Alert type="error">{err}</Alert>}

          {result && (
            <div className={`card verdict ${result.audit.verified ? 'ok' : 'warn'}`} style={{ cursor: 'pointer' }} onClick={() => go('/product/' + result.product.id)}>
              <div className="verdict-icon">{result.audit.verified ? '✓' : '?'}</div>
              <div className="verdict-title">{result.product.name}</div>
              <p className="muted" style={{ marginTop: 4 }}>
                {result.audit.verified ? 'Verified - chain of custody confirmed' : 'Could not fully verify'}
                {' · '}Product #{shortId(result.product.id)}
              </p>
              <p className="small muted" style={{ marginTop: 2 }}>Click to view full details</p>
            </div>
          )}

          {matches.length > 0 && (
            <Card title={`${matches.length} product${matches.length > 1 ? 's' : ''} found`}>
              <div className="stack" style={{ gap: 0 }}>
                {matches.slice(0, 20).map(p => (
                  <a key={p.id} href={`#/product/${p.id}`} className="search-result-row">
                    <div className="search-result-name">
                      <span className="strong">{p.name}</span>
                      <StatusPill status={p.status} />
                    </div>
                    <div className="search-result-meta">
                      #{shortId(p.id)} · {d.name(p.manufacturer)} · Batch {p.batchNumber || '-'} · Qty {p.quantity}
                    </div>
                  </a>
                ))}
                {matches.length > 20 && <p className="muted small" style={{ padding: '10px 16px' }}>{matches.length - 20} more results - refine your search.</p>}
              </div>
            </Card>
          )}

          {!loading && !err && !result && matches.length === 0 && (
            <Empty icon="🔍" title="No products found">Try a different name, batch number, or product ID.</Empty>
          )}
        </div>
      )}
    </div>
  )
}
