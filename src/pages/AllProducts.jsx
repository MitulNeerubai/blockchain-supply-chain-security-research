import { useMemo, useState } from 'react'
import { ethers } from 'ethers'
import { reader } from '../lib/chain'
import { useDirectory, useLoad } from '../lib/app'
import { fmtDate, short } from '../lib/format'
import { Alert, Card, Empty, Loading } from '../components/ui'

function loadAllPallets() {
  const { ptv2 } = reader()
  if (!ptv2) return Promise.resolve([])
  return ptv2.getAllPalletIds().then(async ids => {
    if (!ids.length) return []
    const rows = await Promise.all(ids.map(id => ptv2.getPallet(id)))
    return rows.filter(r => r.manufacturer !== ethers.ZeroAddress).map(p => ({
      palletId: p.palletId, productName: p.productName, batchNumber: p.batchNumber,
      manufacturer: p.manufacturer, numCases: Number(p.numCases), numBoxes: Number(p.numBoxes),
      numUnits: Number(p.numUnits), committedAt: Number(p.committedAt),
    }))
  })
}

export const useAllProducts = () => useLoad(loadAllPallets, [])

export default function AllProducts() {
  const d = useDirectory()
  const all = useAllProducts()
  const [q, setQ] = useState('')

  const list = useMemo(() => all.data || [], [all.data])

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase()
    if (!term) return list
    return list.filter(p =>
      p.productName.toLowerCase().includes(term) ||
      (p.batchNumber || '').toLowerCase().includes(term) ||
      d.name(p.manufacturer).toLowerCase().includes(term) ||
      p.palletId.toLowerCase().includes(term))
  }, [list, q, d])

  const totalUnits = list.reduce((sum, p) => sum + p.numUnits, 0)

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Products</h1>
          <p className="page-sub">{all.data ? `${list.length} pallets (${totalUnits} units) tracked on the blockchain` : 'Loading...'}</p>
        </div>
      </div>

      <Card>
        <div style={{ marginBottom: filtered.length ? 0 : undefined }}>
          <input className="input" placeholder="Filter by name, batch, or manufacturer..." value={q} onChange={e => setQ(e.target.value)} />
        </div>
      </Card>

      <div style={{ marginTop: 16 }}>
        {all.loading && <div className="card"><Loading>Loading pallets from the blockchain...</Loading></div>}
        {all.error && <Alert type="error">{all.error}</Alert>}

        {!all.loading && filtered.length > 0 && (
          <Card bodyClass="tight">
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Pallet</th>
                    <th>Product</th>
                    <th>Manufacturer</th>
                    <th>Structure</th>
                    <th>Committed</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map(p => (
                    <tr key={p.palletId}>
                      <td className="pid" style={{ fontFamily: 'monospace', fontSize: 11 }}>{short(p.palletId)}</td>
                      <td>
                        <span className="strong">{p.productName}</span>
                        <div className="faint small">Batch {p.batchNumber || '-'}</div>
                      </td>
                      <td className="small">{d.name(p.manufacturer)}</td>
                      <td className="small nowrap">{p.numCases}C / {p.numBoxes}B / {p.numUnits}U</td>
                      <td className="nowrap small">{fmtDate(p.committedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        )}

        {!all.loading && !all.error && filtered.length === 0 && (
          <Empty icon="📦" title={q ? 'No matching pallets' : 'No pallets yet'}>
            {q ? 'Try a different search term.' : 'Pallets will appear here once manufacturers commit them.'}
          </Empty>
        )}
      </div>
    </div>
  )
}
