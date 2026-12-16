import { useEffect, useState } from 'react'
import { reader } from '../lib/chain'
import { useDirectory } from '../lib/app'
import { short, fmtDate } from '../lib/format'
import { Alert, Button, Loading, Modal } from './ui'

const LEVEL_NAMES = ['Pallet', 'Case', 'Box', 'Unit']

export function V2HistoryModal({ palletId, productName, onClose }) {
  const d = useDirectory()
  const [events, setEvents] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    loadHistory(palletId).then(setEvents).catch(e => setError(e.message || 'Failed to load history'))
  }, [palletId])

  return (
    <Modal title={`History - ${productName}`} onClose={onClose} width={640}>
      {error ? <Alert type="error">{error}</Alert> : !events ? <Loading /> : (
        <div className="stack" style={{ gap: 0 }}>
          {events.length === 0 ? (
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
          )}
        </div>
      )}
    </Modal>
  )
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
