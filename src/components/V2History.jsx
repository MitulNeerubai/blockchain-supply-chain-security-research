import { useEffect, useState } from 'react'
import { ethers } from 'ethers'
import { reader } from '../lib/chain'
import { useDirectory, useSession } from '../lib/app'
import { short } from '../lib/format'
import { loadPalletTree } from '../lib/v2store'
import { ensureTree } from './V2Transfer'
import { Alert, Button, CompanyLink, Entity, Loading, Modal } from './ui'

const LEVEL_NAMES = ['Pallet', 'Case', 'Box', 'Unit']

export function V2HistoryModal({ palletId, productName, initialTab, onClose }) {
  const s = useSession()
  const d = useDirectory()
  const [tab, setTab] = useState(initialTab || 'chain')
  const [events, setEvents] = useState(null)
  const [chain, setChain] = useState(null)
  const [details, setDetails] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    loadHistory(palletId).then(evts => {
      setEvents(evts)
      setChain(buildChain(evts, d))
    }).catch(e => setError(e.message || 'Failed to load history'))

    loadDetails(palletId, s.signer).then(setDetails).catch(() => {})
  }, [palletId])

  return (
    <Modal title={`${productName}`} onClose={onClose} width={680}>
      <div className="row" style={{ gap: 8, marginBottom: 16 }}>
        {['chain', 'history', 'details'].map(t => (
          <Button key={t} size="sm" variant={tab === t ? 'primary' : 'ghost'} onClick={() => setTab(t)}>
            {t === 'chain' ? 'Verify Chain' : t === 'history' ? 'Event Log' : 'Product Details'}
          </Button>
        ))}
      </div>

      {error ? <Alert type="error">{error}</Alert> :

      tab === 'chain' ? (
        !chain ? <Loading /> : <ChainView chain={chain} d={d} />
      ) :

      tab === 'history' ? (
        !events ? <Loading /> : events.length === 0 ? (
          <p className="muted">No transfer events recorded yet.</p>
        ) : (
          <div className="timeline">
            {events.map((ev, i) => (
              <div className="tl" key={i}>
                <span className={`tl-dot ${ev.dot}`} />
                <div className="tl-title">{ev.title}</div>
                <div className="tl-meta">
                  {ev.from && ev.to ? (
                    <>{d.name(ev.from)} &rarr; {d.name(ev.to)}</>
                  ) : ev.from ? (
                    <>by {d.name(ev.from)}</>
                  ) : ev.to ? (
                    <>by {d.name(ev.to)}</>
                  ) : null}
                  {ev.level != null && <> &middot; {LEVEL_NAMES[ev.level] || 'Item'}</>}
                  {ev.itemId && ev.itemId !== palletId && <> &middot; {short(ev.itemId)}</>}
                </div>
                {ev.note && <div className="tl-note">"{ev.note}"</div>}
              </div>
            ))}
          </div>
        )
      ) :

      tab === 'details' ? (
        !details ? <p className="muted">No product details available. Details are stored in the pallet tree on IPFS.</p> : (
          <DetailsView details={details} />
        )
      ) : null}
    </Modal>
  )
}

function ChainView({ chain, d }) {
  if (!chain.nodes.length) return <p className="muted">No completed transfers found for this pallet.</p>

  return (
    <div className="stack" style={{ gap: 12 }}>
      {chain.verified ? (
        <Alert type="success" title="Chain of custody verified">
          Every handoff was completed on-chain. The full path from manufacturer to current holder is confirmed.
        </Alert>
      ) : (
        <Alert type="info" title="Chain in progress">
          {chain.pending ? 'A transfer is pending acceptance.' : 'The pallet has not completed the full supply chain yet.'}
        </Alert>
      )}

      <div className="chain">
        {chain.nodes.map((node, i) => (
          <div className="chain-node" key={i}>
            <div className="chain-node-role" style={{ color: `var(--role-${node.role})`, fontSize: 12, fontWeight: 700, textTransform: 'uppercase' }}>{node.role}</div>
            <div style={{ marginTop: 6 }}>
              <Entity address={node.address} name={d.name(node.address)} role={node.role} size={28} />
            </div>
            <div className="faint small" style={{ marginTop: 6 }}>{node.action}</div>
            {node.pending && <span style={{ display: 'inline-block', marginTop: 4, padding: '2px 8px', borderRadius: 12, fontSize: 10, fontWeight: 600, color: '#fff', background: '#f59e0b' }}>Pending acceptance</span>}
          </div>
        ))}
      </div>

      {chain.soldCount > 0 && (
        <div className="muted small" style={{ textAlign: 'center' }}>
          {chain.soldCount} unit(s) sold to customers
        </div>
      )}
    </div>
  )
}

function buildChain(events, d) {
  const nodes = []
  let pending = false
  let soldCount = 0

  const committed = events.find(e => e.title === 'Pallet committed')
  if (committed) {
    nodes.push({ address: committed.from, role: 'Manufacturer', action: 'Created pallet' })
  }

  const accepted = events.filter(e => e.title === 'Transfer accepted')
  const initiated = events.filter(e => e.title === 'Transfer initiated')
  const seen = new Set()

  for (const a of accepted) {
    const init = initiated.find(i => i.itemId === a.itemId && i.block <= a.block && !seen.has(i))
    if (init) {
      seen.add(init)
      const existing = nodes.find(n => n.address.toLowerCase() === init.to.toLowerCase())
      if (!existing) {
        const role = d.get(init.to)?.role || 'Partner'
        nodes.push({ address: init.to, role, action: 'Received and accepted' })
      }
    }
  }

  const pendingInit = initiated.filter(i => !accepted.some(a => a.itemId === i.itemId && a.block > i.block))
  if (pendingInit.length > 0) {
    const last = pendingInit[pendingInit.length - 1]
    const existing = nodes.find(n => n.address.toLowerCase() === last.to.toLowerCase())
    if (!existing) {
      const role = d.get(last.to)?.role || 'Partner'
      nodes.push({ address: last.to, role, action: 'Awaiting acceptance', pending: true })
    }
    pending = true
  }

  soldCount = events.filter(e => e.title === 'Sold to customer').length

  const verified = nodes.length >= 3 && !pending
  return { nodes, verified, pending, soldCount }
}

function DetailsView({ details }) {
  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="kv">
        {details.ingredients && <div className="kv-item"><div className="kv-k">Ingredients</div><div className="kv-v">{details.ingredients}</div></div>}
        {details.storageTemp && <div className="kv-item"><div className="kv-k">Storage</div><div className="kv-v">{details.storageTemp}</div></div>}
        {details.expiryDate && <div className="kv-item"><div className="kv-k">Expiry date</div><div className="kv-v">
          {details.expiryDate}
          {new Date(details.expiryDate) < new Date() && <span style={{ marginLeft: 8, padding: '1px 6px', borderRadius: 10, fontSize: 10, fontWeight: 600, color: '#fff', background: '#ef4444' }}>Expired</span>}
        </div></div>}
        {details.certifications && <div className="kv-item"><div className="kv-k">Certifications</div><div className="kv-v">{details.certifications}</div></div>}
      </div>
      {details.nutrition && (
        <>
          <div style={{ fontWeight: 600, fontSize: 14, borderBottom: '2px solid var(--text)', paddingBottom: 4 }}>Nutrition Facts</div>
          <div className="kv">
            {details.nutrition.servingSize && <div className="kv-item"><div className="kv-k">Serving size</div><div className="kv-v">{details.nutrition.servingSize}</div></div>}
            <div className="kv-item"><div className="kv-k">Calories</div><div className="kv-v">{details.nutrition.calories}</div></div>
            <div className="kv-item"><div className="kv-k">Protein</div><div className="kv-v">{details.nutrition.protein}g</div></div>
            <div className="kv-item"><div className="kv-k">Total fat</div><div className="kv-v">{details.nutrition.fat}g</div></div>
            <div className="kv-item"><div className="kv-k">Carbs</div><div className="kv-v">{details.nutrition.carbs}g</div></div>
            <div className="kv-item"><div className="kv-k">Sodium</div><div className="kv-v">{details.nutrition.sodium}mg</div></div>
            <div className="kv-item"><div className="kv-k">Fiber</div><div className="kv-v">{details.nutrition.fiber}g</div></div>
            <div className="kv-item"><div className="kv-k">Sugar</div><div className="kv-v">{details.nutrition.sugar}g</div></div>
            <div className="kv-item"><div className="kv-k">Cholesterol</div><div className="kv-v">{details.nutrition.cholesterol}mg</div></div>
          </div>
        </>
      )}
      <p className="faint small">These details are stored off-chain in the pallet tree on IPFS and travel with the product.</p>
    </div>
  )
}

async function loadDetails(palletId, signer) {
  const p = await reader().ptv2.getPallet(palletId)
  const tree = await ensureTree(palletId, p.ipfsCID, signer)
  return tree?.productDetails || null
}

async function loadHistory(palletId) {
  const ptv2 = reader().ptv2
  const events = []

  const [committed, initiated, accepted, cancelled, sold, returned, retReq, retAcc, retCanc, recalled] = await Promise.all([
    ptv2.queryFilter(ptv2.filters.PalletCommitted(palletId)).catch(() => []),
    ptv2.queryFilter(ptv2.filters.TransferInitiated(palletId)).catch(() => []),
    ptv2.queryFilter(ptv2.filters.TransferAccepted(palletId)).catch(() => []),
    ptv2.queryFilter(ptv2.filters.TransferCancelled()).catch(() => []),
    ptv2.queryFilter(ptv2.filters.ItemSold(null, palletId)).catch(() => []),
    ptv2.queryFilter(ptv2.filters.ItemReturned(palletId)).catch(() => []),
    ptv2.queryFilter(ptv2.filters.ReturnRequested(palletId)).catch(() => []),
    ptv2.queryFilter(ptv2.filters.ReturnAccepted(palletId)).catch(() => []),
    ptv2.queryFilter(ptv2.filters.ReturnCancelled()).catch(() => []),
    ptv2.queryFilter(ptv2.filters.ItemRecalled(palletId)).catch(() => []),
  ])

  for (const e of committed) {
    events.push({ block: e.blockNumber, logIdx: e.index, dot: '', title: 'Pallet committed', from: e.args.manufacturer, to: null, level: null, itemId: null })
  }
  for (const e of initiated) {
    events.push({ block: e.blockNumber, logIdx: e.index, dot: 'wait', title: 'Transfer initiated', from: e.args.from, to: e.args.to, level: Number(e.args.level), itemId: e.args.itemId })
  }
  for (const e of accepted) {
    events.push({ block: e.blockNumber, logIdx: e.index, dot: 'ok', title: 'Transfer accepted', from: null, to: e.args.acceptedBy, level: null, itemId: e.args.itemId })
  }
  for (const e of cancelled) {
    events.push({ block: e.blockNumber, logIdx: e.index, dot: 'x', title: 'Transfer cancelled', from: null, to: e.args.cancelledBy, level: null, itemId: e.args.itemId })
  }
  for (const e of sold) {
    const dup = e.args.duplicate
    events.push({ block: e.blockNumber, logIdx: e.index, dot: dup ? 'warn' : 'ok', title: dup ? 'Sold (DUPLICATE)' : 'Sold to customer', from: e.args.retailer, to: null, level: 3, itemId: e.args.itemId })
  }
  for (const e of returned) {
    events.push({ block: e.blockNumber, logIdx: e.index, dot: 'ret', title: 'Item returned', from: e.args.from, to: e.args.to, level: Number(e.args.level), itemId: e.args.itemId, note: e.args.reason })
  }
  for (const e of retReq) {
    events.push({ block: e.blockNumber, logIdx: e.index, dot: 'wait', title: 'Return requested', from: e.args.from, to: e.args.to, level: null, itemId: e.args.itemId, note: e.args.reason })
  }
  for (const e of retAcc) {
    events.push({ block: e.blockNumber, logIdx: e.index, dot: 'ok', title: 'Return accepted', from: null, to: e.args.acceptedBy, level: null, itemId: e.args.itemId })
  }
  for (const e of retCanc) {
    events.push({ block: e.blockNumber, logIdx: e.index, dot: 'x', title: 'Return cancelled', from: null, to: e.args.cancelledBy, level: null, itemId: e.args.itemId })
  }
  for (const e of recalled) {
    events.push({ block: e.blockNumber, logIdx: e.index, dot: 'warn', title: 'Force recalled', from: e.args.from, to: e.args.manufacturer, level: Number(e.args.level), itemId: e.args.itemId, note: e.args.reason })
  }

  events.sort((a, b) => a.block - b.block || a.logIdx - b.logIdx)
  return events
}

export function HistoryButton({ palletId, productName }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>History</Button>
      {open && <V2HistoryModal palletId={palletId} productName={productName} onClose={() => setOpen(false)} />}
    </>
  )
}

export function VerifyChainButton({ palletId, productName }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>Verify Chain</Button>
      {open && <V2HistoryModal palletId={palletId} productName={productName} initialTab="chain" onClose={() => setOpen(false)} />}
    </>
  )
}
