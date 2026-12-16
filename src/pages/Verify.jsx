import { useEffect, useState } from 'react'
import { EXPLORER, CHAIN_NAME, reader, loadMyDEK } from '../lib/chain'
import { useDirectory, useWallet } from '../lib/app'
import { errMsg, fmtDate, short } from '../lib/format'
import { getProof, levelLabel, deserializePallet } from '../lib/merkle'
import { loadPalletTree, importPalletJSON, savePalletTree } from '../lib/v2store'
import { fetchPlainJSON, fetchHybridDecryptedJSON, IPFS_GATEWAY } from '../lib/ipfs'
import { Alert, Button, Card, CompanyLink, Loading } from '../components/ui'
import { ScanButton } from '../components/QRScanner'

function parseV2FromHash() {
  const parts = window.location.hash.replace(/^#\/?/, '').split('/').filter(Boolean)
  if (parts[0] === 'verify' && parts[1] === 'v2' && parts[2] && parts[3]) {
    return { palletId: decodeURIComponent(parts[2]), itemId: decodeURIComponent(parts[3]) }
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

  if (v2) return <VerifyV2 palletId={v2.palletId} itemId={v2.itemId} />
  return <VerifyLanding />
}

function VerifyLanding() {
  return (
    <div className="page">
      <Card>
        <div className="row">
          <div className="grow">
            <b>Product Verification</b>
            <div className="muted small">Scan a product QR code to verify its chain of custody on {CHAIN_NAME}. No wallet needed.</div>
          </div>
          <ScanButton size="sm" label="Scan QR" />
        </div>
      </Card>
      <div className="stack" style={{ marginTop: 16 }}>
        <Alert type="info">Scan a product's QR code to verify it on the blockchain, or <a href="#/products">browse all products</a>.</Alert>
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

  async function verify() {
    setState({ loading: true, err: '', result: null })
    setDetails(null)
    setEncrypted(false)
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

      if (tree.productDetails) setDetails(tree.productDetails)

      const proof = getProof(tree, itemId)
      const r = await reader().ptv2.verifyItem(palletId, itemId, proof.level, proof.parentId, proof.proof)
      setState({
        loading: false, err: '', result: {
          valid: r.valid, manufacturer: r.manufacturer, currentOwner: r.currentOwner,
          productName: r.productName, committedAt: Number(r.committedAt),
          soldBefore: r.soldBefore, numSales: Number(r.numSales),
          level: proof.level,
        },
      })
    } catch (e) {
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
            <div className={`card verdict ${r.valid ? (r.soldBefore ? 'warn' : 'ok') : 'bad'}`}>
              <div className="verdict-icon">{r.valid ? (r.soldBefore ? '!' : '✓') : '✕'}</div>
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
                  <div className="kv-item"><div className="kv-k">Item level</div><div className="kv-v">{levelLabel(r.level)}</div></div>
                  <div className="kv-item"><div className="kv-k">Item ID</div><div className="kv-v" style={{ fontFamily: 'monospace', fontSize: 11 }}>{short(itemId)}</div></div>
                  <div className="kv-item"><div className="kv-k">Pallet ID</div><div className="kv-v" style={{ fontFamily: 'monospace', fontSize: 11 }}>{short(palletId)}</div></div>
                  <div className="kv-item"><div className="kv-k">Times sold</div><div className="kv-v">{r.numSales}</div></div>
                </div>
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
