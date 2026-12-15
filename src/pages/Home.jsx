import { useState } from 'react'
import { ethers } from 'ethers'
import { reader } from '../lib/chain'
import { go, useDirectory, useLoad, useNetwork } from '../lib/app'
import { Button } from '../components/ui'
import { ScanButton } from '../components/QRScanner'

/** Landing page: one job - check a product. Everything else is one click away in the top bar. */
export default function Home() {
  const d = useDirectory()
  const net = useNetwork()
  const [err, setErr] = useState('')
  const companies = [...d.dir.values()]

  const palletStats = useLoad(async () => {
    const { ptv2 } = reader()
    if (!ptv2) return { pallets: 0, units: 0 }
    const ids = await ptv2.getAllPalletIds()
    if (!ids.length) return { pallets: 0, units: 0 }
    const rows = await Promise.all(ids.map(id => ptv2.getPallet(id)))
    const active = rows.filter(r => r.manufacturer !== ethers.ZeroAddress)
    const totalUnits = active.reduce((sum, p) => sum + Number(p.numUnits), 0)
    return { pallets: active.length, units: totalUnits }
  }, [])

  function verify(e) {
    e.preventDefault()
  }

  const stats = [
    ['Pallets committed', palletStats.data ? palletStats.data.pallets : '…', '/app'],
    ['Units tracked', palletStats.data ? palletStats.data.units : '…', '/app'],
    ['Licensed companies', d.loading || !net.ready ? '…' : companies.filter(c => net.statusOf(c.address).state === 'active').length, '/companies'],
  ]

  return (
    <div className="page home">
      <section className="home-hero">
        <h1 className="hero-title">Is this product genuine?</h1>
        <p className="hero-sub">Scan a product's QR code to verify its chain of custody on the blockchain. No account needed.</p>

        <form className="home-verify" onSubmit={verify} noValidate>
          <ScanButton size="lg" label="Scan QR code" />
        </form>
        {err ? <p className="field-error home-note">{err}</p>
          : <p className="faint small home-note">Point your camera at a product's QR code, or open the app dashboard to manage pallets and shipments.</p>}
      </section>

      <div className="home-stats">
        {stats.map(([label, value, path]) => (
          <a key={label} className="home-stat" href={'#' + path}>
            <span className="home-stat-value">{value}</span>
            <span className="home-stat-label">{label}</span>
          </a>
        ))}
      </div>

      <p className="home-links">
        <a href="#/companies">Companies</a><span>·</span>
        <a href="#/guide">How it works</a>
      </p>
    </div>
  )
}
