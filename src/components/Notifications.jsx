import { useEffect, useState, useCallback } from 'react'
import { reader, readProvider } from '../lib/chain'
import { useDirectory, useLoad } from '../lib/app'
import { short } from '../lib/format'
import { Alert, Button, Card, CopyButton, Empty, Loading, SearchBar } from './ui'
import { EmailSettings } from './EmailSettings'

const READ_KEY = addr => `tts:recall-read:${addr.toLowerCase()}`

function getReadSet(addr) {
  try { return new Set(JSON.parse(localStorage.getItem(READ_KEY(addr)) || '[]')) } catch { return new Set() }
}
function markRead(addr, key) {
  const set = getReadSet(addr)
  set.add(key)
  try { localStorage.setItem(READ_KEY(addr), JSON.stringify([...set])) } catch {}
}
function markAllRead(addr, keys) {
  const set = getReadSet(addr)
  for (const k of keys) set.add(k)
  try { localStorage.setItem(READ_KEY(addr), JSON.stringify([...set])) } catch {}
}
function evKey(ev) { return `${ev.itemId}-${ev.block}` }

const RANGE = 4000

async function queryRecallLogs() {
  const ptv2 = reader().ptv2
  const iface = ptv2.interface
  const topic = iface.getEvent('ItemRecalled').topicHash
  const provider = readProvider()
  const addr = await ptv2.getAddress()
  const latest = await provider.getBlockNumber()
  const from = Math.max(0, latest - RANGE)
  const logs = await provider.getLogs({ address: addr, topics: [topic], fromBlock: from, toBlock: latest })
  return logs.map(log => {
    const parsed = iface.parseLog({ topics: log.topics, data: log.data })
    return { blockNumber: log.blockNumber, args: parsed.args }
  })
}

async function loadRecallEvents(address) {
  const ptv2 = reader().ptv2
  const addr = address.toLowerCase()
  let recalled = []
  try {
    recalled = await queryRecallLogs()
  } catch (e) {
    console.error('Recall event query failed:', e)
    return []
  }
  const events = []
  for (const ev of recalled) {
    try {
      const evFrom = ev.args.from || ev.args[3]
      if (!evFrom || evFrom.toLowerCase() !== addr) continue
      const palletId = ev.args.palletId || ev.args[0]
      const itemId = ev.args.itemId || ev.args[1]
      const mfAddr = ev.args.manufacturer || ev.args[2]
      const level = ev.args.level ?? ev.args[4]
      const reason = ev.args.reason ?? ev.args[5]
      const p = await ptv2.getPallet(palletId).catch(() => null)
      events.push({
        block: ev.blockNumber, palletId, itemId,
        by: mfAddr, level: Number(level), reason,
        productName: p?.productName || 'Unknown',
      })
    } catch (e) { console.error('Event parse error:', e, ev) }
  }
  events.sort((a, b) => b.block - a.block)
  return events
}

export function useRecallCount(address) {
  const [count, setCount] = useState(0)
  const reload = useCallback(async () => {
    if (!address) return
    try {
      const addr = address.toLowerCase()
      const readSet = getReadSet(address)
      const recalled = await queryRecallLogs().catch(() => [])
      let n = 0
      for (const ev of recalled) {
        const evFrom = ev.args.from || ev.args[3]
        if (evFrom?.toLowerCase() !== addr) continue
        const itemId = ev.args.itemId || ev.args[1]
        const key = `${itemId}-${ev.blockNumber}`
        if (!readSet.has(key)) n++
      }
      setCount(n)
    } catch {}
  }, [address])
  useEffect(() => { reload() }, [reload])
  return { count, reload }
}

const LEVEL = ['Pallet', 'Case', 'Box', 'Unit']

function RecallCard({ ev, d, isNew, onMarkRead }) {
  const level = LEVEL[ev.level] || 'Item'
  return (
    <div style={{
      display: 'flex', gap: 12, padding: '12px 14px', borderRadius: 8, marginBottom: 8,
      background: isNew ? 'rgba(239,68,68,0.06)' : 'transparent',
      border: isNew ? '1px solid rgba(239,68,68,0.2)' : '1px solid var(--border)',
    }}>
      <span style={{ fontSize: 20, lineHeight: 1 }}>🔴</span>
      <div style={{ flex: 1 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span style={{ fontWeight: 600, fontSize: 14 }}>Force recalled by {d.name(ev.by)}</span>
          <span style={{
            display: 'inline-block', padding: '1px 8px', borderRadius: 10,
            fontSize: 11, fontWeight: 600, color: '#fff', background: '#ef4444',
          }}>Recall</span>
          {isNew && <span style={{
            display: 'inline-block', padding: '1px 8px', borderRadius: 10,
            fontSize: 11, fontWeight: 600, color: '#fff', background: '#f59e0b',
          }}>New</span>}
        </div>
        <div className="muted" style={{ fontSize: 13, marginTop: 4 }}>
          {level} of <strong>{ev.productName}</strong> was force recalled from your inventory.
        </div>
        {ev.reason && (
          <div style={{ fontSize: 13, marginTop: 4, padding: '6px 10px', borderRadius: 6, background: 'rgba(239,68,68,0.06)' }}>
            Reason: {ev.reason}
          </div>
        )}
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 6 }}>
          <div className="muted" style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 12 }}>
            ID: {short(ev.itemId)} <CopyButton text={ev.itemId} label="Copy ID" />
            <span style={{ marginLeft: 8 }}>Block #{ev.block}</span>
          </div>
          {isNew && <button onClick={onMarkRead} style={{
            background: 'none', border: '1px solid var(--border)', borderRadius: 6, padding: '2px 10px',
            fontSize: 12, cursor: 'pointer', color: 'var(--text-2)',
          }}>Mark as read</button>}
        </div>
      </div>
    </div>
  )
}

export function NotificationsPanel({ address, signer, onBadgeChange }) {
  const d = useDirectory()
  const events = useLoad(() => loadRecallEvents(address), [address])
  const [readSet, setReadSet] = useState(() => getReadSet(address))

  const recalls = events.data || []
  const [search, setSearch] = useState('')
  const q = search.toLowerCase().trim()
  const filtered = q ? recalls.filter(ev =>
    ev.productName.toLowerCase().includes(q) ||
    d.name(ev.by).toLowerCase().includes(q) ||
    (ev.reason || '').toLowerCase().includes(q) ||
    ev.itemId.toLowerCase().includes(q)
  ) : recalls
  const unreadCount = recalls.filter(ev => !readSet.has(evKey(ev))).length

  function handleMarkRead(ev) {
    markRead(address, evKey(ev))
    setReadSet(getReadSet(address))
    onBadgeChange?.()
  }

  function handleMarkAllRead() {
    markAllRead(address, recalls.map(evKey))
    setReadSet(getReadSet(address))
    onBadgeChange?.()
  }

  return (
    <div className="stack">
      <Card
        title={`Recall alerts${recalls.length ? ` (${recalls.length})` : ''}`}
        subtitle="Products that were force recalled from your inventory by the manufacturer."
        actions={<div className="row" style={{ gap: 6 }}>
          {unreadCount > 0 && <Button variant="ghost" size="sm" onClick={handleMarkAllRead}>Mark all read</Button>}
          <Button variant="ghost" size="sm" onClick={events.reload}>Refresh</Button>
        </div>}
      >
        <SearchBar value={search} onChange={setSearch} placeholder="Search by product, company, reason, or ID..." />
        {events.loading ? <Loading /> : events.error ? <Alert type="error">{String(events.error)}</Alert>
          : !filtered.length ? (
            <Empty icon={q ? '🔍' : '✅'} title={q ? 'No matching recalls' : 'No recalls'}>
              {q ? 'Try a different search term.' : 'You have no recall alerts. If a manufacturer force recalls a product from your inventory, it will appear here.'}
            </Empty>
          ) : filtered.map(ev => (
            <RecallCard key={evKey(ev)} ev={ev} d={d} isNew={!readSet.has(evKey(ev))} onMarkRead={() => handleMarkRead(ev)} />
          ))}
      </Card>

      <EmailSettings address={address} signer={signer} />
    </div>
  )
}
