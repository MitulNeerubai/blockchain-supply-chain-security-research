import { useState, useEffect } from 'react'
import { fetchDecryptedJSON, fetchHybridDecryptedJSON } from '../lib/ipfs'
import { loadMyDEK, findParentPointer } from '../lib/chain'
import { useSession } from '../lib/app'
import { shortId } from '../lib/format'
import { Alert, Button, Modal } from './ui'

/** Parse the on-chain ipfsCID pointer. Returns null if there is no IPFS record. */
export function parsePointer(ipfsCID) {
  if (!ipfsCID) return null
  try {
    const o = JSON.parse(ipfsCID)
    if (!o || !o.cid) return null
    if (o.v === 2) return { cid: o.cid, iv: o.iv, sha: o.sha, v: 2 }
    return { cid: o.cid, iv: o.iv, timestamp: o.ts, address: o.addr, ciphertextSha256: o.sha }
  } catch {
    return null
  }
}

export function hasDetails(ipfsCID) {
  if (!ipfsCID) return false
  try { const o = JSON.parse(ipfsCID); return !!o } catch { return false }
}

/**
 * Shows a product's encrypted off-chain record.
 * v1 (legacy): only the creating wallet can decrypt (signature-derived key).
 * v2 (hybrid): any participant who was granted a wrapped DEK can decrypt.
 * Split children without their own CID walk up to parent's encrypted record.
 */
export function RecordModal({ product, onClose }) {
  const s = useSession()
  const ref = parsePointer(product.ipfsCID)
  const [parentRef, setParentRef] = useState(null)
  const [data, setData] = useState(null)
  const [err, setErr] = useState('')
  const [loading, setLoading] = useState(false)

  useEffect(() => {
    if (!ref && product.parent) findParentPointer(product).then(setParentRef).catch(() => {})
  }, [product.id])

  const activeRef = ref || parentRef
  const isFromParent = !ref && !!parentRef

  async function reveal() {
    setErr(''); setLoading(true)
    try {
      if (activeRef.v === 2) {
        const dek = await loadMyDEK(s.signer, activeRef.cid)
        if (!dek) throw new Error('No decryption key found for your wallet. You may not have been granted access yet.')
        setData(await fetchHybridDecryptedJSON(dek, activeRef))
      } else {
        setData(await fetchDecryptedJSON(s.signer, activeRef))
      }
    } catch (e) {
      setErr(activeRef.v === 2
        ? (e.message || 'Could not decrypt. You may not have been granted access to this record.')
        : 'Could not decrypt. Only the wallet that created this product can read its IPFS record (legacy encryption).')
    } finally { setLoading(false) }
  }

  const isHybrid = activeRef?.v === 2

  return (
    <Modal title={`IPFS record - ${product.name} #${shortId(product.id)}`} onClose={onClose} width={520}>
      <div className="stack">
        {!activeRef ? (
          <Alert type="info">This product has no off-chain IPFS record.</Alert>
        ) : !data ? (
          <>
            <p className="muted small">
              {isFromParent
                ? 'This split product inherits its encrypted record from the parent product.'
                : 'This product\'s details are stored encrypted on DIDLab Secure IPFS; only the CID is kept on-chain.'}
              {isHybrid
                ? ' Any supply-chain participant who was granted access can decrypt this record.'
                : ' Sign with the creating wallet to decrypt and view them.'}
            </p>
            <div className="copy-box">CID: {activeRef.cid}{isFromParent ? ' (parent)' : ''}</div>
            {err && <Alert type="error">{err}</Alert>}
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <Button onClick={reveal} loading={loading}>🔓 Decrypt &amp; view</Button>
            </div>
          </>
        ) : (
          <div className="stack" style={{ gap: 10 }}>
            {data.expiryDate && new Date(data.expiryDate) < new Date() && (
              <Alert type="error">
                <div style={{ fontWeight: 600, marginBottom: 4 }}>This product has expired</div>
                <div>Expiry date was {data.expiryDate}. This product should be returned to the supplier or removed from shelves.</div>
              </Alert>
            )}
            <IPFSRecordView data={data} />
            <p className="faint small">Decrypted locally from IPFS {isHybrid ? '(hybrid encryption)' : ''} · CID {activeRef.cid}{isFromParent ? ' (from parent product)' : ''}</p>
          </div>
        )}
      </div>
    </Modal>
  )
}

const FIELD_LABELS = {
  name: 'Product name', batchNumber: 'Batch number', description: 'Description',
  quantity: 'Quantity', createdAt: 'Created', manufacturer: 'Manufacturer',
  ingredients: 'Ingredients', storageTemp: 'Storage temperature', expiryDate: 'Expiry date',
  certifications: 'Certifications', type: 'Record type', packagingLevel: 'Packaging level',
  parentId: 'Parent product', productName: 'Product name', quantitySplit: 'Quantity split',
  parentQuantityBefore: 'Parent qty before split', splitBy: 'Split by', splitAt: 'Split at',
}

function IPFSRecordView({ data }) {
  if (!data || typeof data !== 'object') return null
  const nutrition = data.nutrition
  const mainKeys = Object.keys(data).filter(k => k !== 'nutrition')

  const isExpired = data.expiryDate && new Date(data.expiryDate) < new Date()

  return (
    <>
      {mainKeys.map(k => (
        <div className="kv-item" key={k} style={{ minWidth: 0 }}>
          <div className="kv-k">{FIELD_LABELS[k] || k}</div>
          <div className="kv-v" style={k === 'expiryDate' && isExpired ? { color: 'var(--danger, #c0392b)', fontWeight: 600 } : undefined}>
            {k === 'expiryDate' ? `${String(data[k])}${isExpired ? ' (EXPIRED)' : ''}` : String(data[k])}
          </div>
        </div>
      ))}
      {nutrition && typeof nutrition === 'object' && (
        <div style={{ border: '1px solid var(--border, #ddd)', borderRadius: 8, padding: '10px 14px', marginTop: 4 }}>
          <div className="kv-k" style={{ marginBottom: 6, fontWeight: 600 }}>Nutrition facts</div>
          {nutrition.servingSize && <div className="kv-item"><div className="kv-k">Serving size</div><div className="kv-v">{nutrition.servingSize}</div></div>}
          {nutrition.calories != null && <div className="kv-item"><div className="kv-k">Calories</div><div className="kv-v">{nutrition.calories}</div></div>}
          {nutrition.protein != null && <div className="kv-item"><div className="kv-k">Protein</div><div className="kv-v">{nutrition.protein} g</div></div>}
          {nutrition.fat != null && <div className="kv-item"><div className="kv-k">Total fat</div><div className="kv-v">{nutrition.fat} g</div></div>}
          {nutrition.carbs != null && <div className="kv-item"><div className="kv-k">Carbs</div><div className="kv-v">{nutrition.carbs} g</div></div>}
          {nutrition.sodium != null && <div className="kv-item"><div className="kv-k">Sodium</div><div className="kv-v">{nutrition.sodium} mg</div></div>}
          {nutrition.fiber != null && <div className="kv-item"><div className="kv-k">Fiber</div><div className="kv-v">{nutrition.fiber} g</div></div>}
          {nutrition.sugar != null && <div className="kv-item"><div className="kv-k">Sugar</div><div className="kv-v">{nutrition.sugar} g</div></div>}
          {nutrition.cholesterol != null && <div className="kv-item"><div className="kv-k">Cholesterol</div><div className="kv-v">{nutrition.cholesterol} mg</div></div>}
        </div>
      )}
    </>
  )
}
