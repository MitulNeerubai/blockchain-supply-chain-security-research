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
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const mountedRef = useRef(true)
  const [err, setErr] = useState('')
  const [starting, setStarting] = useState(true)

  useEffect(() => {
    mountedRef.current = true
    if (!boxRef.current) return
    const id = 'qr-reader-' + Date.now()
    boxRef.current.id = id
    const scanner = new Html5Qrcode(id)
    scannerRef.current = scanner
    const config = { fps: 10, qrbox: { width: 250, height: 250 } }

    function onDecode(decodedText) {
      scanner.stop().catch(() => {})
      const match = decodedText.match(/#\/product\/(\d+)/)
      if (match) {
        onCloseRef.current()
        go('/product/' + match[1])
      } else if (/^\d+$/.test(decodedText.trim())) {
        onCloseRef.current()
        go('/product/' + decodedText.trim())
      } else {
        if (mountedRef.current) setErr('QR code does not contain a product link. Expected a product URL or number.')
        scanner.start({ facingMode: 'environment' }, config, onDecode, () => {}).catch(() => {})
      }
    }

    scanner.start(
      { facingMode: 'environment' },
      config,
      onDecode,
      () => {}
    ).then(() => { if (mountedRef.current) setStarting(false) })
    .catch(e => {
      if (!mountedRef.current) return
      setStarting(false)
      setErr(e?.message || 'Could not access camera. Check browser permissions.')
    })

    return () => { mountedRef.current = false; scanner.stop().catch(() => {}); scanner.clear().catch(() => {}) }
  }, [])

  return (
    <Modal title="Scan product QR code" onClose={() => { scannerRef.current?.stop().catch(() => {}); onCloseRef.current() }} width={440}>
      <div className="stack center">
        {starting && <p className="muted small">Starting camera...</p>}
        <div ref={boxRef} style={{ width: '100%', minHeight: 280 }} />
        {err && <p className="field-error">{err}</p>}
        <p className="muted small">Point the camera at a product QR code. It will navigate to the product's verification page automatically.</p>
      </div>
    </Modal>
  )
}
