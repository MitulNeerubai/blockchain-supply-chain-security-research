import { useEffect, useState } from 'react'
import { ethers } from 'ethers'
import { reader, loadMyDEK } from '../lib/chain'
import { fetchHybridDecryptedJSON } from '../lib/ipfs'
import { useDirectory, useSession } from '../lib/app'
import { short } from '../lib/format'
import { ensureTree } from './V2Transfer'
import { Alert, Button, Entity, Loading, Modal } from './ui'

export function V2HistoryModal({ palletId, productName, initialTab, onClose }) {
  const s = useSession()
  const d = useDirectory()
  const [tab, setTab] = useState(initialTab || 'chain')
  const [chain, setChain] = useState(null)
  const [details, setDetails] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    loadChainFromState(palletId, s.signer, d).then(setChain).catch(e => setError(e.message || 'Failed to load chain'))
    loadDetails(palletId, s.signer).then(setDetails).catch(() => {})
  }, [palletId])

  return (
    <Modal title={`${productName}`} onClose={onClose} width={680}>
      <div className="row" style={{ gap: 8, marginBottom: 16 }}>
        {['chain', 'details'].map(t => (
          <Button key={t} size="sm" variant={tab === t ? 'primary' : 'ghost'} onClick={() => setTab(t)}>
            {t === 'chain' ? 'Verify Chain' : 'Product Details'}
          </Button>
        ))}
      </div>

      {error ? <Alert type="error">{error}</Alert> :

      tab === 'chain' ? (
        !chain ? <Loading /> : <ChainView chain={chain} d={d} />
      ) :

      tab === 'details' ? (
        !details ? <p className="muted">No product details available. Details are stored in the pallet tree on IPFS.</p> : (
          <DetailsView details={details} palletId={palletId} />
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

async function loadChainFromState(palletId, signer, d) {
  const ptv2 = reader().ptv2
  const pallet = await ptv2.getPallet(palletId)
  if (pallet.manufacturer === ethers.ZeroAddress) return { nodes: [], verified: false, pending: false, soldCount: 0 }

  const nodes = []
  const mf = pallet.manufacturer
  nodes.push({ address: mf, role: 'Manufacturer', action: 'Created pallet' })

  const seen = new Set()
  seen.add(mf.toLowerCase())
  let pending = false
  let soldCount = 0

  const transferEvents = await ptv2.queryFilter(ptv2.filters.ItemTransferred(palletId)).catch(() => [])
  for (const ev of transferEvents) {
    const to = ev.args.to
    if (to && !seen.has(to.toLowerCase())) {
      seen.add(to.toLowerCase())
      const role = d.get(to)?.role || 'Partner'
      nodes.push({ address: to, role, action: 'Received and accepted' })
    }
  }

  const tree = await ensureTree(palletId, pallet.ipfsCID, signer)
  const checkItems = [palletId]
  if (tree) {
    for (const c of (tree.cases || [])) checkItems.push(c.id)
    for (const b of (tree.boxes || [])) checkItems.push(b.id)
    for (const u of (tree.units || [])) checkItems.push(u.id)
  }
  for (const itemId of checkItems) {
    const owner = await ptv2.getItemOwner(itemId)
    if (owner !== ethers.ZeroAddress && !seen.has(owner.toLowerCase())) {
      seen.add(owner.toLowerCase())
      const role = d.get(owner)?.role || 'Partner'
      nodes.push({ address: owner, role, action: 'Received and accepted' })
    }
    const pt = await ptv2.getPendingTransfer(itemId)
    if (pt.from !== ethers.ZeroAddress && !seen.has(pt.to.toLowerCase())) {
      seen.add(pt.to.toLowerCase())
      const role = d.get(pt.to)?.role || 'Partner'
      nodes.push({ address: pt.to, role, action: 'Awaiting acceptance', pending: true })
      pending = true
    }
  }

  const saleEvents = await ptv2.queryFilter(ptv2.filters.ItemSold(null, palletId)).catch(() => [])
  if (saleEvents.length) {
    soldCount = saleEvents.length
  } else if (tree) {
    for (const u of (tree.units || [])) {
      const sale = await ptv2.getSaleInfo(u.id).catch(() => null)
      if (sale && Number(sale.count) > 0) soldCount++
    }
  }

  const verified = nodes.length >= 3 && !pending
  return { nodes, verified, pending, soldCount }
}

function DetailsView({ details, palletId }) {
  const [copied, setCopied] = useState(false)
  function copyId() {
    navigator.clipboard.writeText(palletId).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) })
  }
  return (
    <div className="stack" style={{ gap: 12 }}>
      <div className="kv">
        {palletId && <div className="kv-item"><div className="kv-k">Pallet ID</div><div className="kv-v" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontFamily: 'monospace', fontSize: 13 }}>{short(palletId)}</span>
          <button onClick={copyId} style={{ background: 'none', border: '1px solid var(--border)', borderRadius: 6, padding: '2px 8px', cursor: 'pointer', fontSize: 11, color: 'var(--muted)' }}>{copied ? 'Copied!' : 'Copy full ID'}</button>
        </div></div>}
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
  if (!tree) return null
  if (tree.productDetails) return tree.productDetails
  if (tree.publicDetails) {
    let merged = { ...tree.publicDetails }
    if (tree.encryptedDetails?.cid && signer) {
      try {
        const dek = await loadMyDEK(signer, tree.encryptedDetails.cid)
        if (dek) {
          const priv = await fetchHybridDecryptedJSON(dek, tree.encryptedDetails)
          merged = { ...merged, ...priv }
        }
      } catch {}
    }
    return Object.keys(merged).length ? merged : null
  }
  return null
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

export function ProductDetailsButton({ palletId, productName }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>Details</Button>
      {open && <V2HistoryModal palletId={palletId} productName={productName} initialTab="details" onClose={() => setOpen(false)} />}
    </>
  )
}
