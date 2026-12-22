import { useEffect, useRef, useState } from 'react'
import { Html5Qrcode } from 'html5-qrcode'
import { go } from '../lib/app'
import { Button, Modal } from './ui'

export function ScanButton({ variant = 'secondary', size, label = 'Scan QR' }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button variant={variant} size={size} onClick={() => setOpen(true)}>
        {label}
      </Button>
      {open && <ScanModal onClose={() => setOpen(false)} />}
    </>
  )
}

function ScanModal({ onClose }) {
  const boxRef = useRef(null)
  const scannerRef = useRef(null)
  const mountedRef = useRef(true)
  const decodedRef = useRef(false)
  const [err, setErr] = useState('')
  const [starting, setStarting] = useState(true)
  const [cameraActive, setCameraActive] = useState(false)

  function close() {
    const s = scannerRef.current
    if (s) {
      try { s.stop().catch(() => {}) } catch {}
    }
    onClose()
  }

  useEffect(() => {
    mountedRef.current = true
    decodedRef.current = false
    if (!boxRef.current) return
    const id = 'qr-reader-' + Date.now()
    boxRef.current.id = id
    const scanner = new Html5Qrcode(id)
    scannerRef.current = scanner
    const config = { fps: 10, qrbox: { width: 250, height: 250 } }

    function onDecode(decodedText) {
      if (decodedRef.current) return
      decodedRef.current = true
      try { scanner.stop().catch(() => {}) } catch {}

      const v2Match = decodedText.match(/#\/verify\/v2\/([^/]+)\/([^/]+)/)
      if (v2Match) {
        setTimeout(() => { onClose(); go('/verify/v2/' + v2Match[1] + '/' + v2Match[2]) }, 100)
        return
      }
      const v1Match = decodedText.match(/#\/product\/(\d+)/)
      if (v1Match) {
        setTimeout(() => { onClose(); go('/product/' + v1Match[1]) }, 100)
        return
      }
      if (/^\d+$/.test(decodedText.trim())) {
        setTimeout(() => { onClose(); go('/product/' + decodedText.trim()) }, 100)
        return
      }
      const hexId = decodedText.trim()
      if (/^0x[0-9a-fA-F]{64}$/.test(hexId)) {
        setTimeout(() => { onClose(); go('/verify/v2/' + hexId) }, 100)
        return
      }
      decodedRef.current = false
      if (mountedRef.current) setErr('QR code does not contain a product link. Try a V2 pallet QR or a product URL.')
      try { scanner.start({ facingMode: 'environment' }, config, onDecode, () => {}).catch(() => {}) } catch {}
    }

    scanner.start(
      { facingMode: 'environment' },
      config,
      onDecode,
      () => {}
    ).then(() => {
      if (mountedRef.current) { setStarting(false); setCameraActive(true) }
    }).catch(e => {
      if (!mountedRef.current) return
      setStarting(false)
      setCameraActive(false)
      setErr(e?.message || 'Could not access camera. Check browser permissions.')
    })

    return () => {
      mountedRef.current = false
      decodedRef.current = true
      try { scanner.stop().catch(() => {}) } catch {}
    }
  }, [])

  return (
    <Modal title="Scan product QR code" onClose={close} width={440}>
      <div className="stack center">
        {starting && <p className="muted">Starting camera...</p>}
        {!starting && !cameraActive && !err && <p className="muted">Camera not available.</p>}
        <div ref={boxRef} style={{ width: '100%', minHeight: cameraActive ? 280 : 0 }} />
        {err && (
          <div style={{ padding: '24px 0' }}>
            <p className="field-error" style={{ marginBottom: 12 }}>{err}</p>
            <Button variant="secondary" size="sm" onClick={close}>Close</Button>
          </div>
        )}
        {cameraActive && <p className="muted small">Point the camera at a product QR code. It will navigate to the product's verification page automatically.</p>}
      </div>
    </Modal>
  )
}
