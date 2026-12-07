import { useMemo, useState } from 'react'
import { loadAllProducts } from '../lib/chain'
import { go, useDirectory, useLoad } from '../lib/app'
import { fmtDate, shortId } from '../lib/format'
import { Alert, Card, Empty, Loading } from '../components/ui'
import { StatusPill, locationOf } from '../components/Products'

export const useAllProducts = () => useLoad(loadAllProducts, [])

export default function AllProducts() {
  const d = useDirectory()
  const all = useAllProducts()
  const [q, setQ] = useState('')

  const list = useMemo(() => all.data || [], [all.data])

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase()
    if (!term) return list.filter(p => p.status !== 3)
    return list.filter(p =>
      p.status !== 3 && (
        p.id === term.replace('#', '') ||
        p.name.toLowerCase().includes(term) ||
        (p.batchNumber || '').toLowerCase().includes(term) ||
        d.name(p.manufacturer).toLowerCase().includes(term)))
  }, [list, q, d])

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Products</h1>
          <p className="page-sub">{all.data ? `${list.filter(p => p.status !== 3).length} products tracked on the blockchain` : 'Loading...'}</p>
        </div>
      </div>

      <Card>
        <div style={{ marginBottom: filtered.length ? 0 : undefined }}>
          <input className="input" placeholder="Filter by name, batch, ID, or manufacturer..." value={q} onChange={e => setQ(e.target.value)} />
        </div>
      </Card>

      <div style={{ marginTop: 16 }}>
        {all.loading && <div className="card"><Loading>Loading products from the blockchain...</Loading></div>}
        {all.error && <Alert type="error">{all.error}</Alert>}

        {!all.loading && filtered.length > 0 && (
          <Card bodyClass="tight">
            <div className="table-wrap">
              <table className="table clickable">
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Product</th>
                    <th>Manufacturer</th>
                    <th>Location</th>
                    <th>Status</th>
                    <th>Created</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map(p => (
                    <tr key={p.id} onClick={() => go('/product/' + p.id)} title="View product details">
                      <td className="pid">{shortId(p.id)}</td>
                      <td>
                        <a href={`#/product/${p.id}`} className="strong" onClick={e => e.stopPropagation()}>{p.name}</a>
                        <div className="faint small">Batch {p.batchNumber || '-'} · Qty {p.quantity}</div>
                      </td>
                      <td className="small">{d.name(p.manufacturer)}</td>
                      <td className="small">{locationOf(p, null, d.name)}</td>
                      <td><StatusPill status={p.status} /></td>
                      <td className="nowrap small">{fmtDate(p.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        )}

        {!all.loading && !all.error && filtered.length === 0 && (
          <Empty icon="📦" title={q ? 'No matching products' : 'No products yet'}>
            {q ? 'Try a different search term.' : 'Products will appear here once manufacturers create them.'}
          </Empty>
        )}
      </div>
    </div>
  )
}
