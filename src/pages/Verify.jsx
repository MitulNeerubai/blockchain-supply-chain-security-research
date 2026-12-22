import { useEffect, useState } from 'react'
import { ethers } from 'ethers'
import { EXPLORER, CHAIN_NAME, reader, loadMyDEK } from '../lib/chain'
import { useDirectory, useWallet } from '../lib/app'
import { errMsg, fmtDate, short } from '../lib/format'
import { getProof, levelLabel, deserializePallet } from '../lib/merkle'
import { loadPalletTree, importPalletJSON, savePalletTree, listStoredPalletIds } from '../lib/v2store'
import { fetchPlainJSON, fetchHybridDecryptedJSON, IPFS_GATEWAY } from '../lib/ipfs'
import { ensureTree } from '../components/V2Transfer'
import { Alert, Button, Card, CompanyLink, CopyButton, Loading } from '../components/ui'
import { ScanButton } from '../components/QRScanner'

function parseV2FromHash() {
  const parts = window.location.hash.replace(/^#\/?/, '').split('/').filter(Boolean)
  if (parts[0] === 'verify' && parts[1] === 'v2' && parts[2]) {
    if (parts[3]) return { palletId: decodeURIComponent(parts[2]), itemId: decodeURIComponent(parts[3]) }
    return { lookupId: decodeURIComponent(parts[2]) }
  }
  return null
}

export default function Verify() {
  const [v2, setV2] = useState(parseV2FromHash)

  useEffect(() => {
    const f = () => setV2(parseV2FromHash())
    window.addEventListener('hashchange', f)
    return () => window.removeEventListener('hashchange', f)
  }, [])

  if (v2?.palletId) return <VerifyV2 palletId={v2.palletId} itemId={v2.itemId} />
  if (v2?.lookupId) return <VerifyLookup lookupId={v2.lookupId} />
  return <VerifyLanding />
}

function findItemInLocalTrees(itemId) {
  const normalId = itemId.toLowerCase()
  const palletIds = listStoredPalletIds()
  for (const pid of palletIds) {
    if (pid.toLowerCase() === normalId) return { palletId: pid, itemId: pid }
    const tree = loadPalletTree(pid)
    if (!tree) continue
    if (tree.idToIndex) {
      for (const key of Object.keys(tree.idToIndex)) {
        if (key.toLowerCase() === normalId) return { palletId: pid, itemId: key }
      }
    }
  }
  return null
}

async function findItemOnChain(itemId, signer) {
  const normalId = itemId.toLowerCase()
  const allIds = await reader().ptv2.getAllPalletIds()
  for (const pid of allIds) {
    if (pid.toLowerCase() === normalId) return { palletId: pid, itemId: pid }
    const p = await reader().ptv2.getPallet(pid)
    if (p.manufacturer === ethers.ZeroAddress) continue
    const tree = await ensureTree(pid, p.ipfsCID, signer)
    if (!tree) continue
    if (tree.idToIndex) {
      for (const key of Object.keys(tree.idToIndex)) {
        if (key.toLowerCase() === normalId) return { palletId: pid, itemId: key }
      }
    }
  }
  return null
}

function VerifyLanding() {
  const w = useWallet()
  const signer = w?.session?.signer || null
  const [input, setInput] = useState('')
  const [searching, setSearching] = useState(false)
  const [searchErr, setSearchErr] = useState('')

  async function handleLookup(e) {
    e.preventDefault()
    const id = input.trim()
    if (!id) return
    setSearchErr('')
    setSearching(true)
    try {
      const local = findItemInLocalTrees(id)
      if (local) {
        window.location.hash = `#/verify/v2/${local.palletId}/${local.itemId}`
        setSearching(false)
        return
      }
      const chain = await findItemOnChain(id, signer)
      if (chain) {
        window.location.hash = `#/verify/v2/${chain.palletId}/${chain.itemId}`
        setSearching(false)
        return
      }
      setSearchErr('Item not found. The ID may not exist on this chain, or the pallet tree data is encrypted. Try importing the pallet JSON file or connecting a supply chain wallet.')
    } catch (err) {
      setSearchErr(errMsg(err))
    }
    setSearching(false)
  }

  return (
    <div className="page">
      <Card>
        <div className="row">
          <div className="grow">
            <b>Product Verification</b>
            <div className="muted small">Scan a product QR code or paste an item ID to verify its chain of custody on {CHAIN_NAME}.</div>
          </div>
          <ScanButton size="sm" label="Scan QR" />
        </div>
      </Card>
      <div className="stack" style={{ marginTop: 16 }}>
        <Card title="Verify by ID" subtitle="Paste any product ID - pallet, case, box, or unit.">
          <form onSubmit={handleLookup} style={{ display: 'flex', gap: 8 }}>
            <input className="input" style={{ flex: 1, fontFamily: 'monospace', fontSize: 12 }} placeholder="Paste a product ID (0x...)..." value={input} onChange={e => setInput(e.target.value)} />
            <Button type="submit" size="sm" loading={searching} disabled={!input.trim()}>Verify</Button>
          </form>
          {searchErr && <Alert type="error" style={{ marginTop: 8 }}>{searchErr}</Alert>}
          <ImportRow />
        </Card>
        <p className="footer-note">
          Data read directly from the {CHAIN_NAME} blockchain{EXPLORER && <> - <a href={EXPLORER} target="_blank" rel="noreferrer">Block explorer</a></>}
        </p>
      </div>
    </div>
  )
}

function ImportRow() {
  const [importErr, setImportErr] = useState('')
  const [imported, setImported] = useState(false)
  async function handleImport(e) {
    const file = e.target.files?.[0]
    if (!file) return
    setImportErr('')
    try { await importPalletJSON(file); setImported(true); setTimeout(() => setImported(false), 3000) }
    catch (err) { setImportErr(err.message) }
    e.target.value = ''
  }
  return (
    <div style={{ marginTop: 8 }}>
      <div className="row" style={{ gap: 8 }}>
        <label className="btn btn-ghost btn-sm" style={{ cursor: 'pointer' }}>
          Import pallet JSON <input type="file" accept=".json" onChange={handleImport} hidden />
        </label>
        {imported && <span className="muted small" style={{ color: '#10b981' }}>Imported - now paste the item ID above.</span>}
      </div>
      {importErr && <Alert type="error" style={{ marginTop: 4 }}>{importErr}</Alert>}
    </div>
  )
}

function VerifyLookup({ lookupId }) {
  const w = useWallet()
  const signer = w?.session?.signer || null
  const [state, setState] = useState({ loading: true, err: '' })

  useEffect(() => {
    setState({ loading: true, err: '' })
    ;(async () => {
      const local = findItemInLocalTrees(lookupId)
      if (local) {
        window.location.hash = `#/verify/v2/${local.palletId}/${local.itemId}`
        return
      }
      try {
        const chain = await findItemOnChain(lookupId, signer)
        if (chain) {
          window.location.hash = `#/verify/v2/${chain.palletId}/${chain.itemId}`
          return
        }
      } catch {}
      setState({ loading: false, err: 'Item not found. Import the pallet JSON file or connect a supply chain wallet to decrypt encrypted data.' })
    })()
  }, [lookupId, signer])

  async function handleImport(e) {
    const file = e.target.files?.[0]
    if (!file) return
    try {
      await importPalletJSON(file)
      const local = findItemInLocalTrees(lookupId)
      if (local) window.location.hash = `#/verify/v2/${local.palletId}/${local.itemId}`
      else setState({ loading: false, err: 'Item ID not found in the imported file.' })
    } catch (err) { setState({ loading: false, err: err.message }) }
    e.target.value = ''
  }

  return (
    <div className="page">
      <Card>
        <div className="row">
          <div className="grow">
            <b>Product Verification</b>
            <div className="muted small">Looking up item ID...</div>
          </div>
          <ScanButton size="sm" label="Scan" />
        </div>
      </Card>
      <div className="stack" style={{ marginTop: 16 }}>
        <div className="card" style={{ padding: 14 }}>
          <div className="muted small" style={{ marginBottom: 4 }}>Item ID</div>
          <div style={{ fontFamily: 'monospace', fontSize: 12, wordBreak: 'break-all', display: 'flex', alignItems: 'center', gap: 6 }}>
            {short(lookupId)} <CopyButton text={lookupId} label="Copy ID" />
          </div>
        </div>
        {state.loading && <div className="card"><Loading>Searching pallets for this item...</Loading></div>}
        {state.err && (
          <div>
            <Alert type="error">{state.err}</Alert>
            <div className="row" style={{ gap: 8, marginTop: 8 }}>
              {!signer && <Button size="sm" onClick={() => w.connect().catch(() => {})}>Connect wallet to decrypt</Button>}
              <label className="btn btn-ghost btn-sm" style={{ cursor: 'pointer' }}>
                Import pallet JSON <input type="file" accept=".json" onChange={handleImport} hidden />
              </label>
            </div>
          </div>
        )}
        <p className="footer-note">
          Data read directly from the {CHAIN_NAME} blockchain{EXPLORER && <> - <a href={EXPLORER} target="_blank" rel="noreferrer">Block explorer</a></>}
        </p>
      </div>
    </div>
  )
}

function parsePointer(ipfsCID) {
  if (!ipfsCID) return null
  try {
    const o = JSON.parse(ipfsCID)
    if (o && o.cid && o.v === 2) return o
  } catch {}
  return null
}

function VerifyV2({ palletId, itemId }) {
  const d = useDirectory()
  const w = useWallet()
  const signer = w?.session?.signer || null
  const [state, setState] = useState({ loading: true, err: '', result: null })
  const [importErr, setImportErr] = useState('')
  const [details, setDetails] = useState(null)
  const [encrypted, setEncrypted] = useState(false)
  const [chain, setChain] = useState(null)

  async function verify() {
    setState({ loading: true, err: '', result: null })
    setDetails(null)
    setEncrypted(false)
    setChain(null)
    try {
      let tree = loadPalletTree(palletId)

      if (!tree) {
        const pallet = await reader().ptv2.getPallet(palletId)
        if (pallet.manufacturer !== '0x0000000000000000000000000000000000000000' && pallet.ipfsCID) {
          const ptr = parsePointer(pallet.ipfsCID)
          if (ptr) {
            if (signer) {
              try {
                const dek = await loadMyDEK(signer, ptr.cid)
                if (dek) {
                  const data = await fetchHybridDecryptedJSON(dek, ptr)
                  tree = deserializePallet(data)
                  savePalletTree(palletId, data)
                }
              } catch (err) {
                console.warn('IPFS decrypt failed:', err)
              }
            }
            if (!tree) setEncrypted(true)
          } else {
            try {
              const data = await fetchPlainJSON(pallet.ipfsCID)
              tree = deserializePallet(data)
              savePalletTree(palletId, data)
            } catch (err) {
              console.warn('IPFS fetch failed:', err)
            }
          }
        }
      }

      if (!tree) {
        const msg = encrypted
          ? 'Product data is encrypted on IPFS. Connect a supply chain wallet to decrypt, or import the pallet JSON file.'
          : 'Pallet tree data not found. Import the pallet JSON file to verify.'
        setState({ loading: false, err: msg, result: null })
        return
      }

      let mergedDetails = tree.productDetails || null
      if (tree.publicDetails) {
        mergedDetails = { ...tree.publicDetails }
        if (tree.encryptedDetails?.cid && signer) {
          try {
            const dek = await loadMyDEK(signer, tree.encryptedDetails.cid)
            if (dek) {
              const priv = await fetchHybridDecryptedJSON(dek, tree.encryptedDetails)
              mergedDetails = { ...mergedDetails, ...priv }
            }
          } catch (err) { console.warn('Private details decrypt failed:', err) }
        }
      }
      if (mergedDetails) setDetails(mergedDetails)

      let resolvedItemId = itemId
      if (tree.idToIndex && tree.idToIndex[itemId] === undefined) {
        const normalId = itemId.toLowerCase()
        for (const key of Object.keys(tree.idToIndex)) {
          if (key.toLowerCase() === normalId) { resolvedItemId = key; break }
        }
      }

      const proof = getProof(tree, resolvedItemId)
      const r = await reader().ptv2.verifyItem(palletId, resolvedItemId, proof.level, proof.parentId, proof.proof)
      let unitNum = null
      if (proof.level === 3 && tree.units) {
        const idx = tree.units.findIndex(u => u.id.toLowerCase() === resolvedItemId.toLowerCase())
        if (idx >= 0) unitNum = idx + 1
      }
      setState({
        loading: false, err: '', result: {
          valid: r.valid, manufacturer: r.manufacturer, currentOwner: r.currentOwner,
          productName: r.productName, committedAt: Number(r.committedAt),
          soldBefore: r.soldBefore, numSales: Number(r.numSales),
          level: proof.level, resolvedItemId, unitNum,
          totalUnits: tree.units?.length || 0,
        },
      })

      loadChain(palletId, resolvedItemId, tree, d).then(setChain).catch(() => {})
    } catch (e) {
      console.error('[Verify] FAILED:', e)
      setState({ loading: false, err: errMsg(e), result: null })
    }
  }

  useEffect(() => { verify() }, [palletId, itemId, signer])

  async function handleImport(e) {
    const file = e.target.files?.[0]
    if (!file) return
    setImportErr('')
    try { await importPalletJSON(file); verify() }
    catch (err) { setImportErr(err.message) }
    e.target.value = ''
  }

  const r = state.result

  return (
    <div className="page">
      <Card>
        <div className="row">
          <div className="grow">
            <b>Product Verification</b>
            <div className="muted small">On-chain proof check. No wallet needed.</div>
          </div>
          <ScanButton size="sm" label="Scan" />
        </div>
      </Card>

      <div className="stack" style={{ marginTop: 16 }}>
        {state.loading && <div className="card"><Loading>Verifying on-chain...</Loading></div>}
        {state.err && (
          <div>
            <Alert type={encrypted ? 'warning' : 'error'}>{state.err}</Alert>
            <div className="row" style={{ gap: 8, marginTop: 8 }}>
              {encrypted && !signer && (
                <Button size="sm" onClick={() => w.connect().catch(() => {})}>Connect wallet to decrypt</Button>
              )}
              <label className="btn btn-ghost btn-sm" style={{ cursor: 'pointer' }}>
                Import pallet JSON <input type="file" accept=".json" onChange={handleImport} hidden />
              </label>
            </div>
          </div>
        )}
        {importErr && <Alert type="error">{importErr}</Alert>}

        {r && (
          <>
            <div className={`card verdict ${r.valid ? (r.soldBefore && r.numSales > 1 ? 'warn' : 'ok') : 'bad'}`}>
              <div className="verdict-icon">{r.valid ? (r.soldBefore && r.numSales > 1 ? '!' : '✓') : '✕'}</div>
              <div className="verdict-title">
                {!r.valid ? 'Invalid - proof check failed'
                  : r.soldBefore && r.numSales > 1 ? `DUPLICATE SALE DETECTED (sold ${r.numSales} times)`
                  : r.soldBefore ? 'Authentic - sold to customer'
                  : 'Authentic - verified on-chain'}
              </div>
              <p className="muted" style={{ marginTop: 6 }}>
                {r.valid
                  ? 'This item is cryptographically proven to belong to the committed pallet. The proof was verified on-chain.'
                  : 'The proof does not match the on-chain record. This item may be counterfeit.'}
              </p>
              {r.soldBefore && r.numSales > 1 && (
                <div style={{ marginTop: 12, textAlign: 'left' }}>
                  <Alert type="error" title="Copied-label attack detected">
                    This unit ID has been sold {r.numSales} times. The label may have been copied onto counterfeit products.
                  </Alert>
                </div>
              )}
            </div>

            {r.valid && (
              <Card title={r.productName} subtitle={`${levelLabel(r.level)} item`}>
                <div className="kv">
                  <div className="kv-item"><div className="kv-k">Manufacturer</div><div className="kv-v"><CompanyLink address={r.manufacturer}>{d.name(r.manufacturer)}</CompanyLink></div></div>
                  <div className="kv-item"><div className="kv-k">Current owner</div><div className="kv-v"><CompanyLink address={r.currentOwner}>{d.name(r.currentOwner)}</CompanyLink></div></div>
                  <div className="kv-item"><div className="kv-k">Committed</div><div className="kv-v">{fmtDate(r.committedAt)}</div></div>
                  <div className="kv-item"><div className="kv-k">Item level</div><div className="kv-v">{r.unitNum ? `Unit ${r.unitNum} of ${r.totalUnits}` : levelLabel(r.level)}</div></div>
                  <div className="kv-item"><div className="kv-k">Item ID</div><div className="kv-v" style={{ fontFamily: 'monospace', fontSize: 11, display: 'flex', alignItems: 'center', gap: 6 }}>{short(r.resolvedItemId || itemId)} <CopyButton text={r.resolvedItemId || itemId} label="Copy item ID" /></div></div>
                  <div className="kv-item"><div className="kv-k">Pallet ID</div><div className="kv-v" style={{ fontFamily: 'monospace', fontSize: 11, display: 'flex', alignItems: 'center', gap: 6 }}>{short(palletId)} <CopyButton text={palletId} label="Copy pallet ID" /></div></div>
                  <div className="kv-item"><div className="kv-k">Times sold</div><div className="kv-v">{r.numSales}</div></div>
                </div>
              </Card>
            )}

            {r.valid && !chain && (
              <Card title="Chain of custody" subtitle="Complete supply chain path verified on-chain">
                <Loading>Loading chain of custody...</Loading>
              </Card>
            )}
            {r.valid && chain && (
              <Card title="Chain of custody" subtitle="Complete supply chain path verified on-chain">
                {chain.verified ? (
                  <Alert type="success" title="Chain of custody verified">
                    Every handoff was completed on-chain. The full path from manufacturer to current holder is confirmed.
                  </Alert>
                ) : (
                  <Alert type="info" title={chain.pending ? 'Transfer in progress' : 'Chain in progress'}>
                    {chain.pending ? 'A transfer is pending acceptance.' : 'The pallet has not completed the full supply chain yet.'}
                  </Alert>
                )}
                <div className="chain" style={{ marginTop: 12 }}>
                  {chain.nodes.map((node, i) => (
                    <div className="chain-node" key={i}>
                      <div style={{ fontSize: 12, fontWeight: 700, textTransform: 'uppercase', color: `var(--role-${node.role})` }}>{node.role}</div>
                      <div style={{ marginTop: 4, fontWeight: 600 }}>{d.name(node.address)}</div>
                      <div className="muted" style={{ fontSize: 11, display: 'flex', alignItems: 'center', gap: 4 }}>{short(node.address)} <CopyButton text={node.address} label="Copy address" /></div>
                      <div className="faint small" style={{ marginTop: 4 }}>{node.action}</div>
                      {node.pending && <span style={{ display: 'inline-block', marginTop: 4, padding: '2px 8px', borderRadius: 12, fontSize: 10, fontWeight: 600, color: '#fff', background: '#f59e0b' }}>Pending acceptance</span>}
                    </div>
                  ))}
                </div>
                {chain.soldCount > 0 && (
                  <div className="muted small" style={{ textAlign: 'center', marginTop: 8 }}>
                    {chain.soldCount} unit(s) sold to customers
                  </div>
                )}
              </Card>
            )}

            {r.valid && details && (
              <Card title="Product details" subtitle="Off-chain product information from the pallet record">
                <div className="kv">
                  {details.ingredients && <div className="kv-item"><div className="kv-k">Ingredients</div><div className="kv-v">{details.ingredients}</div></div>}
                  {details.storageTemp && <div className="kv-item"><div className="kv-k">Storage temperature</div><div className="kv-v">{details.storageTemp}</div></div>}
                  {details.expiryDate && <div className="kv-item"><div className="kv-k">Expiry date</div><div className="kv-v">{details.expiryDate}</div></div>}
                  {details.certifications && <div className="kv-item"><div className="kv-k">Certifications</div><div className="kv-v">{details.certifications}</div></div>}
                  {details.nutrition && (
                    <div className="kv-item">
                      <div className="kv-k">Nutrition facts</div>
                      <div className="kv-v">
                        <div>Serving: {details.nutrition.servingSize}</div>
                        <div>Calories: {details.nutrition.calories} | Protein: {details.nutrition.protein}g | Fat: {details.nutrition.fat}g | Carbs: {details.nutrition.carbs}g</div>
                        <div>Sodium: {details.nutrition.sodium}mg | Fiber: {details.nutrition.fiber}g | Sugar: {details.nutrition.sugar}g | Cholesterol: {details.nutrition.cholesterol}mg</div>
                      </div>
                    </div>
                  )}
                </div>
              </Card>
            )}
          </>
        )}

        <p className="footer-note">
          Data read directly from the {CHAIN_NAME} blockchain{EXPLORER && <> - <a href={EXPLORER} target="_blank" rel="noreferrer">Block explorer</a></>}
        </p>
      </div>
    </div>
  )
}

async function loadChain(palletId, itemId, tree, d) {
  const ptv2 = reader().ptv2
  const pallet = await ptv2.getPallet(palletId)
  if (pallet.manufacturer === ethers.ZeroAddress) return null

  const nodes = []
  const mf = pallet.manufacturer
  nodes.push({ address: mf, role: 'Manufacturer', action: 'Created pallet' })

  const seen = new Set()
  seen.add(mf.toLowerCase())
  let pending = false
  let soldCount = 0

  const parentChain = new Set()
  parentChain.add(palletId.toLowerCase())
  if (tree && itemId) {
    const nid = itemId.toLowerCase()
    parentChain.add(nid)
    const unit = (tree.units || []).find(u => u.id.toLowerCase() === nid)
    if (unit) {
      if (unit.boxId) parentChain.add(unit.boxId.toLowerCase())
      if (unit.caseId) parentChain.add(unit.caseId.toLowerCase())
    }
    const box = (tree.boxes || []).find(b => b.id.toLowerCase() === nid)
    if (box) {
      if (box.caseId) parentChain.add(box.caseId.toLowerCase())
    }
  }

  const transferEvents = await ptv2.queryFilter(ptv2.filters.ItemTransferred(palletId)).catch(() => [])
  for (const ev of transferEvents) {
    const evItemId = ev.args.itemId?.toLowerCase()
    if (evItemId && !parentChain.has(evItemId)) continue
    const to = ev.args.to
    if (to && !seen.has(to.toLowerCase())) {
      seen.add(to.toLowerCase())
      const role = d.get(to)?.role || 'Partner'
      nodes.push({ address: to, role, action: 'Received and accepted' })
    }
  }

  for (const id of parentChain) {
    const owner = await ptv2.getItemOwner(id).catch(() => ethers.ZeroAddress)
    if (owner !== ethers.ZeroAddress && !seen.has(owner.toLowerCase())) {
      seen.add(owner.toLowerCase())
      const role = d.get(owner)?.role || 'Partner'
      nodes.push({ address: owner, role, action: 'Received and accepted' })
    }
    const pt = await ptv2.getPendingTransfer(id).catch(() => ({ from: ethers.ZeroAddress, to: ethers.ZeroAddress }))
    if (pt.from !== ethers.ZeroAddress && !seen.has(pt.to.toLowerCase())) {
      seen.add(pt.to.toLowerCase())
      const role = d.get(pt.to)?.role || 'Partner'
      nodes.push({ address: pt.to, role, action: 'Awaiting acceptance', pending: true })
      pending = true
    }
  }

  if (itemId && itemId.toLowerCase() !== palletId.toLowerCase()) {
    const sale = await ptv2.getSaleInfo(itemId).catch(() => null)
    if (sale && Number(sale.count) > 0) soldCount = Number(sale.count)
  } else {
    const saleEvents = await ptv2.queryFilter(ptv2.filters.ItemSold(null, palletId)).catch(() => [])
    soldCount = saleEvents.length
  }

  const verified = nodes.length >= 3 && !pending
  return { nodes, verified, pending, soldCount }
}
