import { useEffect, useState } from 'react'
import { ethers } from 'ethers'
import { reader } from '../lib/chain'
import { useDirectory, useLoad, useSession, useTx } from '../lib/app'
import { short, fmtDate } from '../lib/format'
import { getProof, levelLabel } from '../lib/merkle'
import { loadPalletTree } from '../lib/v2store'
import { ensureTree, groupByMf, MfGroup } from './V2Transfer'
import { VerifyChainButton } from './V2History'
import { Alert, Button, Card, CopyButton, Empty, Field, Loading, Modal } from './ui'

export function usePendingReturnCount(address) {
  return useLoad(async () => {
    const pendingIds = await reader().ptv2.getPendingReturnIds()
    if (!pendingIds.length) return { incoming: 0, outgoing: 0 }
    let incoming = 0, outgoing = 0
    await Promise.all(pendingIds.map(async itemId => {
      const req = await reader().ptv2.getPendingReturn(itemId)
      if (req.to.toLowerCase() === address.toLowerCase()) incoming++
      if (req.from.toLowerCase() === address.toLowerCase()) outgoing++
    }))
    return { incoming, outgoing }
  }, [address])
}

export function RecallButton({ palletId, itemId, productName, currentOwner, pendingTransfer, onDone }) {
  const s = useSession()
  const d = useDirectory()
  const { run, busy } = useTx()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [soldUnits, setSoldUnits] = useState(null)

  useEffect(() => {
    if (!open || pendingTransfer) { setSoldUnits(null); return }
    ;(async () => {
      const tree = loadPalletTree(palletId)
      if (!tree) { setSoldUnits([]); return }
      const units = (tree.units || []).filter(u => u.caseId === itemId)
      if (!units.length) {
        const allUnits = tree.units || []
        if (allUnits.length) {
          const infos = await Promise.all(allUnits.map(u => reader().ptv2.getSaleInfo(u.id).catch(() => null)))
          const sold = []
          infos.forEach((info, i) => {
            if (info && Number(info.count) > 0) {
              const u = allUnits[i]
              const cs = tree.cases?.find(c => c.id === u.caseId)
              sold.push({ id: u.id, serial: u.serial, caseSerial: cs?.serial, count: Number(info.count) })
            }
          })
          setSoldUnits(sold)
        } else { setSoldUnits([]) }
        return
      }
      const infos = await Promise.all(units.map(u => reader().ptv2.getSaleInfo(u.id).catch(() => null)))
      const sold = []
      infos.forEach((info, i) => {
        if (info && Number(info.count) > 0) sold.push({ id: units[i].id, serial: units[i].serial, count: Number(info.count) })
      })
      setSoldUnits(sold)
    })()
  }, [open, palletId, itemId, pendingTransfer])

  async function doRecall() {
    if (pendingTransfer) {
      await run('v2cancel:' + itemId.slice(0, 10), () => s.write.ptv2.cancelTransfer(itemId), {
        success: 'Transfer cancelled. Item returned to your custody.',
        onDone: () => { setOpen(false); setReason(''); onDone?.() },
      })
    } else {
      const p = await reader().ptv2.getPallet(palletId)
      const tree = await ensureTree(palletId, p.ipfsCID, s.signer)
      if (!tree) { alert('Tree data not found.'); return }
      const proof = getProof(tree, itemId)
      await run('v2recall:' + itemId.slice(0, 10), () => s.write.ptv2.recallItem(
        palletId, itemId, proof.level, proof.parentId, proof.proof, reason.trim()
      ), {
        success: `Item recalled from ${d.name(currentOwner)}.`,
        onDone: () => { setOpen(false); setReason(''); onDone?.() },
      })
    }
  }

  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>Recall</Button>
      {open && (
        <Modal title={pendingTransfer ? `Cancel Transfer - ${productName}` : `Recall - ${productName}`} onClose={() => setOpen(false)} width={500}>
          <div className="stack" style={{ gap: 12 }}>
            <div className="kv-item"><div className="kv-k">{pendingTransfer ? 'Transfer pending to' : 'Currently held by'}</div><div className="kv-v">{d.name(currentOwner)}</div></div>
            {!pendingTransfer && soldUnits && soldUnits.length > 0 && (
              <div style={{ padding: '10px 12px', borderRadius: 8, background: 'rgba(239,68,68,0.04)', border: '1px solid rgba(239,68,68,0.15)' }}>
                <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6, color: '#ef4444' }}>
                  {soldUnits.length} unit(s) already sold
                </div>
                <div style={{ maxHeight: 120, overflow: 'auto' }}>
                  {soldUnits.map(u => (
                    <div key={u.id} className="muted" style={{ fontSize: 12, display: 'flex', alignItems: 'center', gap: 4, marginTop: 2 }}>
                      {u.caseSerial != null ? `Case ${u.caseSerial} / ` : ''}Unit {u.serial}: {short(u.id)} <CopyButton text={u.id} label="Copy unit ID" />
                      <span style={{ display: 'inline-block', padding: '0 6px', borderRadius: 8, fontSize: 10, fontWeight: 600, color: '#fff', background: '#ef4444', marginLeft: 4 }}>
                        Sold{u.count > 1 ? ` ${u.count}x` : ''}
                      </span>
                    </div>
                  ))}
                </div>
                <div className="muted small" style={{ marginTop: 6 }}>Recalling will not undo completed sales.</div>
              </div>
            )}
            {!pendingTransfer && (
              <Field label="Reason for recall *">
                <textarea className="input" rows={3} placeholder="e.g. Safety recall, contamination risk..." value={reason} onChange={e => setReason(e.target.value)} maxLength={200} />
              </Field>
            )}
            <Alert type="warning">{pendingTransfer ? 'This cancels the pending transfer before it is accepted.' : 'Force recall immediately transfers ownership back to you without the holder\'s consent.'}</Alert>
            <div className="row-between">
              <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
              <Button disabled={!pendingTransfer && !reason.trim()} loading={!!busy} onClick={doRecall}>{pendingTransfer ? 'Cancel transfer' : 'Force recall'}</Button>
            </div>
          </div>
        </Modal>
      )}
    </>
  )
}

export function ReturnButton({ palletId, itemId, level, productName, manufacturer, onDone }) {
  const s = useSession()
  const d = useDirectory()
  const { run, busy } = useTx()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')

  async function doReturn() {
    const p = await reader().ptv2.getPallet(palletId)
    const tree = await ensureTree(palletId, p.ipfsCID, s.signer)
    if (!tree) { alert('Tree data not found on IPFS or locally.'); return }
    const proof = getProof(tree, itemId)
    await run('v2return:' + itemId.slice(0, 10), () => s.write.ptv2.requestReturn(
      palletId, itemId, proof.level, proof.parentId, proof.proof, manufacturer, reason.trim()
    ), {
      success: `Return requested. Waiting for ${d.name(manufacturer)} to accept.`,
      onDone: () => { setOpen(false); onDone?.() },
    })
  }

  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>Return</Button>
      {open && (
        <Modal title={`Return - ${productName}`} onClose={() => setOpen(false)} width={450}>
          <div className="stack" style={{ gap: 12 }}>
            <Field label="Reason for return *">
              <textarea className="input" rows={3} placeholder="e.g. Damaged in transit, quality issue..." value={reason} onChange={e => setReason(e.target.value)} maxLength={200} />
            </Field>
            <p className="faint small">Returns to {d.name(manufacturer)}. They must accept before ownership transfers.</p>
            <div className="row-between">
              <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
              <Button disabled={!reason.trim()} loading={!!busy} onClick={doReturn}>Request return</Button>
            </div>
          </div>
        </Modal>
      )}
    </>
  )
}

export function V2ReturnPanel() {
  const s = useSession()
  const d = useDirectory()
  const { run, busy } = useTx()
  const [returnModal, setReturnModal] = useState(null)

  const ownedItems = useLoad(async () => {
    const allIds = await reader().ptv2.getAllPalletIds()
    if (!allIds.length) return []
    const rows = await Promise.all(allIds.map(id => reader().ptv2.getPallet(id)))
    const items = []
    for (const p of rows) {
      if (p.manufacturer === ethers.ZeroAddress) continue
      if (p.manufacturer.toLowerCase() === s.address.toLowerCase()) continue
      const tree = await ensureTree(p.palletId, p.ipfsCID, s.signer)
      if (!tree) continue

      let palletOwner, palletPendRet
      try {
        [palletOwner, palletPendRet] = await Promise.all([
          reader().ptv2.resolveOwner(p.palletId, p.palletId, ethers.ZeroHash),
          reader().ptv2.getPendingReturn(p.palletId).catch(() => ({ from: ethers.ZeroAddress })),
        ])
      } catch { continue }
      if (palletOwner.toLowerCase() === s.address.toLowerCase() && palletPendRet.from === ethers.ZeroAddress) {
        items.push({ palletId: p.palletId, itemId: p.palletId, level: 0, productName: p.productName, manufacturer: p.manufacturer, label: 'Pallet' })
        continue
      }
      if (palletOwner.toLowerCase() === s.address.toLowerCase()) continue

      const cases = tree.cases || []
      const boxes = tree.boxes || []
      const [caseOwners, boxOwners, caseReturns, boxReturns] = await Promise.all([
        Promise.all(cases.map(c => reader().ptv2.resolveOwner(p.palletId, c.id, p.palletId).catch(() => ethers.ZeroAddress))),
        Promise.all(boxes.map(b => reader().ptv2.resolveOwner(p.palletId, b.id, b.caseId || p.palletId).catch(() => ethers.ZeroAddress))),
        Promise.all(cases.map(c => reader().ptv2.getPendingReturn(c.id).catch(() => ({ from: ethers.ZeroAddress })))),
        Promise.all(boxes.map(b => reader().ptv2.getPendingReturn(b.id).catch(() => ({ from: ethers.ZeroAddress })))),
      ])
      cases.forEach((c, i) => {
        if (caseOwners[i] !== ethers.ZeroAddress && caseOwners[i].toLowerCase() === s.address.toLowerCase() && caseReturns[i].from === ethers.ZeroAddress) {
          items.push({ palletId: p.palletId, itemId: c.id, level: 1, productName: p.productName, manufacturer: p.manufacturer, label: 'Case' })
        }
      })
      boxes.forEach((b, i) => {
        if (boxOwners[i] !== ethers.ZeroAddress && boxOwners[i].toLowerCase() === s.address.toLowerCase() && boxReturns[i].from === ethers.ZeroAddress) {
          items.push({ palletId: p.palletId, itemId: b.id, level: 2, productName: p.productName, manufacturer: p.manufacturer, label: 'Box' })
        }
      })
    }
    return items
  }, [s.address])

  const incoming = useLoad(async () => {
    const pendingIds = await reader().ptv2.getPendingReturnIds()
    if (!pendingIds.length) return []
    const checks = await Promise.all(pendingIds.map(async itemId => {
      const req = await reader().ptv2.getPendingReturn(itemId)
      if (req.to.toLowerCase() !== s.address.toLowerCase()) return null
      const p = await reader().ptv2.getPallet(req.palletId)
      return { itemId, from: req.from, to: req.to, palletId: req.palletId, level: Number(req.level), reason: req.reason, requestedAt: Number(req.requestedAt), productName: p.productName }
    }))
    return checks.filter(Boolean)
  }, [s.address])

  const outgoing = useLoad(async () => {
    const pendingIds = await reader().ptv2.getPendingReturnIds()
    if (!pendingIds.length) return []
    const checks = await Promise.all(pendingIds.map(async itemId => {
      const req = await reader().ptv2.getPendingReturn(itemId)
      if (req.from.toLowerCase() !== s.address.toLowerCase()) return null
      const p = await reader().ptv2.getPallet(req.palletId)
      return { itemId, from: req.from, to: req.to, palletId: req.palletId, level: Number(req.level), reason: req.reason, requestedAt: Number(req.requestedAt), productName: p.productName }
    }))
    return checks.filter(Boolean)
  }, [s.address])

  const reloadAll = () => { ownedItems.reload(); incoming.reload(); outgoing.reload() }

  const ownedGrouped = ownedItems.data ? groupByMf(ownedItems.data) : null

  function renderOwnedItem(item) {
    return (
      <div key={item.itemId} className="card" style={{ padding: 14, marginBottom: 8 }}>
        <div className="row-between">
          <div>
            <b>{item.productName}</b> <span className="muted small">{item.label}</span>
            <div className="muted small" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>From: {d.name(item.manufacturer)} - ID: {short(item.itemId)} <CopyButton text={item.itemId} label="Copy ID" /></div>
          </div>
          <div className="row" style={{ gap: 6 }}>
            <VerifyChainButton palletId={item.palletId} productName={item.productName} />
            <Button size="sm" variant="ghost" onClick={() => setReturnModal(item)}>Request return</Button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="stack">
      {(incoming.data?.length > 0) && (
        <Card title="Incoming returns" subtitle="Items being returned to you. Accept to take ownership back.">
          {incoming.data.map(req => (
            <div key={req.itemId} className="card" style={{ padding: 14, marginBottom: 8, borderLeft: '3px solid var(--warning)' }}>
              <div className="row-between">
                <div>
                  <b>{req.productName}</b> <span className="muted small">{levelLabel(req.level)}</span>
                  <div className="muted small">From: {d.name(req.from)} - {fmtDate(req.requestedAt)}</div>
                  <div className="muted small">Reason: {req.reason}</div>
                  <div className="muted small" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>ID: {short(req.itemId)} <CopyButton text={req.itemId} label="Copy ID" /></div>
                </div>
                <div className="row" style={{ gap: 6 }}>
                  <VerifyChainButton palletId={req.palletId} productName={req.productName} />
                  <Button size="sm" loading={busy === 'v2accept:' + req.itemId.slice(0, 10)} onClick={() => {
                    run('v2accept:' + req.itemId.slice(0, 10), () => s.write.ptv2.acceptReturn(req.itemId), {
                      success: `Return accepted from ${d.name(req.from)}.`, onDone: reloadAll,
                    })
                  }}>Accept</Button>
                </div>
              </div>
            </div>
          ))}
        </Card>
      )}

      {(outgoing.data?.length > 0) && (
        <Card title="Pending returns" subtitle="Returns you requested, waiting for acceptance.">
          {outgoing.data.map(req => (
            <div key={req.itemId} className="card" style={{ padding: 14, marginBottom: 8 }}>
              <div className="row-between">
                <div>
                  <b>{req.productName}</b> <span className="muted small">{levelLabel(req.level)}</span>
                  <div className="muted small">To: {d.name(req.to)} - {fmtDate(req.requestedAt)}</div>
                  <div className="muted small">Reason: {req.reason}</div>
                </div>
                <Button size="sm" variant="ghost" loading={busy === 'v2cancel:' + req.itemId.slice(0, 10)} onClick={() => {
                  run('v2cancel:' + req.itemId.slice(0, 10), () => s.write.ptv2.cancelReturn(req.itemId), {
                    success: 'Return cancelled.', onDone: reloadAll,
                  })
                }}>Cancel</Button>
              </div>
            </div>
          ))}
        </Card>
      )}

      <Card title="Request a return" subtitle="Send items back up the supply chain. The recipient must accept."
        actions={<Button variant="ghost" size="sm" onClick={reloadAll}>Refresh</Button>}>
        {ownedItems.loading ? <Loading /> : ownedItems.error ? <Alert type="error">{ownedItems.error}</Alert>
          : !ownedItems.data?.length ? <Empty icon="📦" title="No items to return">Items transferred to you will appear here.</Empty>
          : ownedGrouped.length > 1 ? ownedGrouped.map(([addr, items]) => (
            <MfGroup key={addr} address={addr} d={d}>
              {items.map(renderOwnedItem)}
            </MfGroup>
          )) : ownedItems.data.map(renderOwnedItem)}
      </Card>
      {returnModal && (
        <ReturnModal
          item={returnModal}
          busy={busy}
          onReturn={async (item, to, reason) => {
            const p = await reader().ptv2.getPallet(item.palletId)
            const tree = await ensureTree(item.palletId, p.ipfsCID, s.signer)
            if (!tree) { alert('Tree data not found on IPFS or locally.'); return }
            const proof = getProof(tree, item.itemId)
            await run('v2return:' + item.itemId.slice(0, 10), () => s.write.ptv2.requestReturn(
              item.palletId, item.itemId, proof.level, proof.parentId, proof.proof, to, reason
            ), {
              success: `Return requested. Waiting for ${d.name(to)} to accept.`,
              onDone: () => { setReturnModal(null); reloadAll() },
            })
          }}
          onClose={() => setReturnModal(null)}
        />
      )}
    </div>
  )
}

export function V2RecallPanel({ onAccepted }) {
  const s = useSession()
  const d = useDirectory()
  const { run, busy } = useTx()

  const incoming = useLoad(async () => {
    const pendingIds = await reader().ptv2.getPendingReturnIds()
    if (!pendingIds.length) return []
    const checks = await Promise.all(pendingIds.map(async itemId => {
      const req = await reader().ptv2.getPendingReturn(itemId)
      if (req.to.toLowerCase() !== s.address.toLowerCase()) return null
      const p = await reader().ptv2.getPallet(req.palletId)
      return { itemId, from: req.from, to: req.to, palletId: req.palletId, level: Number(req.level), reason: req.reason, requestedAt: Number(req.requestedAt), productName: p.productName }
    }))
    return checks.filter(Boolean)
  }, [s.address])

  return (
    <div className="stack">
      <Card title="Incoming returns" subtitle="Items being returned to you. Accept to take ownership back."
        actions={<Button variant="ghost" size="sm" onClick={incoming.reload}>Refresh</Button>}>
        {incoming.loading ? <Loading /> : incoming.error ? <Alert type="error">{incoming.error}</Alert>
          : !incoming.data?.length ? <Empty icon="📦" title="No pending returns">When a distributor or retailer returns an item, it will appear here for you to accept.</Empty>
          : incoming.data.map(req => (
            <div key={req.itemId} className="card" style={{ padding: 14, marginBottom: 8, borderLeft: '3px solid var(--warning, #f59e0b)' }}>
              <div className="row-between">
                <div>
                  <b>{req.productName}</b> <span className="muted small">{levelLabel(req.level)}</span>
                  <div className="muted small">From: {d.name(req.from)} - {fmtDate(req.requestedAt)}</div>
                  <div className="muted small">Reason: {req.reason}</div>
                  <div className="muted small" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>ID: {short(req.itemId)} <CopyButton text={req.itemId} label="Copy ID" /></div>
                </div>
                <div className="row" style={{ gap: 6 }}>
                  <VerifyChainButton palletId={req.palletId} productName={req.productName} />
                  <Button size="sm" loading={busy === 'v2accept:' + req.itemId.slice(0, 10)} onClick={() => {
                    run('v2accept:' + req.itemId.slice(0, 10), () => s.write.ptv2.acceptReturn(req.itemId), {
                      success: `Return accepted from ${d.name(req.from)}.`, onDone: () => { incoming.reload(); onAccepted?.() },
                    })
                  }}>Accept return</Button>
                </div>
              </div>
            </div>
          ))}
      </Card>
    </div>
  )
}

function ReturnModal({ item, busy, onReturn, onClose }) {
  const d = useDirectory()
  const [reason, setReason] = useState('')
  const [to, setTo] = useState(item.manufacturer)

  const mf = item.manufacturer
  const distributors = d.byRole('DS').map(e => e.address).filter(a => a.toLowerCase() !== mf.toLowerCase())
  const candidates = [mf, ...distributors]

  return (
    <Modal title={`Return - ${item.productName} (${item.label})`} onClose={onClose} width={500}>
      <div className="stack" style={{ gap: 12 }}>
        <div>
          <div className="kv-item"><div className="kv-k">Item</div><div className="kv-v" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>{short(item.itemId)} <CopyButton text={item.itemId} label="Copy ID" /></div></div>
        </div>
        <Field label="Return to *">
          <select className="input" value={to} onChange={e => setTo(e.target.value)}>
            {candidates.map(a => <option key={a} value={a}>{d.name(a)}</option>)}
          </select>
        </Field>
        <Field label="Reason for return *">
          <textarea className="input" rows={3} placeholder="e.g. Damaged in transit, quality issue, contamination..." value={reason} onChange={e => setReason(e.target.value)} maxLength={200} />
        </Field>
        <p className="faint small">The recipient must accept this return before ownership transfers.</p>
        <div className="row-between">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={!reason.trim() || !to} loading={!!busy} onClick={() => onReturn(item, to, reason.trim())}>
            Request return
          </Button>
        </div>
      </div>
    </Modal>
  )
}

function RecallModal({ item, busy, onRecall, onClose }) {
  const d = useDirectory()
  const [reason, setReason] = useState('')

  return (
    <Modal title={`Recall - ${item.productName} (${item.label})`} onClose={onClose} width={500}>
      <div className="stack" style={{ gap: 12 }}>
        <div>
          <div className="kv-item"><div className="kv-k">Item</div><div className="kv-v" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>{short(item.itemId)} <CopyButton text={item.itemId} label="Copy ID" /></div></div>
          <div className="kv-item"><div className="kv-k">Currently held by</div><div className="kv-v">{d.name(item.currentOwner)}</div></div>
        </div>
        <Field label="Reason for recall *">
          <textarea className="input" rows={3} placeholder="e.g. Safety recall, contamination risk, quality defect..." value={reason} onChange={e => setReason(e.target.value)} maxLength={200} />
        </Field>
        <Alert type="warning">Force recall immediately transfers ownership back to you without the holder's consent.</Alert>
        <div className="row-between">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button disabled={!reason.trim()} loading={!!busy} onClick={() => onRecall(item, reason.trim())}>
            Force recall
          </Button>
        </div>
      </div>
    </Modal>
  )
}
