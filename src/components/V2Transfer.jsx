import { useEffect, useState } from 'react'
import { ethers } from 'ethers'
import { reader, grantIPFSAccess } from '../lib/chain'
import { useDirectory, useLoad, useSession, useTx } from '../lib/app'
import { short, errMsg } from '../lib/format'
import { getMultiProof, getProof, deserializePallet } from '../lib/merkle'
import { loadPalletTree, savePalletTree } from '../lib/v2store'
import { fetchPlainJSON, fetchHybridDecryptedJSON } from '../lib/ipfs'
import { loadMyDEK } from '../lib/chain'
import { useActiveLicensees } from './Licences'
import { VerifyChainButton, ProductDetailsButton } from './V2History'
import { ReturnButton, RecallButton } from './V2Return'
import { Alert, Button, Card, CopyButton, Empty, Loading, SearchBar, useToast } from './ui'

function parseIpfsPointer(ipfsCID) {
  if (!ipfsCID) return null
  try {
    const o = JSON.parse(ipfsCID)
    if (o && o.cid && o.v === 2) return { cid: o.cid, iv: o.iv, sha: o.sha, v: 2 }
  } catch {}
  return null
}

export async function ensureTree(palletId, ipfsCID, signer) {
  let tree = loadPalletTree(palletId)
  if (tree) return tree
  if (!ipfsCID) return null
  try {
    const ptr = parseIpfsPointer(ipfsCID)
    let data
    if (ptr) {
      if (!signer) return null
      const dek = await loadMyDEK(signer, ptr.cid)
      if (!dek) {
        console.warn('No decryption key found for CID', ptr.cid, '- key may not have been granted yet')
        return null
      }
      data = await fetchHybridDecryptedJSON(dek, ptr)
    } else {
      data = await fetchPlainJSON(ipfsCID)
    }
    if (data) {
      tree = deserializePallet(data)
      savePalletTree(palletId, data)
      return tree
    }
  } catch (err) {
    console.warn('ensureTree failed for', palletId, err)
  }
  return null
}

export { parseIpfsPointer }

export function V2TransferPanel({ onLoaded, refreshKey }) {
  const s = useSession()
  const d = useDirectory()
  const partners = useActiveLicensees()
  const { run, busy } = useTx()
  const toast = useToast()

  const pallets = useLoad(async () => {
    const allIds = await reader().ptv2.getAllPalletIds()
    if (!allIds.length) return []
    const rows = await Promise.all(allIds.map(id => reader().ptv2.getPallet(id)))
    const normed = rows.filter(r => r.manufacturer !== ethers.ZeroAddress).map(normPallet)

    const checks = await Promise.all(normed.map(async p => {
      const [owner, pending] = await Promise.all([
        reader().ptv2.resolveOwner(p.palletId, p.palletId, ethers.ZeroHash),
        reader().ptv2.getPendingTransfer(p.palletId),
      ])
      return { p, owner, pending }
    }))

    const result = []
    for (const { p, owner, pending } of checks) {
      const isMyPallet = owner.toLowerCase() === s.address.toLowerCase()
      const isPendingToMe = pending.to.toLowerCase() === s.address.toLowerCase()
      if (isPendingToMe && !isMyPallet) continue

      if (!isMyPallet) {
        const tree = await ensureTree(p.palletId, p.ipfsCID, s.signer)
        if (!tree) continue
        const cases = tree.cases || []
        const caseOwners = await Promise.all(cases.map(c => reader().ptv2.getItemOwner(c.id)))
        if (!caseOwners.some(o => o.toLowerCase() === s.address.toLowerCase())) continue
      }

      const [status, pendingReturn] = await Promise.all([
        reader().ptv2.getItemStatus(p.palletId, p.palletId, ethers.ZeroHash),
        reader().ptv2.getPendingReturn(p.palletId).catch(() => ({ from: ethers.ZeroAddress })),
      ])

      p.hasPendingReturn = pendingReturn.from !== ethers.ZeroAddress
      p.returnTo = pendingReturn.to !== ethers.ZeroAddress ? pendingReturn.to : null
      p.status = Number(status.status)
      p.holder = status.holder
      p.pendingTo = status.pendingTo
      p.isMyPallet = isMyPallet

      const tree = await ensureTree(p.palletId, p.ipfsCID, s.signer)

      if (isMyPallet && tree) {
        const cases = tree.cases || []
        if (cases.length) {
          const [owners, pendings] = await Promise.all([
            Promise.all(cases.map(c => reader().ptv2.getItemOwner(c.id))),
            Promise.all(cases.map(c => reader().ptv2.getPendingTransfer(c.id))),
          ])
          let inTransit = 0, delivered = 0
          owners.forEach((co, i) => {
            if (pendings[i].from.toLowerCase() === s.address.toLowerCase()) inTransit++
            else if (co !== ethers.ZeroAddress && co.toLowerCase() !== s.address.toLowerCase()) delivered++
          })
          p.inTransitCases = inTransit
          p.deliveredCases = delivered
          p.shippedCases = inTransit + delivered
        }
      }

      p.expiryDate = tree?.productDetails?.expiryDate || tree?.publicDetails?.expiryDate || null

      result.push(p)
    }
    return result
  }, [s.address, refreshKey])

  async function batchTransferItems(pallet, itemIds, to) {
    const p = await reader().ptv2.getPallet(pallet.palletId)
    const tree = await ensureTree(pallet.palletId, p.ipfsCID, s.signer)
    if (!tree) { alert('Tree data not found on IPFS or locally.'); return }
    const ptr = parseIpfsPointer(p.ipfsCID)
    const encCid = ptr?.cid || tree?.encryptedDetails?.cid
    let keyGranted = false
    if (encCid) {
      const keyToast = toast.show({ type: 'pending', text: 'Sharing decryption key with recipient...', sticky: true })
      try {
        await grantIPFSAccess(s.signer, encCid, to)
        keyGranted = true
        toast.update(keyToast, { type: 'success', text: 'Decryption key shared with recipient.', sticky: false })
      } catch (e) {
        toast.update(keyToast, { type: 'error', text: 'Could not share decryption key: ' + errMsg(e), sticky: false })
      }
    }
    const mp = getMultiProof(tree, itemIds)
    await run('v2batch:' + pallet.palletId.slice(0, 10), () => s.write.ptv2.batchInitiateTransfer(
      pallet.palletId, mp.items, mp.proof, mp.proofFlags, to
    ), {
      success: `${itemIds.length} case(s) transfer initiated to ${d.name(to)}.`
        + (encCid && !keyGranted ? ' (Warning: could not share decryption key)' : ''),
      onDone: () => pallets.reload(),
    })
  }

  const [search, setSearch] = useState('')
  const q = search.toLowerCase().trim()
  const filtered = pallets.data ? (q ? pallets.data.filter(p => p.productName.toLowerCase().includes(q) || p.batchNumber.toLowerCase().includes(q) || p.palletId.toLowerCase().includes(q)) : pallets.data) : null
  const grouped = filtered ? groupByMf(filtered) : null

  useEffect(() => { if (pallets.data) onLoaded?.(pallets.data.length) }, [pallets.data])

  return (
    <div className="stack">
      <Card title="Your pallets" subtitle="Pallets you received from manufacturers. Open a pallet to select cases and send them to a retailer."
        actions={<Button variant="ghost" size="sm" onClick={pallets.reload}>Refresh</Button>}>
        <SearchBar value={search} onChange={setSearch} placeholder="Search by product name, batch, or ID..." />
        {pallets.loading ? <Loading /> : pallets.error ? <Alert type="error">{pallets.error}</Alert>
          : !filtered?.length ? <Empty icon="📦" title={q ? 'No matching pallets' : 'No pallets yet'}>{q ? 'Try a different search term.' : 'Pallets you receive from manufacturers will appear here after you accept them.'}</Empty>
          : grouped ? grouped.map(([mfAddr, items]) => (
            <MfGroup key={mfAddr} address={mfAddr} d={d} count={items.length}>
              {items.map(p => <PalletCard key={p.palletId} p={p} s={s} d={d} partners={partners.data || []} onTransfer={batchTransferItems} busy={busy} onReload={pallets.reload} />)}
            </MfGroup>
          )) : filtered.map(p => <PalletCard key={p.palletId} p={p} s={s} d={d} partners={partners.data || []} onTransfer={batchTransferItems} busy={busy} onReload={pallets.reload} />)}
      </Card>
    </div>
  )
}

export function MfGroup({ address, d, children, count }) {
  const who = d.get(address)
  const name = who?.company || d.name(address)
  const role = who?.role || 'Partner'
  const initial = name.charAt(0).toUpperCase()
  const colors = ['#3b82f6', '#10b981', '#f59e0b', '#8b5cf6', '#ef4444', '#06b6d4', '#ec4899']
  const color = colors[address.charCodeAt(address.length - 1) % colors.length]
  return (
    <div style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 14, marginBottom: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
        <div style={{ width: 36, height: 36, borderRadius: '50%', background: color, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', fontWeight: 700, fontSize: 16, flexShrink: 0 }}>{initial}</div>
        <div style={{ flex: 1 }}>
          <div style={{ fontWeight: 600 }}>{name}</div>
          <div className="muted small">{role}</div>
        </div>
        {count != null && (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 10px', borderRadius: 12, fontSize: 12, fontWeight: 600, color: '#fff', background: '#10b981' }}>
            Active {count}
          </span>
        )}
      </div>
      {children}
    </div>
  )
}

function PalletCard({ p, s, d, partners, onTransfer, busy, onReload }) {
  const [open, setOpen] = useState(false)
  const [selectedItems, setSelectedItems] = useState([])
  const [availableCases, setAvailableCases] = useState(null)
  const [deliveredCases, setDeliveredCases] = useState(null)
  const [caseRefresh, setCaseRefresh] = useState(0)
  const [recallAllReason, setRecallAllReason] = useState('')
  const [recallingAll, setRecallingAll] = useState(false)
  const [to, setTo] = useState('')

  const isExpired = p.expiryDate && new Date(p.expiryDate) < new Date()
  const isMine = p.manufacturer.toLowerCase() === s.address.toLowerCase()
  const notInTransit = p.status !== 1
  const canOpen = notInTransit && p.numCases > 0 && !p.hasPendingReturn

  useEffect(() => {
    if (!open) return
    const tree = loadPalletTree(p.palletId)
    const cases = tree?.cases || []
    if (!cases.length) { setAvailableCases([]); setDeliveredCases([]); return }
    ;(async () => {
      const allUnits = tree.units || []
      const checks = await Promise.all(cases.map(async (c, i) => {
        const [owner, pt] = await Promise.all([
          reader().ptv2.getItemOwner(c.id),
          reader().ptv2.getPendingTransfer(c.id),
        ])
        const mine = owner === ethers.ZeroAddress
          ? p.isMyPallet
          : owner.toLowerCase() === s.address.toLowerCase()
        const pendingOut = pt.from.toLowerCase() === s.address.toLowerCase()
        const deliveredTo = (!mine && !pendingOut && owner !== ethers.ZeroAddress) ? owner : null
        const pendingTo = pendingOut ? pt.to : null
        return { ...c, mine, pendingOut, pendingTo, owner, deliveredTo, idx: i + 1 }
      }))
      const available = checks.filter(c => c.mine && !c.pendingOut)
      for (const c of available) {
        const caseUnits = allUnits.filter(u => u.caseId === c.id)
        if (caseUnits.length) {
          const saleInfos = await Promise.all(caseUnits.map(u => reader().ptv2.getSaleInfo(u.id).catch(() => null)))
          const sold = []
          saleInfos.forEach((info, j) => {
            if (info && Number(info.count) > 0) sold.push({ id: caseUnits[j].id, serial: caseUnits[j].serial })
          })
          c.totalUnits = caseUnits.length
          c.soldUnits = sold
        }
      }
      setAvailableCases(available)
      const delivered = checks.filter(c => c.deliveredTo || c.pendingOut)
      for (const c of delivered) {
        const caseUnits = allUnits.filter(u => u.caseId === c.id)
        if (caseUnits.length) {
          const saleInfos = await Promise.all(caseUnits.map(u => reader().ptv2.getSaleInfo(u.id).catch(() => null)))
          const sold = []
          saleInfos.forEach((info, j) => {
            if (info && Number(info.count) > 0) sold.push({ id: caseUnits[j].id, serial: caseUnits[j].serial, count: Number(info.count) })
          })
          c.totalUnits = caseUnits.length
          c.soldUnits = sold
        }
      }
      setDeliveredCases(delivered)
    })()
  }, [open, p.palletId, caseRefresh])

  const toggleItem = id => setSelectedItems(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id])
  const selectAll = () => { if (!availableCases) return; const selectable = availableCases.filter(c => !(c.soldUnits?.length > 0 && c.soldUnits.length === c.totalUnits)).map(c => c.id); setSelectedItems(prev => prev.length === selectable.length ? [] : selectable) }

  const handleTransfer = () => {
    if (!to || !selectedItems.length) return
    onTransfer(p, selectedItems, to)
    setSelectedItems([])
    setOpen(false)
  }

  async function handleRecallAll() {
    if (!deliveredCases?.length) return
    const hasDelivered = deliveredCases.some(c => !c.pendingOut)
    if (hasDelivered && !recallAllReason.trim()) return
    setRecallingAll(true)
    const tree = loadPalletTree(p.palletId)
    for (const c of deliveredCases) {
      try {
        if (c.pendingOut) {
          const tx = await s.write.ptv2.cancelTransfer(c.id)
          await tx.wait()
        } else {
          const proof = getProof(tree, c.id)
          const tx = await s.write.ptv2.recallItem(p.palletId, c.id, proof.level, proof.parentId, proof.proof, recallAllReason.trim())
          await tx.wait()
        }
      } catch (e) { console.error('Recall failed for', c.id, e) }
    }
    setRecallingAll(false)
    setRecallAllReason('')
    setCaseRefresh(k => k + 1)
    onReload()
  }

  return (
    <div className="card" style={{ padding: 14, marginBottom: 8, border: open ? '2px solid var(--accent, #3b82f6)' : undefined }}>
      {/* Pallet header */}
      <div className="row-between">
        <div>
          <b>{p.productName}</b> <span className="muted small">Batch: {p.batchNumber}</span>
          <div className="muted small">{p.numCases} cases / {p.numBoxes} boxes / {p.numUnits} units - by {d.name(p.manufacturer)}</div>
          <div className="muted small" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>ID: {short(p.palletId)} <CopyButton text={p.palletId} label="Copy pallet ID" /></div>
          <div style={{ display: 'flex', gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
            {p.hasPendingReturn ? (
              <span style={{ display: 'inline-block', padding: '2px 8px', borderRadius: 12, fontSize: 11, fontWeight: 600, color: '#fff', background: '#f59e0b' }}>Return pending{p.returnTo ? ` to ${d.name(p.returnTo)}` : ''}</span>
            ) : (
              <StatusBadge status={p.status} holder={p.holder} pendingTo={p.pendingTo} me={s.address} d={d} shippedCases={p.shippedCases} numCases={p.numCases} inTransitCases={p.inTransitCases || 0} deliveredCases={p.deliveredCases || 0} />
            )}
            {p.expiryDate && (
              <span style={{ display: 'inline-block', padding: '2px 8px', borderRadius: 12, fontSize: 11, fontWeight: 600, color: '#fff', background: isExpired ? '#ef4444' : '#10b981' }}>
                {isExpired ? `Expired (${p.expiryDate})` : `Expires ${p.expiryDate}`}
              </span>
            )}
          </div>
        </div>
        <div className="row" style={{ gap: 6 }}>
          <VerifyChainButton palletId={p.palletId} productName={p.productName} />
          <ProductDetailsButton palletId={p.palletId} productName={p.productName} />
          {!isMine && p.status !== 1 && !p.hasPendingReturn && <ReturnButton palletId={p.palletId} itemId={p.palletId} level={0} productName={p.productName} manufacturer={p.manufacturer} onDone={onReload} />}
          {canOpen && (
            <Button size="sm" variant={open ? 'ghost' : 'primary'} onClick={() => { setOpen(!open); setSelectedItems([]) }}>
              {open ? 'Close' : 'Open pallet'}
            </Button>
          )}
        </div>
      </div>

      {/* Expanded: unified pallet view with available + shipped cases */}
      {open && (
        <div style={{ marginTop: 12, padding: '12px 0 0', borderTop: '1px solid var(--border)' }}>
          {availableCases === null ? <Loading /> : (
            <>
              {/* Available cases to ship */}
              {availableCases.length > 0 && (
                <div style={{ marginBottom: deliveredCases?.length ? 16 : 0 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                    <span style={{ fontSize: 13, fontWeight: 600 }}>Ready to ship ({availableCases.length})</span>
                    {availableCases.length > 1 && <Button size="sm" variant="ghost" onClick={selectAll}>{selectedItems.length === availableCases.filter(c => !(c.soldUnits?.length > 0 && c.soldUnits.length === c.totalUnits)).length ? 'Deselect all' : 'Select all'}</Button>}
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 6, marginBottom: 8 }}>
                    {availableCases.map(c => {
                      const checked = selectedItems.includes(c.id)
                      const allSold = c.soldUnits?.length > 0 && c.soldUnits.length === c.totalUnits
                      return (
                        <label key={c.id} style={{
                          display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px',
                          borderRadius: 8, cursor: allSold ? 'not-allowed' : 'pointer', opacity: allSold ? 0.6 : 1,
                          border: checked ? '2px solid var(--accent, #3b82f6)' : '1px solid var(--border)',
                          background: allSold ? 'rgba(239,68,68,0.04)' : checked ? 'var(--accent-bg, rgba(59,130,246,0.08))' : 'transparent',
                        }}>
                          <input type="checkbox" checked={checked} onChange={() => !allSold && toggleItem(c.id)} disabled={allSold} />
                          <div style={{ flex: 1 }}>
                            <div style={{ fontWeight: 600, fontSize: 13 }}>
                              Case {c.idx}
                              {c.soldUnits?.length > 0 && <span style={{ marginLeft: 6, fontSize: 10, fontWeight: 600, color: '#ef4444' }}>{c.soldUnits.length}/{c.totalUnits} sold</span>}
                            </div>
                            <div className="muted" style={{ fontSize: 11, display: 'flex', alignItems: 'center', gap: 4 }}>{short(c.id)} <CopyButton text={c.id} label="Copy case ID" /></div>
                            {c.soldUnits?.length > 0 && c.soldUnits.map(u => (
                              <div key={u.id} className="muted" style={{ fontSize: 10, display: 'flex', alignItems: 'center', gap: 3, marginTop: 1 }}>
                                Unit {u.serial}: {short(u.id)} <span style={{ padding: '0 4px', borderRadius: 6, fontSize: 9, fontWeight: 600, color: '#fff', background: '#ef4444' }}>Sold</span>
                              </div>
                            ))}
                          </div>
                        </label>
                      )
                    })}
                  </div>
                  {selectedItems.length > 0 && (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '10px 0 0', borderTop: '1px solid var(--border)' }}>
                      <select className="select" style={{ flex: 1 }} value={to} onChange={e => setTo(e.target.value)}>
                        <option value="">Select retailer...</option>
                        {partners.map(pr => <option key={pr.holder} value={pr.holder}>{d.name(pr.holder)} ({short(pr.holder)})</option>)}
                      </select>
                      <Button size="sm" variant="primary" disabled={!to || !!busy} loading={busy === 'v2batch:' + p.palletId.slice(0, 10)} onClick={handleTransfer}>
                        Send {selectedItems.length} case(s)
                      </Button>
                    </div>
                  )}
                </div>
              )}

              {/* Shipped cases with status + recall */}
              {deliveredCases?.length > 0 && (
                <div>
                  <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>Shipped ({deliveredCases.length})</div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 6, marginBottom: 8 }}>
                    {deliveredCases.map(c => (
                      <div key={c.id} style={{ padding: '8px 10px', borderRadius: 8, border: '1px solid var(--border)' }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                            <div>
                              <div style={{ fontWeight: 600, fontSize: 13 }}>
                                Case {c.idx}
                                {c.soldUnits?.length > 0 && <span style={{ marginLeft: 6, fontSize: 10, fontWeight: 600, color: '#ef4444' }}>{c.soldUnits.length}/{c.totalUnits} sold</span>}
                              </div>
                              <div className="muted" style={{ fontSize: 11, display: 'flex', alignItems: 'center', gap: 4 }}>{short(c.id)} <CopyButton text={c.id} label="Copy case ID" /></div>
                            </div>
                            <span style={{
                              display: 'inline-block', padding: '2px 8px', borderRadius: 12,
                              fontSize: 11, fontWeight: 600, color: '#fff',
                              background: c.pendingOut ? '#f59e0b' : '#3b82f6',
                            }}>
                              {c.pendingOut ? `In transit to ${d.name(c.pendingTo)}` : `At ${d.name(c.deliveredTo)}`}
                            </span>
                          </div>
                          {p.isMyPallet && (
                            <RecallButton palletId={p.palletId} itemId={c.id} productName={p.productName} currentOwner={c.pendingOut ? c.pendingTo : c.deliveredTo} pendingTransfer={!!c.pendingOut} onDone={() => { setCaseRefresh(k => k + 1); onReload() }} />
                          )}
                        </div>
                        {c.soldUnits?.length > 0 && (
                          <div style={{ marginTop: 4 }}>
                            {c.soldUnits.map(u => (
                              <div key={u.id} className="muted" style={{ fontSize: 10, display: 'flex', alignItems: 'center', gap: 3, marginTop: 1 }}>
                                Unit {u.serial}: {short(u.id)} <CopyButton text={u.id} label="Copy unit ID" />
                                <span style={{ padding: '0 4px', borderRadius: 6, fontSize: 9, fontWeight: 600, color: '#fff', background: '#ef4444' }}>Sold{u.count > 1 ? ` ${u.count}x` : ''}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                  {p.isMyPallet && deliveredCases.length > 1 && (
                    <div style={{ padding: '10px 0 0', borderTop: '1px solid var(--border)' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        {deliveredCases.some(c => !c.pendingOut) && (
                          <input className="input" style={{ flex: 1 }} placeholder="Reason for recall (required for delivered cases)..." value={recallAllReason} onChange={e => setRecallAllReason(e.target.value)} maxLength={200} />
                        )}
                        <Button size="sm" variant="danger" loading={recallingAll} disabled={deliveredCases.some(c => !c.pendingOut) && !recallAllReason.trim()} onClick={handleRecallAll}>
                          Recall all ({deliveredCases.length})
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Empty state */}
              {!availableCases.length && !deliveredCases?.length && (
                <p className="muted small">No cases found in this pallet.</p>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}

export function groupByMf(pallets) {
  const m = new Map()
  for (const p of pallets) {
    const k = p.manufacturer.toLowerCase()
    if (!m.has(k)) m.set(k, [])
    m.get(k).push(p)
  }
  return [...m.entries()]
}

export function groupByFrom(items) {
  const m = new Map()
  for (const item of items) {
    const k = item.from.toLowerCase()
    if (!m.has(k)) m.set(k, [])
    m.get(k).push(item)
  }
  return [...m.entries()]
}

function StatusBadge({ status, holder, pendingTo, me, d, shippedCases, numCases, inTransitCases, deliveredCases }) {
  const isMe = holder?.toLowerCase() === me?.toLowerCase()
  const pendingIsMe = pendingTo?.toLowerCase() === me?.toLowerCase()

  const badges = []

  if (status === 1 && pendingTo !== ethers.ZeroAddress) {
    badges.push({ label: pendingIsMe ? 'Incoming - accept to receive' : `Shipped to ${d.name(pendingTo)}`, color: '#f59e0b' })
  } else if (status === 2 || status === 0) {
    if (isMe) {
      const allShipped = shippedCases > 0 && shippedCases >= numCases
      if (allShipped) {
        if (inTransitCases > 0 && deliveredCases > 0) {
          badges.push({ label: `${deliveredCases} case(s) delivered`, color: '#3b82f6' })
          badges.push({ label: `${inTransitCases} in transit`, color: '#f59e0b' })
        } else if (inTransitCases > 0) {
          badges.push({ label: `All cases in transit`, color: '#f59e0b' })
        } else {
          badges.push({ label: `All cases shipped`, color: '#3b82f6' })
        }
      } else if (shippedCases > 0 && numCases > 0) {
        badges.push({ label: 'With you', color: '#10b981' })
        if (deliveredCases > 0) badges.push({ label: `${deliveredCases} delivered`, color: '#3b82f6' })
        if (inTransitCases > 0) badges.push({ label: `${inTransitCases} in transit`, color: '#f59e0b' })
      } else {
        badges.push({ label: 'With you', color: '#10b981' })
      }
    } else {
      badges.push({ label: `At ${d.name(holder)}`, color: '#6b7280' })
    }
  } else if (status === 3) {
    badges.push({ label: 'Sold', color: '#3b82f6' })
  } else {
    badges.push({ label: 'Unknown', color: '#6b7280' })
  }

  return badges.map((b, i) => (
    <span key={i} style={{
      display: 'inline-block', padding: '2px 8px', borderRadius: 12,
      fontSize: 11, fontWeight: 600, color: '#fff', background: b.color,
    }}>
      {b.label}
    </span>
  ))
}

export function V2IncomingPanel({ onAccepted, showReturns = true }) {
  const s = useSession()
  const d = useDirectory()
  const { run, busy } = useTx()
  const toast = useToast()
  const [acceptingAll, setAcceptingAll] = useState(null)

  const incoming = useLoad(async () => {
    const ids = await reader().ptv2.getPendingTransferIds()
    if (!ids.length) return []
    const checks = await Promise.all(ids.map(async id => {
      const pt = await reader().ptv2.getPendingTransfer(id)
      if (pt.to.toLowerCase() !== s.address.toLowerCase()) return null
      let pallet
      try { pallet = normPallet(await reader().ptv2.getPallet(pt.palletId)) } catch { return null }
      return { itemId: id, from: pt.from, manufacturer: pallet.manufacturer, palletId: pt.palletId, level: Number(pt.level), productName: pallet.productName, batchNumber: pallet.batchNumber, kind: 'transfer' }
    }))
    return checks.filter(Boolean)
  }, [s.address])

  const incomingReturns = useLoad(async () => {
    const pendingIds = await reader().ptv2.getPendingReturnIds()
    if (!pendingIds.length) return []
    const checks = await Promise.all(pendingIds.map(async itemId => {
      const req = await reader().ptv2.getPendingReturn(itemId)
      if (req.to.toLowerCase() !== s.address.toLowerCase()) return null
      const p = await reader().ptv2.getPallet(req.palletId)
      return { itemId, from: req.from, to: req.to, palletId: req.palletId, level: Number(req.level), reason: req.reason, requestedAt: Number(req.requestedAt), productName: p.productName, batchNumber: p.batchNumber || '', kind: 'return' }
    }))
    return checks.filter(Boolean)
  }, [s.address])

  async function acceptIncoming(itemId) {
    await run('v2accept:' + itemId.slice(0, 10), () => s.write.ptv2.acceptTransfer(itemId), {
      success: 'Transfer accepted.',
      onDone: () => { incoming.reload(); onAccepted?.() },
    })
  }

  async function acceptAllFrom(items) {
    const addr = items[0].from.toLowerCase()
    setAcceptingAll(addr)
    const id = toast.show({ type: 'pending', text: `Accepting ${items.length} item(s)... Confirm each in MetaMask.`, sticky: true })
    let done = 0
    for (const t of items) {
      try {
        toast.update(id, { text: `Accepting ${done + 1}/${items.length}... Confirm in MetaMask.`, sticky: true })
        const tx = await s.write.ptv2.acceptTransfer(t.itemId)
        await tx.wait()
        done++
      } catch (e) {
        console.error('Accept failed for', t.itemId, e)
        toast.update(id, { type: 'error', text: `Accepted ${done}/${items.length}. Error: ${errMsg(e)}`, sticky: false })
        setAcceptingAll(null)
        incoming.reload()
        onAccepted?.()
        return
      }
    }
    toast.update(id, { type: 'success', text: `All ${items.length} item(s) accepted.`, sticky: false })
    setAcceptingAll(null)
    incoming.reload()
    onAccepted?.()
  }

  async function acceptReturn(itemId, fromName) {
    await run('v2accept:' + itemId.slice(0, 10), () => s.write.ptv2.acceptReturn(itemId), {
      success: `Return accepted from ${fromName}.`,
      onDone: () => { incomingReturns.reload(); onAccepted?.() },
    })
  }

  const [search, setSearch] = useState('')
  const q = search.toLowerCase().trim()
  const allTransfers = incoming.data ? (q ? incoming.data.filter(t => t.productName.toLowerCase().includes(q) || t.batchNumber.toLowerCase().includes(q) || t.itemId.toLowerCase().includes(q)) : incoming.data) : null
  const allReturns = incomingReturns.data ? (q ? incomingReturns.data.filter(r => r.productName.toLowerCase().includes(q) || (r.batchNumber || '').toLowerCase().includes(q) || r.itemId.toLowerCase().includes(q)) : incomingReturns.data) : null
  const grouped = allTransfers ? groupByFrom(allTransfers) : null
  const isLoading = incoming.loading || (showReturns && incomingReturns.loading)
  const hasError = incoming.error || (showReturns && incomingReturns.error)
  const isEmpty = !allTransfers?.length && (!showReturns || !allReturns?.length)

  function renderItem(t) {
    const levelName = ['Pallet', 'Case', 'Box', 'Unit'][t.level] || 'Item'
    return (
      <div key={t.itemId} className="card" style={{ padding: 12, marginBottom: 8 }}>
        <div className="row-between">
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <b>{t.productName}</b>
              <span style={{ display: 'inline-block', padding: '1px 8px', borderRadius: 10, fontSize: 11, fontWeight: 600, color: '#fff', background: '#f59e0b' }}>In transit</span>
            </div>
            <div className="muted small" style={{ marginTop: 2 }}>
              From {d.name(t.from)} &rarr; {d.name(s.address)} - Qty {t.level === 0 ? '1 pallet' : `1 ${levelName.toLowerCase()}`} - Batch {t.batchNumber}
            </div>
            <div className="muted small" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>Level: {levelName} - ID: {short(t.itemId)} <CopyButton text={t.itemId} label="Copy ID" /></div>
          </div>
          <div className="row" style={{ gap: 6 }}>
            <VerifyChainButton palletId={t.palletId} productName={t.productName} />
            <Button size="sm" variant="primary" loading={busy === 'v2accept:' + t.itemId.slice(0, 10)} disabled={!!busy || !!acceptingAll} onClick={() => acceptIncoming(t.itemId)}>Accept shipment</Button>
          </div>
        </div>
      </div>
    )
  }

  function renderReturn(req) {
    const levelName = ['Pallet', 'Case', 'Box', 'Unit'][req.level] || 'Item'
    return (
      <div key={req.itemId} className="card" style={{ padding: 12, marginBottom: 8, borderLeft: '3px solid var(--warning, #f59e0b)' }}>
        <div className="row-between">
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <b>{req.productName}</b>
              <span style={{ display: 'inline-block', padding: '1px 8px', borderRadius: 10, fontSize: 11, fontWeight: 600, color: '#fff', background: '#ef4444' }}>Return request</span>
            </div>
            <div className="muted small" style={{ marginTop: 2 }}>From {d.name(req.from)} - {levelName} - Reason: {req.reason}</div>
            <div className="muted small" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>ID: {short(req.itemId)} <CopyButton text={req.itemId} label="Copy ID" /></div>
          </div>
          <div className="row" style={{ gap: 6 }}>
            <Button size="sm" variant="primary" loading={busy === 'v2accept:' + req.itemId.slice(0, 10)} disabled={!!busy} onClick={() => acceptReturn(req.itemId, d.name(req.from))}>Accept return</Button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="stack">
      <Card title="Incoming" subtitle={showReturns ? "Shipments and return requests sent to you. Accept to take custody." : "Shipments sent to you. Accept to take custody."}
        actions={<Button variant="ghost" size="sm" onClick={() => { incoming.reload(); incomingReturns.reload() }}>Refresh</Button>}>
        <SearchBar value={search} onChange={setSearch} placeholder="Search by product name, batch, or ID..." />
        {isLoading ? <Loading /> : hasError ? <Alert type="error">{incoming.error || incomingReturns.error}</Alert>
          : isEmpty ? <Empty icon="📥" title={q ? 'No matching items' : 'No pending items'}>{q ? 'Try a different search term.' : showReturns ? 'When someone sends you a shipment or return request, it will appear here.' : 'When a manufacturer sends you a shipment, it will appear here.'}</Empty>
          : <>
            {showReturns && allReturns?.length > 0 && allReturns.map(renderReturn)}
            {grouped ? grouped.map(([addr, items]) => (
              <MfGroup key={addr} address={addr} d={d} count={items.length}>
                {items.length > 1 && (
                  <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 8 }}>
                    <Button size="sm" variant="primary" loading={acceptingAll === addr.toLowerCase()} disabled={!!busy || !!acceptingAll} onClick={() => acceptAllFrom(items)}>
                      Accept all ({items.length})
                    </Button>
                  </div>
                )}
                {items.map(renderItem)}
              </MfGroup>
            )) : allTransfers?.map(renderItem)}
          </>}
      </Card>
    </div>
  )
}

export function V2DtReturnsPanel({ onAccepted }) {
  const s = useSession()
  const d = useDirectory()
  const { run, busy } = useTx()

  const returns = useLoad(async () => {
    const pendingIds = await reader().ptv2.getPendingReturnIds()
    if (!pendingIds.length) return []
    const checks = await Promise.all(pendingIds.map(async itemId => {
      const req = await reader().ptv2.getPendingReturn(itemId)
      if (req.to.toLowerCase() !== s.address.toLowerCase()) return null
      const p = await reader().ptv2.getPallet(req.palletId)
      return { itemId, from: req.from, to: req.to, palletId: req.palletId, level: Number(req.level), reason: req.reason, requestedAt: Number(req.requestedAt), productName: p.productName, batchNumber: p.batchNumber || '' }
    }))
    return checks.filter(Boolean)
  }, [s.address])

  async function acceptReturn(itemId, fromName) {
    await run('v2accept:' + itemId.slice(0, 10), () => s.write.ptv2.acceptReturn(itemId), {
      success: `Return accepted from ${fromName}.`,
      onDone: () => { returns.reload(); onAccepted?.() },
    })
  }

  const [search, setSearch] = useState('')
  const q = search.toLowerCase().trim()
  const filtered = returns.data ? (q ? returns.data.filter(r => r.productName.toLowerCase().includes(q) || r.batchNumber.toLowerCase().includes(q) || r.itemId.toLowerCase().includes(q) || d.name(r.from).toLowerCase().includes(q)) : returns.data) : null
  const grouped = filtered ? groupByFrom(filtered) : null

  function renderReturn(req) {
    const levelName = ['Pallet', 'Case', 'Box', 'Unit'][req.level] || 'Item'
    return (
      <div key={req.itemId} className="card" style={{ padding: 12, marginBottom: 8, borderLeft: '3px solid var(--warning, #f59e0b)' }}>
        <div className="row-between">
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <b>{req.productName}</b>
              <span style={{ display: 'inline-block', padding: '1px 8px', borderRadius: 10, fontSize: 11, fontWeight: 600, color: '#fff', background: '#ef4444' }}>Return request</span>
            </div>
            <div className="muted small" style={{ marginTop: 2 }}>From {d.name(req.from)} - {levelName} - Reason: {req.reason}</div>
            <div className="muted small" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>ID: {short(req.itemId)} <CopyButton text={req.itemId} label="Copy ID" /></div>
          </div>
          <div className="row" style={{ gap: 6 }}>
            <Button size="sm" variant="primary" loading={busy === 'v2accept:' + req.itemId.slice(0, 10)} disabled={!!busy} onClick={() => acceptReturn(req.itemId, d.name(req.from))}>Accept return</Button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="stack">
      <Card title="Returns" subtitle="Return requests from retailers. Accept to take custody back."
        actions={<Button variant="ghost" size="sm" onClick={returns.reload}>Refresh</Button>}>
        <SearchBar value={search} onChange={setSearch} placeholder="Search by product name, batch, ID, or retailer..." />
        {returns.loading ? <Loading /> : returns.error ? <Alert type="error">{returns.error}</Alert>
          : !filtered?.length ? <Empty icon="📦" title={q ? 'No matching returns' : 'No pending returns'}>{q ? 'Try a different search term.' : 'When a retailer sends you a return request, it will appear here.'}</Empty>
          : grouped ? grouped.map(([addr, items]) => (
            <MfGroup key={addr} address={addr} d={d} count={items.length}>
              {items.map(renderReturn)}
            </MfGroup>
          )) : filtered.map(renderReturn)}
      </Card>
    </div>
  )
}

function normPallet(p) {
  return {
    palletId: p.palletId, merkleRoot: p.merkleRoot, manufacturer: p.manufacturer,
    productName: p.productName, batchNumber: p.batchNumber, ipfsCID: p.ipfsCID,
    numCases: Number(p.numCases), numBoxes: Number(p.numBoxes), numUnits: Number(p.numUnits),
    committedAt: p.committedAt,
  }
}
