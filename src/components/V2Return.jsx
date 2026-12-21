import { useState } from 'react'
import { ethers } from 'ethers'
import { reader } from '../lib/chain'
import { useDirectory, useLoad, useSession, useTx } from '../lib/app'
import { short, fmtDate } from '../lib/format'
import { getProof, levelLabel } from '../lib/merkle'
import { ensureTree, groupByMf, MfGroup } from './V2Transfer'
import { VerifyChainButton } from './V2History'
import { Alert, Button, Card, Empty, Field, Loading, Modal } from './ui'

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

export function RecallButton({ palletId, itemId, productName, currentOwner, onDone }) {
  const s = useSession()
  const d = useDirectory()
  const { run, busy } = useTx()
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')

  async function doRecall() {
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

  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>Recall</Button>
      {open && (
        <Modal title={`Recall - ${productName}`} onClose={() => setOpen(false)} width={450}>
          <div className="stack" style={{ gap: 12 }}>
            <div className="kv-item"><div className="kv-k">Currently held by</div><div className="kv-v">{d.name(currentOwner)}</div></div>
            <Field label="Reason for recall *">
              <textarea className="input" rows={3} placeholder="e.g. Safety recall, contamination risk..." value={reason} onChange={e => setReason(e.target.value)} maxLength={200} />
            </Field>
            <Alert type="warning">Force recall immediately transfers ownership back to you without the holder's consent.</Alert>
            <div className="row-between">
              <Button variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
              <Button disabled={!reason.trim()} loading={!!busy} onClick={doRecall}>Force recall</Button>
            </div>
          </div>
        </Modal>
      )}
    </>
  )
}

export function ReturnButton({ palletId, itemId, level, productName, manufacturer }) {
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
      onDone: () => setOpen(false),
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
            <div className="muted small">From: {d.name(item.manufacturer)} - ID: {short(item.itemId)}</div>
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
                  <div className="muted small">ID: {short(req.itemId)}</div>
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

export function V2RecallPanel() {
  const s = useSession()
  const d = useDirectory()
  const { run, busy } = useTx()
  const [recallModal, setRecallModal] = useState(null)

  const recallable = useLoad(async () => {
    const palletIds = await reader().ptv2.getManufacturerPallets(s.address)
    if (!palletIds.length) return []
    const rows = await Promise.all(palletIds.map(id => reader().ptv2.getPallet(id)))
    const items = []
    for (let i = 0; i < rows.length; i++) {
      const p = rows[i]
      const palletId = palletIds[i]
      const tree = await ensureTree(palletId, p.ipfsCID, s.signer)
      if (!tree) continue

      const [palletOwner, palletReturn] = await Promise.all([
        reader().ptv2.getItemOwner(palletId),
        reader().ptv2.getPendingReturn(palletId).catch(() => ({ from: ethers.ZeroAddress })),
      ])
      const palletHasPendingReturn = palletReturn.from !== ethers.ZeroAddress
      if (palletOwner.toLowerCase() !== s.address.toLowerCase() && palletOwner !== ethers.ZeroAddress && !palletHasPendingReturn) {
        items.push({ palletId, itemId: palletId, level: 0, productName: p.productName, currentOwner: palletOwner, label: 'Pallet' })
      }

      const cases = tree.cases || []
      const [caseOwners, caseReturns] = await Promise.all([
        Promise.all(cases.map(c => reader().ptv2.getItemOwner(c.id))),
        Promise.all(cases.map(c => reader().ptv2.getPendingReturn(c.id).catch(() => ({ from: ethers.ZeroAddress })))),
      ])
      cases.forEach((c, j) => {
        if (caseOwners[j] !== ethers.ZeroAddress && caseOwners[j].toLowerCase() !== s.address.toLowerCase() && caseReturns[j].from === ethers.ZeroAddress) {
          items.push({ palletId, itemId: c.id, level: 1, productName: p.productName, currentOwner: caseOwners[j], label: 'Case' })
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

  const reloadAll = () => { recallable.reload(); incoming.reload() }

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
                  <div className="muted small">ID: {short(req.itemId)}</div>
                </div>
                <Button size="sm" loading={busy === 'v2accept:' + req.itemId.slice(0, 10)} onClick={() => {
                  run('v2accept:' + req.itemId.slice(0, 10), () => s.write.ptv2.acceptReturn(req.itemId), {
                    success: `Return accepted from ${d.name(req.from)}.`, onDone: reloadAll,
                  })
                }}>Accept</Button>
              </div>
            </div>
          ))}
        </Card>
      )}

      <Card title="Force recall" subtitle="As the manufacturer, you can recall any item from anyone downstream."
        actions={<Button variant="ghost" size="sm" onClick={reloadAll}>Refresh</Button>}>
        {recallable.loading ? <Loading /> : recallable.error ? <Alert type="error">{recallable.error}</Alert>
          : !recallable.data?.length ? <Empty icon="📦" title="No items downstream">All items are with you or have no tree data loaded.</Empty>
          : recallable.data.map(item => (
            <div key={item.itemId} className="card" style={{ padding: 14, marginBottom: 8 }}>
              <div className="row-between">
                <div>
                  <b>{item.productName}</b> <span className="muted small">{item.label}</span>
                  <div className="muted small">Held by: {d.name(item.currentOwner)} - ID: {short(item.itemId)}</div>
                </div>
                <div className="row" style={{ gap: 6 }}>
                  <VerifyChainButton palletId={item.palletId} productName={item.productName} />
                  <Button size="sm" variant="ghost" onClick={() => setRecallModal(item)}>Recall</Button>
                </div>
              </div>
            </div>
          ))}
      </Card>
      {recallModal && (
        <RecallModal
          item={recallModal}
          busy={busy}
          onRecall={async (item, reason) => {
            const p = await reader().ptv2.getPallet(item.palletId)
            const tree = await ensureTree(item.palletId, p.ipfsCID, s.signer)
            if (!tree) { alert('Tree data not found on IPFS or locally.'); return }
            const proof = getProof(tree, item.itemId)
            await run('v2recall:' + item.itemId.slice(0, 10), () => s.write.ptv2.recallItem(
              item.palletId, item.itemId, proof.level, proof.parentId, proof.proof, reason
            ), {
              success: `Item recalled from ${d.name(item.currentOwner)}.`,
              onDone: () => { setRecallModal(null); reloadAll() },
            })
          }}
          onClose={() => setRecallModal(null)}
        />
      )}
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
          <div className="kv-item"><div className="kv-k">Item</div><div className="kv-v">{short(item.itemId)}</div></div>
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
          <div className="kv-item"><div className="kv-k">Item</div><div className="kv-v">{short(item.itemId)}</div></div>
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
