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
import { ReturnButton } from './V2Return'
import { Alert, Button, Card, Empty, Loading, Modal, useToast } from './ui'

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

export function V2TransferPanel() {
  const s = useSession()
  const d = useDirectory()
  const partners = useActiveLicensees()
  const { run, busy } = useTx()
  const toast = useToast()
  const [transferModal, setTransferModal] = useState(null)
  const [shipTos, setShipTos] = useState({})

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
      if (pendingReturn.from !== ethers.ZeroAddress) continue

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
          let shipped = 0
          owners.forEach((co, i) => {
            if (co !== ethers.ZeroAddress && co.toLowerCase() !== s.address.toLowerCase()) shipped++
            else if (pendings[i].from.toLowerCase() === s.address.toLowerCase()) shipped++
          })
          p.shippedCases = shipped
        }
      }

      p.expiryDate = tree?.productDetails?.expiryDate || null

      result.push(p)
    }
    return result
  }, [s.address])

  async function shipPallet(pallet, overrideTo) {
    const to = overrideTo || shipTos[pallet.palletId]
    if (!to) return
    const p = await reader().ptv2.getPallet(pallet.palletId)
    const tree = await ensureTree(pallet.palletId, p.ipfsCID, s.signer)
    if (!tree) { alert('Tree data not found on IPFS or locally.'); return }
    const ptr = parseIpfsPointer(p.ipfsCID)
    let keyGranted = false
    if (ptr) {
      const keyToast = toast.show({ type: 'pending', text: 'Sharing decryption key with recipient...', sticky: true })
      try {
        await grantIPFSAccess(s.signer, ptr.cid, to)
        keyGranted = true
        toast.update(keyToast, { type: 'success', text: 'Decryption key shared with recipient.', sticky: false })
      } catch (e) {
        toast.update(keyToast, { type: 'error', text: 'Could not share decryption key: ' + errMsg(e), sticky: false })
      }
    }
    const proof = getProof(tree, pallet.palletId)
    await run('v2ship:' + pallet.palletId.slice(0, 10), () => s.write.ptv2.initiateTransfer(
      pallet.palletId, pallet.palletId, proof.level, proof.parentId, proof.proof, to
    ), {
      success: `Transfer initiated to ${d.name(to)}. Waiting for them to accept.`
        + (ptr && !keyGranted ? ' (Warning: could not share decryption key)' : ''),
      onDone: () => { setShipTos(prev => { const n = { ...prev }; delete n[pallet.palletId]; return n }); pallets.reload() },
    })
  }

  async function batchTransferItems(pallet, itemIds, to) {
    const p = await reader().ptv2.getPallet(pallet.palletId)
    const tree = await ensureTree(pallet.palletId, p.ipfsCID, s.signer)
    if (!tree) { alert('Tree data not found on IPFS or locally.'); return }
    const ptr = parseIpfsPointer(p.ipfsCID)
    let keyGranted = false
    if (ptr) {
      const keyToast = toast.show({ type: 'pending', text: 'Sharing decryption key with recipient...', sticky: true })
      try {
        await grantIPFSAccess(s.signer, ptr.cid, to)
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
        + (ptr && !keyGranted ? ' (Warning: could not share decryption key)' : ''),
      onDone: () => { setTransferModal(null); pallets.reload() },
    })
  }

  const grouped = pallets.data ? groupByMf(pallets.data) : null

  return (
    <div className="stack">
      <Card title="Your products" subtitle="Products you own. Ship to a licensed partner or select individual cases."
        actions={<Button variant="ghost" size="sm" onClick={pallets.reload}>Refresh</Button>}>
        {pallets.loading ? <Loading /> : pallets.error ? <Alert type="error">{pallets.error}</Alert>
          : !pallets.data?.length ? <Empty icon="📦" title="No products yet">Products you own will appear here after you accept them.</Empty>
          : grouped ? grouped.map(([mfAddr, items]) => (
            <MfGroup key={mfAddr} address={mfAddr} d={d} count={items.length}>
              {items.map(p => <PalletCard key={p.palletId} p={p} s={s} d={d} partners={partners.data || []} shipTos={shipTos} setShipTos={setShipTos} onShip={shipPallet} onSelectCases={setTransferModal} busy={busy} />)}
            </MfGroup>
          )) : pallets.data.map(p => <PalletCard key={p.palletId} p={p} s={s} d={d} partners={partners.data || []} shipTos={shipTos} setShipTos={setShipTos} onShip={shipPallet} onSelectCases={setTransferModal} busy={busy} />)}
      </Card>
      {transferModal && (
        <TransferModal
          pallet={transferModal}
          partners={partners.data || []}
          onTransferPallet={(pallet, to) => shipPallet(pallet, to)}
          onBatchTransfer={batchTransferItems}
          busy={busy}
          palletOnly={false}
          me={s.address}
          onClose={() => setTransferModal(null)}
        />
      )}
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

function PalletCard({ p, s, d, partners, shipTos, setShipTos, onShip, onSelectCases, busy }) {
  const isExpired = p.expiryDate && new Date(p.expiryDate) < new Date()
  const isMine = p.manufacturer.toLowerCase() === s.address.toLowerCase()
  const notInTransit = p.status !== 1
  const canShipPallet = notInTransit && p.isMyPallet
  const canSelectCases = notInTransit && !(p.shippedCases > 0 && p.shippedCases >= p.numCases)
  return (
    <div className="card" style={{ padding: 14, marginBottom: 8 }}>
      <div className="row-between">
        <div>
          <b>{p.productName}</b> <span className="muted small">Batch: {p.batchNumber}</span>
          <div className="muted small">{p.numCases} cases / {p.numBoxes} boxes / {p.numUnits} units - by {d.name(p.manufacturer)}</div>
          <div className="muted small">ID: {short(p.palletId)}</div>
          <div style={{ display: 'flex', gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
            <StatusBadge status={p.status} holder={p.holder} pendingTo={p.pendingTo} me={s.address} d={d} shippedCases={p.shippedCases} numCases={p.numCases} />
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
          {!isMine && p.status !== 1 && <ReturnButton palletId={p.palletId} itemId={p.palletId} level={0} productName={p.productName} manufacturer={p.manufacturer} />}
          {canSelectCases && p.numCases > 0 && <Button size="sm" variant="ghost" onClick={() => onSelectCases(p)}>Select cases</Button>}
        </div>
      </div>
      {canShipPallet && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10, padding: '10px 0 0', borderTop: '1px solid var(--border)' }}>
          <select className="select" style={{ flex: 1 }} value={shipTos[p.palletId] || ''} onChange={e => setShipTos(prev => ({ ...prev, [p.palletId]: e.target.value }))}>
            <option value="">Ship whole pallet to partner...</option>
            {partners.map(pr => <option key={pr.holder} value={pr.holder}>{d.name(pr.holder)} ({short(pr.holder)})</option>)}
          </select>
          <Button size="sm" variant="primary" disabled={!shipTos[p.palletId] || !!busy} loading={busy === 'v2ship:' + p.palletId.slice(0, 10)} onClick={() => onShip(p)}>Ship &rarr;</Button>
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

function StatusBadge({ status, holder, pendingTo, me, d, shippedCases, numCases }) {
  const isMe = holder?.toLowerCase() === me?.toLowerCase()
  const pendingIsMe = pendingTo?.toLowerCase() === me?.toLowerCase()

  let label, color
  if (status === 1 && pendingTo !== ethers.ZeroAddress) {
    label = pendingIsMe ? 'Incoming - accept to receive' : `Shipped to ${d.name(pendingTo)}`
    color = '#f59e0b'
  } else if (status === 2 || status === 0) {
    if (isMe) {
      if (shippedCases > 0 && numCases > 0) {
        label = `With you (${shippedCases}/${numCases} cases shipped)`
        color = '#10b981'
      } else {
        label = 'With you'
        color = '#10b981'
      }
    } else {
      label = `At ${d.name(holder)}`
      color = '#6b7280'
    }
  } else if (status === 3) {
    label = 'Sold'
    color = '#3b82f6'
  } else {
    label = 'Unknown'
    color = '#6b7280'
  }

  return (
    <span style={{
      display: 'inline-block', padding: '2px 8px', borderRadius: 12,
      fontSize: 11, fontWeight: 600, color: '#fff', background: color,
    }}>
      {label}
    </span>
  )
}

function TransferModal({ pallet, partners, onTransferPallet, onBatchTransfer, busy, palletOnly, me, onClose }) {
  const d = useDirectory()
  const [mode, setMode] = useState('pallet')
  const [to, setTo] = useState(partners[0]?.holder || '')
  const [selectedItems, setSelectedItems] = useState([])
  const [availableCases, setAvailableCases] = useState(null)

  const tree = loadPalletTree(pallet.palletId)
  const cases = tree?.cases || []

  useEffect(() => {
    if (palletOnly || !cases.length) return
    ;(async () => {
      const checks = await Promise.all(cases.map(async c => {
        const [owner, pt] = await Promise.all([
          reader().ptv2.getItemOwner(c.id),
          reader().ptv2.getPendingTransfer(c.id),
        ])
        const mine = owner === ethers.ZeroAddress
          ? pallet.isMyPallet
          : owner.toLowerCase() === me.toLowerCase()
        const pendingOut = pt.from.toLowerCase() === me.toLowerCase()
        return { ...c, mine, pendingOut }
      }))
      setAvailableCases(checks.filter(c => c.mine && !c.pendingOut))
    })()
  }, [pallet.palletId])

  const toggleItem = id => setSelectedItems(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id])

  const submit = () => {
    if (!to) return
    if (mode === 'pallet') onTransferPallet(pallet, to)
    else onBatchTransfer(pallet, selectedItems, to)
  }

  const shownCases = availableCases ?? []

  return (
    <Modal title={`Transfer - ${pallet.productName}`} onClose={onClose} width={600}>
      <div className="stack" style={{ gap: 12 }}>
        <div>
          <label className="field-label">Recipient</label>
          <select className="select" value={to} onChange={e => setTo(e.target.value)}>
            <option value="">Select...</option>
            {partners.map(p => <option key={p.holder} value={p.holder}>{d.name(p.holder)} ({short(p.holder)})</option>)}
          </select>
        </div>

        {!palletOnly && (
          <div className="row" style={{ gap: 8 }}>
            <Button size="sm" variant={mode === 'pallet' ? 'primary' : 'ghost'} onClick={() => { setMode('pallet'); setSelectedItems([]) }}>Whole pallet</Button>
            <Button size="sm" variant={mode === 'items' ? 'primary' : 'ghost'} onClick={() => { setMode('items'); setSelectedItems([]) }}>Select cases</Button>
          </div>
        )}

        {mode === 'pallet' ? (
          <p className="muted small">Initiates a transfer of the entire pallet. The recipient must accept it before ownership moves.</p>
        ) : (
          <div>
            <p className="muted small" style={{ marginBottom: 8 }}>Select cases to transfer. The recipient must accept each one:</p>
            {availableCases === null ? <Loading /> : !shownCases.length ? (
              <p className="muted small">All cases have already been shipped or are pending transfer.</p>
            ) : (
              <div style={{ maxHeight: 300, overflow: 'auto' }}>
                {shownCases.map((c, i) => (
                  <label key={c.id} className="check" style={{ display: 'flex', gap: 8, padding: '4px 0' }}>
                    <input type="checkbox" checked={selectedItems.includes(c.id)} onChange={() => toggleItem(c.id)} />
                    <span>Case {i + 1} <span className="muted small">({short(c.id)})</span></span>
                  </label>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="row-between">
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
          <Button
            disabled={!to || (mode === 'items' && !selectedItems.length)}
            loading={!!busy}
            onClick={submit}
          >
            {mode === 'pallet' ? 'Transfer pallet' : `Transfer ${selectedItems.length} case(s)`}
          </Button>
        </div>
      </div>
    </Modal>
  )
}

export function V2IncomingPanel({ onAccepted }) {
  const s = useSession()
  const d = useDirectory()
  const { run, busy } = useTx()

  const incoming = useLoad(async () => {
    const ids = await reader().ptv2.getPendingTransferIds()
    if (!ids.length) return []
    const checks = await Promise.all(ids.map(async id => {
      const pt = await reader().ptv2.getPendingTransfer(id)
      if (pt.to.toLowerCase() !== s.address.toLowerCase()) return null
      let pallet
      try { pallet = normPallet(await reader().ptv2.getPallet(pt.palletId)) } catch { return null }
      return { itemId: id, from: pt.from, manufacturer: pallet.manufacturer, palletId: pt.palletId, level: Number(pt.level), productName: pallet.productName, batchNumber: pallet.batchNumber }
    }))
    return checks.filter(Boolean)
  }, [s.address])

  async function acceptIncoming(itemId) {
    await run('v2accept:' + itemId.slice(0, 10), () => s.write.ptv2.acceptTransfer(itemId), {
      success: 'Transfer accepted.',
      onDone: () => { incoming.reload(); onAccepted?.() },
    })
  }

  const grouped = incoming.data ? groupByFrom(incoming.data) : null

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
            <div className="muted small">Level: {levelName} - ID: {short(t.itemId)}</div>
          </div>
          <div className="row" style={{ gap: 6 }}>
            <VerifyChainButton palletId={t.palletId} productName={t.productName} />
            <Button size="sm" variant="primary" loading={busy === 'v2accept:' + t.itemId.slice(0, 10)} disabled={!!busy} onClick={() => acceptIncoming(t.itemId)}>Accept shipment</Button>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="stack">
      <Card title="Incoming shipments" subtitle="One box per sender. Includes products sent to you. Accept to take custody."
        actions={<Button variant="ghost" size="sm" onClick={() => incoming.reload()}>Refresh</Button>}>
        {incoming.loading ? <Loading /> : incoming.error ? <Alert type="error">{incoming.error}</Alert>
          : !incoming.data?.length ? <Empty icon="📥" title="No pending shipments">When someone sends you a shipment, it will appear here for you to accept.</Empty>
          : grouped ? grouped.map(([addr, items]) => (
            <MfGroup key={addr} address={addr} d={d} count={items.length}>
              {items.map(renderItem)}
            </MfGroup>
          )) : incoming.data.map(renderItem)}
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
