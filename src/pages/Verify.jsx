import { useEffect, useState } from 'react'
import { ethers } from 'ethers'
import { EXPLORER, CHAIN_NAME, loadAuditWithLineage, loadProduct, loadProductLineage, reader } from '../lib/chain'
import { go, useDirectory, useNetwork } from '../lib/app'
import { KIND, errMsg, fmtDate, short, shortId } from '../lib/format'
import { getProof, levelLabel } from '../lib/merkle'
import { loadPalletTree, importPalletJSON } from '../lib/v2store'
import { Alert, Button, Card, CompanyLink, CredPill, Entity, Loading, Pill } from '../components/ui'
import { QRModal, StatusPill, Timeline, locationOf } from '../components/Products'
import { ScanButton } from '../components/QRScanner'

function parseV2FromHash() {
  const parts = window.location.hash.replace(/^#\/?/, '').split('/').filter(Boolean)
  if (parts[0] === 'verify' && parts[1] === 'v2' && parts[2] && parts[3]) {
    return { palletId: decodeURIComponent(parts[2]), itemId: decodeURIComponent(parts[3]) }
  }
  return null
}

/** Public product page (#/product/<id>, #/verify, #/verify/v2/{palletId}/{itemId}) - no wallet needed. */
export default function Verify({ productId }) {
  const [v2, setV2] = useState(parseV2FromHash)

  useEffect(() => {
    const f = () => setV2(parseV2FromHash())
    window.addEventListener('hashchange', f)
    return () => window.removeEventListener('hashchange', f)
  }, [])

  if (v2) return <VerifyV2 palletId={v2.palletId} itemId={v2.itemId} />
  return <VerifyV1 productId={productId} />
}

function VerifyV2({ palletId, itemId }) {
  const d = useDirectory()
  const [state, setState] = useState({ loading: true, err: '', result: null })
  const [importErr, setImportErr] = useState('')

  async function verify() {
    setState({ loading: true, err: '', result: null })
    try {
      const tree = loadPalletTree(palletId)
      if (!tree) { setState({ loading: false, err: 'Pallet tree data not found in this browser. Import the pallet JSON file to verify.', result: null }); return }

      const proof = getProof(tree, itemId)
      const r = await reader().ptv2.verifyItem(palletId, itemId, proof.level, proof.parentId, proof.proof)
      setState({
        loading: false, err: '', result: {
          valid: r.valid, manufacturer: r.manufacturer, currentOwner: r.currentOwner,
          productName: r.productName, committedAt: Number(r.committedAt),
          soldBefore: r.soldBefore, numSales: Number(r.numSales),
          level: proof.level,
        },
      })
    } catch (e) {
      setState({ loading: false, err: errMsg(e), result: null })
    }
  }

  useEffect(() => { verify() }, [palletId, itemId])

  async function handleImport(e) {
    const file = e.target.files?.[0]
    if (!file) return
    setImportErr('')
    try { await importPalletJSON(file); verify() }
    catch (err) { setImportErr(err.message) }
    e.target.value = ''
  }

  const r = state.result

  return (
    <div className="page">
      <Card>
        <div className="row">
          <div className="grow">
            <b>V2 Merkle Verification</b>
            <div className="muted small">Zero-gas on-chain proof check. No wallet needed.</div>
          </div>
          <ScanButton size="sm" label="Scan" />
        </div>
      </Card>

      <div className="stack" style={{ marginTop: 16 }}>
        {state.loading && <div className="card"><Loading>Verifying Merkle proof on-chain...</Loading></div>}
        {state.err && (
          <div>
            <Alert type="error">{state.err}</Alert>
            {state.err.includes('Import') && (
              <div style={{ marginTop: 8 }}>
                <label className="btn btn-primary btn-sm" style={{ cursor: 'pointer' }}>
                  Import pallet JSON <input type="file" accept=".json" onChange={handleImport} hidden />
                </label>
              </div>
            )}
          </div>
        )}
        {importErr && <Alert type="error">{importErr}</Alert>}

        {r && (
          <>
            <div className={`card verdict ${r.valid ? (r.soldBefore ? 'warn' : 'ok') : 'bad'}`}>
              <div className="verdict-icon">{r.valid ? (r.soldBefore ? '!' : '✓') : '✕'}</div>
              <div className="verdict-title">
                {!r.valid ? 'Invalid - Merkle proof failed'
                  : r.soldBefore && r.numSales > 1 ? `DUPLICATE SALE DETECTED (sold ${r.numSales} times)`
                  : r.soldBefore ? 'Authentic - sold to customer'
                  : 'Authentic - Merkle proof verified'}
              </div>
              <p className="muted" style={{ marginTop: 6 }}>
                {r.valid
                  ? 'This item is cryptographically proven to belong to the committed pallet. The Merkle proof was verified on-chain at zero gas cost.'
                  : 'The Merkle proof does not match the on-chain root. This item may be counterfeit.'}
              </p>
              {r.soldBefore && r.numSales > 1 && (
                <div style={{ marginTop: 12, textAlign: 'left' }}>
                  <Alert type="error" title="Copied-label attack detected">
                    This unit ID has been sold {r.numSales} times. The label may have been copied onto counterfeit products.
                  </Alert>
                </div>
              )}
            </div>

            {r.valid && (
              <Card title={r.productName} subtitle={`${levelLabel(r.level)} item`}>
                <div className="kv">
                  <div className="kv-item"><div className="kv-k">Manufacturer</div><div className="kv-v"><CompanyLink address={r.manufacturer}>{d.name(r.manufacturer)}</CompanyLink></div></div>
                  <div className="kv-item"><div className="kv-k">Current owner</div><div className="kv-v"><CompanyLink address={r.currentOwner}>{d.name(r.currentOwner)}</CompanyLink></div></div>
                  <div className="kv-item"><div className="kv-k">Committed</div><div className="kv-v">{fmtDate(r.committedAt)}</div></div>
                  <div className="kv-item"><div className="kv-k">Item level</div><div className="kv-v">{levelLabel(r.level)}</div></div>
                  <div className="kv-item"><div className="kv-k">Item ID</div><div className="kv-v" style={{ fontFamily: 'monospace', fontSize: 11 }}>{short(itemId)}</div></div>
                  <div className="kv-item"><div className="kv-k">Pallet ID</div><div className="kv-v" style={{ fontFamily: 'monospace', fontSize: 11 }}>{short(palletId)}</div></div>
                  <div className="kv-item"><div className="kv-k">Times sold</div><div className="kv-v">{r.numSales}</div></div>
                </div>
              </Card>
            )}
          </>
        )}

        <p className="footer-note">
          Data read directly from the {CHAIN_NAME} blockchain{EXPLORER && <> - <a href={EXPLORER} target="_blank" rel="noreferrer">Block explorer</a></>}
        </p>
      </div>
    </div>
  )
}

function VerifyV1({ productId }) {
  const d = useDirectory()
  const net = useNetwork()
  const [id, setId] = useState(productId || '')
  const [state, setState] = useState({ loading: !!productId, err: '', product: null, audit: null, inheritedFrom: null, reclaim: null })
  const [qr, setQr] = useState(false)

  async function run(n) {
    if (!/^\d+$/.test(n) || n === '0') { setState(s => ({ ...s, err: 'Enter a product number.' })); return }
    setState({ loading: true, err: '', product: null, audit: null, inheritedFrom: null, reclaim: null })
    try {
      const [product, auditResult, rc] = await Promise.all([loadProduct(n), loadAuditWithLineage(n), reader().pt.reclaimable(n)])
      setState({ loading: false, err: '', product, audit: auditResult.audit, inheritedFrom: auditResult.inheritedFrom, reclaim: { ok: rc[0], reason: rc[1] } })
    } catch (e) {
      setState({ loading: false, err: /not found/i.test(errMsg(e)) ? `No product #${shortId(n)} exists on ${CHAIN_NAME}.` : errMsg(e), product: null, audit: null, inheritedFrom: null, reclaim: null })
    }
  }
  useEffect(() => { setId(productId || ''); if (productId) run(productId) }, [productId])

  const { product: p, audit: a } = state
  const [lineage, setLineage] = useState(null)
  useEffect(() => { setLineage(null); if (p?.parent || p?.children?.length) loadProductLineage(p.id).then(setLineage).catch(() => {}) }, [p?.id, p?.parent, p?.children?.length])

  const parties = []
  if (p) {
    parties.push({ addr: p.manufacturer, role: 'Manufacturer', lic: null })
    const seen = new Set([p.manufacturer.toLowerCase()])
    for (const h of p.history) {
      if (h.kind !== KIND.SHIP || seen.has(h.to.toLowerCase())) continue
      seen.add(h.to.toLowerCase())
      parties.push({ addr: h.to, role: d.get(h.to)?.role, lic: net.pair(h.from, h.to), from: h.from })
    }
  }

  return (
    <div className="page">
      <Card>
        <form className="row" onSubmit={e => { e.preventDefault(); go('/product/' + id.trim()) }}>
          <div className="grow"><b>Verify a product</b><div className="muted small">Check its chain of custody on {CHAIN_NAME}. No wallet needed.</div></div>
          <input className="input" style={{ width: 160 }} inputMode="numeric" placeholder="Product #" value={id} onChange={e => setId(e.target.value)} />
          <Button type="submit" loading={state.loading}>Verify</Button>
          <ScanButton size="sm" label="Scan" />
        </form>
      </Card>

      <div className="stack" style={{ marginTop: 16 }}>
        {!productId && !state.loading && (
          <Alert type="info">Type a product number, scan a product's QR code, or <a href="#/products">browse all products</a>.</Alert>
        )}
        {state.loading && <div className="card"><Loading>Verifying on the blockchain...</Loading></div>}
        {state.err && <Alert type="error">{state.err}</Alert>}

        {p && a && (
          <>
            <div className={`card verdict ${a.verified || p.status === 4 ? (a.currentlyValid ? 'ok' : 'warn') : p.status === 0 || p.status === 1 ? 'warn' : 'bad'}`}>
              <div className="verdict-icon">{a.verified || p.status === 4 ? '✓' : p.status === 1 || p.status === 0 ? '...' : '✕'}</div>
              <div className="verdict-title">
                {p.status === 4 ? 'Authentic - sold to customer' : a.verified ? 'Authentic - chain verified' : p.status === 3 ? 'Deleted product' : p.status === 2 ? 'Not verified' : 'Not at a retailer yet'}
              </div>
              <p className="muted" style={{ marginTop: 6 }}>
                {a.verified
                  ? 'This product moved Manufacturer -> Distributor -> Retailer, and every handoff was licensed at the time it happened.'
                  : a.failReason}
              </p>
              {state.inheritedFrom && a.verified && (
                <p className="muted small" style={{ marginTop: 6 }}>Verified via parent product <a href={`#/product/${state.inheritedFrom}`} className="link">#{shortId(state.inheritedFrom)}</a> (this is a split package).</p>
              )}
              {a.verified && !a.currentlyValid && <div style={{ marginTop: 12, textAlign: 'left' }}><Alert type="warning" title="A licence has changed since delivery">{a.currentNote}.</Alert></div>}
            </div>

            <Card title={p.name} subtitle={`Product #${shortId(p.id)}`} actions={<><StatusPill status={p.status} />{p.status !== 3 && <Button variant="secondary" size="sm" onClick={() => setQr(true)}>QR</Button>}</>}>
              <div className="stack">
                <div className="kv">
                  <div className="kv-item"><div className="kv-k">Manufacturer</div><div className="kv-v"><CompanyLink address={p.manufacturer}>{d.name(p.manufacturer)}</CompanyLink></div></div>
                  <div className="kv-item"><div className="kv-k">Where it is now</div><div className="kv-v">{locationOf(p, null, d.name)}</div></div>
                  <div className="kv-item"><div className="kv-k">Created</div><div className="kv-v">{fmtDate(p.createdAt)}</div></div>
                  <div className="kv-item"><div className="kv-k">Quantity</div><div className="kv-v">{p.quantity}</div></div>
                  {p.batchNumber && <div className="kv-item"><div className="kv-k">Batch</div><div className="kv-v">{p.batchNumber}</div></div>}
                  {p.packagingLevel && <div className="kv-item"><div className="kv-k">Packaging</div><div className="kv-v">{p.packagingLevel}</div></div>}
                </div>
                {p.description && <p className="muted">{p.description}</p>}
                {state.reclaim?.ok && (
                  <Alert type="warning" title={p.status === 1 ? 'This shipment cannot be delivered' : 'This product is due to be called back'}>
                    {state.reclaim.reason.replace(/^[^:]*:\s*/, '').replace(/^./, c => c.toUpperCase())}. {p.status === 1 ? 'It returns to the sender automatically, or the sender can call it back.' : 'The upstream company can call it back.'}
                  </Alert>
                )}
              </div>
            </Card>

            {(p.parent || p.children?.length > 0) && (
              <Card title="Packaging lineage" subtitle={p.packagingLevel ? `${p.packagingLevel} - split from product #${shortId(p.parent || 'root')}` : p.parent ? `Split from product #${shortId(p.parent)}` : `${p.children.length} package(s) created from this product`}>
                <div className="pkg-tree">
                  {lineage ? [...lineage].reverse().map((item, i) => (
                    <div key={item.id} className="pkg-node" style={{ paddingLeft: i * 20 }}>
                      <span className="pkg-connector">{i === 0 ? '' : '└'}</span>
                      <span className={`pkg-level ${String(item.id) === p.id ? 'pkg-current' : ''}`}>
                        {item.packagingLevel || 'Package'}
                      </span>
                      <a href={`#/product/${item.id}`} className="link"><b>#{shortId(item.id)}</b> {item.name}</a>
                      <span className="muted small">qty {item.quantity}</span>
                      {String(item.id) === p.id && <Pill tone="blue">Current</Pill>}
                    </div>
                  )) : <span className="muted small">Loading lineage...</span>}
                  {p.children?.length > 0 && (
                    <div style={{ marginTop: 4 }}>
                      {p.children.map(cid => (
                        <div key={cid} className="pkg-node" style={{ paddingLeft: (lineage?.length || 1) * 20 }}>
                          <span className="pkg-connector">└</span>
                          <a href={`#/product/${cid}`} className="link">#{shortId(cid)}</a>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </Card>
            )}

            <Card title="Parties" subtitle="Each party and the licence it holds for this product, right now">
              <div className="stack" style={{ gap: 10 }}>
                {parties.map(x => (
                  <div key={x.addr} className="row-between">
                    <Entity address={x.addr} name={d.get(x.addr)?.company} role={x.role} sub={x.from ? `${x.role} - licensed by ${d.name(x.from)}` : x.role} />
                    {x.lic ? <CredPill status={x.lic.status} />
                      : x.from ? <Pill tone="gray" dot>No licence</Pill>
                      : <Pill tone={net.statusOf(x.addr).state === 'active' ? 'green' : 'red'} dot>{net.statusOf(x.addr).label}</Pill>}
                  </div>
                ))}
              </div>
            </Card>

            <Card title="Chain of custody" subtitle="Every shipment, return, recall and call-back - with the reason when there is one"><Timeline product={p} /></Card>
          </>
        )}
        <p className="footer-note">
          Data read directly from the {CHAIN_NAME} blockchain{EXPLORER && <> - <a href={EXPLORER} target="_blank" rel="noreferrer">Block explorer</a></>}
        </p>
      </div>
      {qr && p && <QRModal product={p} onClose={() => setQr(false)} />}
    </div>
  )
}
