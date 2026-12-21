import { useEffect, useState, useCallback } from 'react'
import { ethers } from 'ethers'
import { reader, readProvider } from '../lib/chain'
import { useDirectory, useLoad } from '../lib/app'
import { short } from '../lib/format'
import { Alert, Button, Card, CopyButton, Empty, Loading } from './ui'
import { EmailSettings } from './EmailSettings'

const SEEN_KEY = addr => `tts:recall-seen:${addr.toLowerCase()}`

function getSeenBlock(addr) {
  try { return Number(localStorage.getItem(SEEN_KEY(addr))) || 0 } catch { return 0 }
}
function setSeenBlock(addr, block) {
  try { localStorage.setItem(SEEN_KEY(addr), String(block)) } catch {}
}

const CHUNK = 4000

async function queryRecallLogs() {
  const ptv2 = reader().ptv2
  const iface = ptv2.interface
  const topic = iface.getEvent('ItemRecalled').topicHash
  const provider = readProvider()
  const addr = await ptv2.getAddress()
  const latest = await provider.getBlockNumber()
  const all = []
  for (let to = latest; to >= 0; to -= CHUNK) {
    const from = Math.max(0, to - CHUNK + 1)
    try {
      const logs = await provider.getLogs({ address: addr, topics: [topic], fromBlock: from, toBlock: to })
      for (const log of logs) {
        const parsed = iface.parseLog({ topics: log.topics, data: log.data })
        all.push({ blockNumber: log.blockNumber, args: parsed.args })
      }
    } catch { break }
    if (from === 0) break
  }
  return all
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
      const seenBlock = getSeenBlock(address)
      const recalled = await queryRecallLogs().catch(e => { console.error('Recall count query failed:', e); return [] })
      let n = 0
      for (const ev of recalled) {
        if (ev.blockNumber <= seenBlock) continue
        const evFrom = ev.args.from || ev.args[3]
        if (evFrom?.toLowerCase() === addr) n++
      }
      setCount(n)
    } catch {}
  }, [address])
  useEffect(() => { reload() }, [reload])
  return { count, reload }
}

const LEVEL = ['Pallet', 'Case', 'Box', 'Unit']

function RecallCard({ ev, d, isNew }) {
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
        <div className="muted" style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 6, fontSize: 12 }}>
          ID: {short(ev.itemId)} <CopyButton text={ev.itemId} label="Copy ID" />
          <span style={{ marginLeft: 8 }}>Block #{ev.block}</span>
        </div>
      </div>
    </div>
  )
}

export function NotificationsPanel({ address, signer }) {
  const d = useDirectory()
  const events = useLoad(() => loadRecallEvents(address), [address])
  const seenBlock = getSeenBlock(address)

  useEffect(() => {
    if (events.data?.length) {
      const maxBlock = Math.max(...events.data.map(e => e.block))
      setSeenBlock(address, maxBlock)
    }
  }, [events.data, address])

  const recalls = events.data || []

  return (
    <div className="stack">
      <Card
        title={`Recall alerts${recalls.length ? ` (${recalls.length})` : ''}`}
        subtitle="Products that were force recalled from your inventory by the manufacturer."
        actions={<Button variant="ghost" size="sm" onClick={events.reload}>Refresh</Button>}
      >
        {events.loading ? <Loading /> : events.error ? <Alert type="error">{String(events.error)}</Alert>
          : !recalls.length ? (
            <Empty icon="✅" title="No recalls">
              You have no recall alerts. If a manufacturer force recalls a product from your inventory, it will appear here.
            </Empty>
          ) : recalls.map((ev, i) => (
            <RecallCard key={`${ev.itemId}-${ev.block}`} ev={ev} d={d} isNew={ev.block > seenBlock} />
          ))}
      </Card>

      <EmailSettings address={address} signer={signer} />
    </div>
  )
}
