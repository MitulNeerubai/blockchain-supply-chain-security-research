import { useEffect, useState } from 'react'
import { ethers } from 'ethers'
import { reader } from '../lib/chain'
import { useDirectory, useLoad, useSession, useTx } from '../lib/app'
import { short } from '../lib/format'
import { getProof } from '../lib/merkle'
import { loadPalletTree } from '../lib/v2store'
import { ensureTree, groupByMf, MfGroup } from './V2Transfer'
import { VerifyChainButton, ProductDetailsButton } from './V2History'
import { ReturnButton } from './V2Return'
import { Alert, Button, Card, CopyButton, Empty, Loading, Modal, SearchBar } from './ui'

export function V2SellPanel({ onLoaded, refreshKey, onSold }) {
  const s = useSession()
  const d = useDirectory()
  const { run, busy } = useTx()
  const [sellModal, setSellModal] = useState(null)

  const pallets = useLoad(async () => {
    const allIds = await reader().ptv2.getAllPalletIds()
    if (!allIds.length) return []
    const rows = await Promise.all(allIds.map(id => reader().ptv2.getPallet(id)))
    const normed = rows.filter(r => r.manufacturer !== ethers.ZeroAddress).map(normPallet)

    const owned = []
    await Promise.all(normed.map(async p => {
      const palletOwner = await reader().ptv2.resolveOwner(p.palletId, p.palletId, ethers.ZeroHash)
      if (palletOwner.toLowerCase() === s.address.toLowerCase()) {
        const pendingRet = await reader().ptv2.getPendingReturn(p.palletId).catch(() => null)
        p.hasPendingReturn = pendingRet && pendingRet.from !== ethers.ZeroAddress
        p.returnTo = p.hasPendingReturn ? pendingRet.to : null
        const tree = await ensureTree(p.palletId, p.ipfsCID, s.signer)
        if (tree) {
          const units = tree.units || []
          p.totalUnits = units.length
          p.myUnits = units
          const saleInfos = await Promise.all(units.map(u => reader().ptv2.getSaleInfo(u.id).catch(() => null)))
          p.soldCount = saleInfos.filter(info => info && Number(info.count) > 0).length
          p.expiryDate = tree.productDetails?.expiryDate || tree.publicDetails?.expiryDate || null
          p.ownsPallet = true
          p.returnTarget = p.manufacturer
          p.returnItemId = p.palletId
          p.returnLevel = 0
          owned.push(p)
        }
        return
      }
      const tree = await ensureTree(p.palletId, p.ipfsCID, s.signer)
      if (!tree) return
      const cases = tree.cases || []
      const checks = await Promise.all(cases.map(c => reader().ptv2.resolveOwner(p.palletId, c.id, p.palletId).catch(() => ethers.ZeroAddress)))
      const ownedCases = cases.filter((c, i) => checks[i].toLowerCase() === s.address.toLowerCase())
      if (ownedCases.length > 0) {
        let upstream = checks.find(o => o !== ethers.ZeroAddress && o.toLowerCase() !== s.address.toLowerCase() && o.toLowerCase() !== p.manufacturer.toLowerCase())
        if (!upstream || upstream.toLowerCase() === p.manufacturer.toLowerCase()) {
          const filter = reader().ptv2.filters.ItemTransferred(null, ownedCases[0].id)
          const txEvents = await reader().ptv2.queryFilter(filter).catch(() => [])
          const myTransfer = [...txEvents].reverse().find(ev => ev.args.to?.toLowerCase() === s.address.toLowerCase())
          if (myTransfer) upstream = myTransfer.args.from
        }
        for (const oc of ownedCases) {
          const pendingRet = await reader().ptv2.getPendingReturn(oc.id).catch(() => null)
          const caseUnits = (tree.units || []).filter(u => u.caseId === oc.id)
          const saleInfos = await Promise.all(caseUnits.map(u => reader().ptv2.getSaleInfo(u.id).catch(() => null)))
          owned.push({
            ...p,
            caseId: oc.id,
            caseSerial: oc.serial,
            hasPendingReturn: pendingRet && pendingRet.from !== ethers.ZeroAddress,
            returnTo: pendingRet && pendingRet.from !== ethers.ZeroAddress ? pendingRet.to : null,
            totalUnits: caseUnits.length,
            myUnits: caseUnits,
            soldCount: saleInfos.filter(info => info && Number(info.count) > 0).length,
            expiryDate: tree.productDetails?.expiryDate || tree.publicDetails?.expiryDate || null,
            ownsPallet: false,
            returnTarget: upstream || palletOwner,
            returnItemId: oc.id,
            returnLevel: 1,
          })
        }
      }
    }))
    return owned
  }, [s.address, refreshKey])

  async function markSold(palletId, unit) {
    const tree = loadPalletTree(palletId)
    if (!tree) { alert('Tree data not found.'); return }
    const proof = getProof(tree, unit.id)
    await run('v2sell:' + unit.id.slice(0, 10), () => s.write.ptv2.markSold(
      palletId, unit.id, proof.level, proof.parentId, proof.proof
    ), { success: 'Unit marked as sold.', onDone: () => { pallets.reload(); onSold?.() } })
  }

  const [search, setSearch] = useState('')
  const q = search.toLowerCase().trim()
  const filtered = pallets.data ? (q ? pallets.data.filter(p => p.productName.toLowerCase().includes(q) || p.batchNumber.toLowerCase().includes(q) || p.palletId.toLowerCase().includes(q)) : pallets.data) : null
  const grouped = filtered ? groupByMf(filtered) : null

  useEffect(() => { if (pallets.data) onLoaded?.(pallets.data.length) }, [pallets.data])

  function renderPallet(p) {
    const isExpired = p.expiryDate && new Date(p.expiryDate) < new Date()
    return (
      <div key={p.caseId || p.palletId} className="card" style={{ padding: 14, marginBottom: 8 }}>
        <div className="row-between">
          <div>
            <b>{p.productName}{p.caseSerial ? ` - Case ${p.caseSerial}` : ''}</b> <span className="muted small">Batch: {p.batchNumber}</span>
            <div className="muted small">{p.totalUnits - (p.soldCount || 0)} available / {p.soldCount || 0} sold / {p.totalUnits} total units - by {d.name(p.manufacturer)}</div>
            <div style={{ display: 'flex', gap: 6, marginTop: 4, flexWrap: 'wrap' }}>
              {p.hasPendingReturn && (
                <span style={{ display: 'inline-block', padding: '2px 8px', borderRadius: 12, fontSize: 11, fontWeight: 600, color: '#fff', background: '#f59e0b' }}>Return pending{p.returnTo ? ` to ${d.name(p.returnTo)}` : ''}</span>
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
            {!p.hasPendingReturn && <ReturnButton palletId={p.palletId} itemId={p.returnItemId} level={p.returnLevel} productName={p.productName} manufacturer={p.returnTarget} onDone={pallets.reload} />}
            {!p.hasPendingReturn && <Button size="sm" variant="success" onClick={() => setSellModal(p)}>Sell units</Button>}
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="stack">
      <Card title="Sell products" subtitle="Mark individual units as sold to customers. Duplicate sales are flagged on-chain."
        actions={<Button variant="ghost" size="sm" onClick={pallets.reload}>Refresh</Button>}>
        <SearchBar value={search} onChange={setSearch} placeholder="Search by product name, batch, or ID..." />
        {pallets.loading ? <Loading /> : pallets.error ? <Alert type="error">{pallets.error}</Alert>
          : !filtered?.length ? <Empty icon="🏪" title={q ? 'No matching products' : 'No unsold units'}>{q ? 'Try a different search term.' : 'All units have been sold, or no pallet data is available.'}</Empty>
          : grouped?.length ? grouped.map(([addr, items]) => (
            <MfGroup key={addr} address={addr} d={d}>
              {items.map(renderPallet)}
            </MfGroup>
          )) : filtered.map(renderPallet)}
      </Card>
      {sellModal && <SellModal pallet={sellModal} onSell={markSold} busy={busy} onClose={() => setSellModal(null)} onDone={pallets.reload} />}
    </div>
  )
}

export function V2SoldPanel({ onLoaded, refreshKey }) {
  const s = useSession()
  const d = useDirectory()

  const sold = useLoad(async () => {
    const allIds = await reader().ptv2.getAllPalletIds()
    if (!allIds.length) return []
    const rows = await Promise.all(allIds.map(id => reader().ptv2.getPallet(id)))
    const normed = rows.filter(r => r.manufacturer !== ethers.ZeroAddress).map(normPallet)
    const result = []
    for (const p of normed) {
      const tree = await ensureTree(p.palletId, p.ipfsCID, s.signer)
      if (!tree) continue
      const units = tree.units || []
      if (!units.length) continue
      const infos = await Promise.all(units.map(u => reader().ptv2.getSaleInfo(u.id).catch(() => null)))
      const soldUnits = []
      infos.forEach((info, i) => {
        if (info && Number(info.count) > 0) {
          soldUnits.push({ id: units[i].id, unitNum: i + 1, count: Number(info.count), firstSeller: info.firstSeller, firstSaleTime: Number(info.firstSaleTime) })
        }
      })
      if (soldUnits.length > 0) result.push({ ...p, soldUnits })
    }
    return result
  }, [s.address, refreshKey])

  const [search, setSearch] = useState('')
  const q = search.toLowerCase().trim()
  const filtered = sold.data ? (q ? sold.data.filter(p => p.productName.toLowerCase().includes(q) || p.batchNumber.toLowerCase().includes(q) || p.palletId.toLowerCase().includes(q)) : sold.data) : null
  const grouped = filtered ? groupByMf(filtered) : null

  useEffect(() => { if (sold.data) onLoaded?.(sold.data.reduce((n, p) => n + p.soldUnits.length, 0)) }, [sold.data])

  function renderSoldPallet(p) {
    return (
      <div key={p.palletId} className="card" style={{ padding: 14, marginBottom: 8 }}>
        <div className="row-between">
          <div><b>{p.productName}</b> <span className="muted small">Batch: {p.batchNumber}</span></div>
          <div className="row" style={{ gap: 6 }}>
            <VerifyChainButton palletId={p.palletId} productName={p.productName} />
          </div>
        </div>
        <div className="muted small" style={{ marginBottom: 8 }}>{p.soldUnits.length} unit(s) sold - by {d.name(p.manufacturer)}</div>
        {p.soldUnits.map((u, i) => (
          <div key={u.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '4px 0', borderBottom: '1px solid var(--border)' }}>
            <div>
              <span className="small">Unit {u.unitNum}</span>
              <span className="muted small" style={{ marginLeft: 8 }}>{short(u.id)} <CopyButton text={u.id} label="Copy unit ID" /></span>
            </div>
            <div className="row" style={{ gap: 6 }}>
              <a href={`#/verify/v2/${p.palletId}/${u.id}`} className="btn btn-ghost btn-sm" style={{ fontSize: 11, textDecoration: 'none' }}>Verify</a>
              <span style={{ display: 'inline-block', padding: '1px 6px', borderRadius: 10, fontSize: 11, fontWeight: 600, color: '#fff', background: u.count > 1 ? '#ef4444' : '#10b981' }}>
                {u.count > 1 ? `Sold ${u.count}x - DUPLICATE` : 'Sold'}
              </span>
            </div>
          </div>
        ))}
      </div>
    )
  }

  return (
    <div className="stack">
      <Card title="Sold items" subtitle="Units that have been marked as sold on-chain."
        actions={<Button variant="ghost" size="sm" onClick={sold.reload}>Refresh</Button>}>
        <SearchBar value={search} onChange={setSearch} placeholder="Search by product name, batch, or ID..." />
        {sold.loading ? <Loading /> : sold.error ? <Alert type="error">{sold.error}</Alert>
          : !filtered?.length ? <Empty icon="✅" title={q ? 'No matching sold items' : 'No sold items yet'}>{q ? 'Try a different search term.' : 'Sold units will appear here after you mark them.'}</Empty>
          : grouped?.length ? grouped.map(([addr, items]) => (
            <MfGroup key={addr} address={addr} d={d}>
              {items.map(renderSoldPallet)}
            </MfGroup>
          )) : filtered.map(renderSoldPallet)}
      </Card>
    </div>
  )
}

function SellModal({ pallet, onSell, busy, onClose, onDone }) {
  const [saleInfo, setSaleInfo] = useState({})
  const [justSold, setJustSold] = useState({})
  const tree = loadPalletTree(pallet.palletId)
  const allUnits = tree?.units || []
  const units = pallet.myUnits || allUnits

  useEffect(() => {
    Promise.all(units.map(u =>
      reader().ptv2.getSaleInfo(u.id).then(info =>
        ({ id: u.id, count: Number(info.count), seller: info.firstSeller, time: Number(info.firstSaleTime) })
      ).catch(() => null)
    )).then(results => {
      const map = {}
      for (const r of results) if (r) map[r.id] = r
      setSaleInfo(map)
    })
  }, [])

  const unsoldUnits = units.filter(u => {
    if (justSold[u.id]) return false
    const info = saleInfo[u.id]
    if (info && info.count > 0) return false
    return true
  })

  async function handleSell(unit) {
    await onSell(pallet.palletId, unit)
    setJustSold(prev => ({ ...prev, [unit.id]: true }))
  }

  const handleClose = () => {
    if (Object.keys(justSold).length > 0) onDone?.()
    onClose()
  }

  return (
    <Modal title={`Sell units - ${pallet.productName}${pallet.caseSerial ? ` (Case ${pallet.caseSerial})` : ''}`} onClose={handleClose} width={600}>
      <p className="muted small" style={{ marginBottom: 12 }}>Select a unit to sell. It will be removed from the list once sold.</p>
      <div style={{ maxHeight: 400, overflow: 'auto' }}>
        {Object.keys(saleInfo).length === 0 && units.length > 0 ? <Loading /> :
        unsoldUnits.length === 0 ? (
          <Empty icon="✅" title="All units sold">Every unit in this pallet has been marked as sold.</Empty>
        ) : unsoldUnits.map(u => (
          <div key={u.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '6px 0', borderBottom: '1px solid var(--border)' }}>
            <div>
              <span>Unit {(allUnits.findIndex(x => x.id === u.id) + 1) || (units.indexOf(u) + 1)}</span>
              <span className="muted small" style={{ marginLeft: 8 }}>{short(u.id)} <CopyButton text={u.id} label="Copy unit ID" /></span>
            </div>
            <Button size="sm" variant="success" loading={busy === 'v2sell:' + u.id.slice(0, 10)} onClick={() => handleSell(u)}>Sell</Button>
          </div>
        ))}
      </div>
      <div className="row-between" style={{ marginTop: 12 }}>
        <p className="faint small">Each sale is recorded on-chain. A unit sold more than once is flagged as a potential copied label.</p>
        <Button variant="ghost" onClick={handleClose}>Close</Button>
      </div>
    </Modal>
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
