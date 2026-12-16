import { useState } from 'react'
import { CHAIN_ID, CHAIN_NAME, IS_BESU, RPC_URL } from '../lib/chain'
import { go } from '../lib/app'
import { LIFECYCLE, ROLE_GUIDE } from '../lib/guide'
import { GITHUB_URL, ROLE_ICON, ROLE_LABEL } from '../lib/format'
import { Button, Card, CopyButton, Tabs } from '../components/ui'

const VISITOR = [
  ['Home', '/', 'Type a product number to check it. Three live numbers link to the product and company lists.'],
  ['Products', '/products', 'Every product ever created: search by name, batch, number or company; filter by status. Click a row for its full history.'],
  ['Companies', '/companies', 'Every registered account with a coloured status dot (green active · amber pending/suspended · red revoked · grey expired) and the full trust map. Click any company name anywhere to open its profile.'],
  ['Verify', '/verify', 'Scan a product QR code to verify its authenticity on-chain. The proof checks that the item belongs to a committed pallet and shows its full chain of custody.'],
]

const FAQ = [
  ['Do I need a wallet to look around?', 'No. Home, Products, Companies, Verify and this guide read the blockchain directly. A wallet (MetaMask) is only needed to take actions as a company.'],
  ['How does a Manufacturer create a product?', 'Open the Products tab, fill in the product name, batch number, packaging structure (cases per pallet, boxes per case, units per box), and product details (ingredients, nutrition, storage, certifications). Click "Commit pallet" to register the full hierarchy on-chain in one transaction. QR labels are generated for every level - pallet, cases, boxes and units.'],
  ['Which product fields are required?', 'Product name, batch number, packaging structure, and product details (ingredients, storage temperature, expiry date, certifications, nutrition facts). The form shows what is missing.'],
  ['What are the packaging levels?', 'Each product follows a four-level hierarchy: Pallet > Cases > Boxes > Units. The Manufacturer creates the full hierarchy and commits its Merkle root on-chain. Distributors transfer whole pallets or individual cases to Retailers, and Retailers sell individual units to customers.'],
  ['How does a Local Government join?', 'It does not register itself. It gives its wallet address to the Root Governance Authority, which adds it with a name and a region and grants its licence. After that the office signs in with MetaMask and lands directly on its dashboard.'],
  ['What if a Local Government has to be replaced?', 'The Root Governance Authority uses "Transfer" to hand all of its Manufacturing Licences to another licensed Local Government, with the same expiry dates, and then revokes the old one. No Manufacturer, Distributor or Retailer is suspended. If an LG is revoked without a transfer, everyone below it is suspended until the licences are transferred or the LG is re-granted.'],
  ['Can a distributor work for several manufacturers?', 'Yes. Each manufacturer issues its own Trade License. The distributor imports pallet files from each manufacturer and can only transfer products while the licence from that manufacturer is active.'],
  ['How does a Distributor receive products?', 'The Manufacturer exports a pallet JSON file after committing. The Distributor imports this file on the Ship tab and can then transfer the whole pallet or select individual cases to a Retailer.'],
  ['How does a Retailer sell products?', 'The Retailer imports the pallet JSON file on the Sell tab and marks individual units as sold. Each sale is recorded on-chain. If the same unit is sold twice, the blockchain flags it as a potential copied-label attack.'],
  ['What happens when a licence is revoked or expires?', 'Transfers to that company are blocked on-chain. The contract checks that the sender holds a valid licence from the pallet\'s manufacturer before allowing any transfer.'],
  ['What does "verified" mean on a product page?', 'Scanning a product\'s QR code runs an on-chain Merkle proof that cryptographically proves the item belongs to a committed pallet. The verify page shows the manufacturer, current owner, and whether the unit has been sold (including duplicate sale detection).'],
  ['What is a Merkle proof?', 'Each pallet\'s full packaging hierarchy is committed as a Merkle tree root on-chain. When an item is transferred or verified, a proof is generated that mathematically proves the item belongs to the pallet - without storing every individual item on-chain. This keeps gas costs low while maintaining full traceability.'],
  ['How do returns work?', 'A Distributor or Retailer can return items back up the supply chain using the Returns tab. Select the item, provide a reason (e.g. damaged, quality issue, recall), and confirm. The return is recorded on-chain and ownership transfers back to the upstream party. The returned item can then be re-transferred.'],
  ['Where is product data stored?', 'On-chain: pallet ID, Merkle root, packaging counts, manufacturer address, transfer records and sale records. Off-chain (IPFS): the full Merkle tree with all IDs, product details (ingredients, nutrition, certifications, storage and expiry). The IPFS CID is stored on-chain so anyone scanning a QR code can fetch the proof and product details.'],
]

export default function Guide() {
  const [role, setRole] = useState('Manufacturer')
  const g = ROLE_GUIDE[role]
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">How it works</h1>
          <p className="page-sub">A complete walkthrough - for visitors with no wallet, and for each company role step by step.</p>
        </div>
      </div>

      <div className="stack" style={{ gap: 20 }}>
        <Card title="1 · Just looking? No wallet needed" subtitle="Everything below is public and read live from the blockchain.">
          <ol className="guide-list">
            {VISITOR.map(([t, path, txt]) => (
              <li key={t}><a href={'#' + path}><b>{t}</b></a> - {txt}</li>
            ))}
          </ol>
        </Card>

        <Card title="2 · The chain of trust" subtitle="Who licenses whom. A licence is only valid while the issuer's own licence is valid (cascading revocation).">
          <div className="flow">
            {['RootGA', 'LocalGovt', 'Manufacturer', 'Distributor', 'Retailer'].map((r, i) => (
              <div key={r} className="flow-step">
                {i > 0 && <span className="flow-arrow">→</span>}
                <div className="flow-node" style={{ borderColor: `var(--role-${r})` }}>
                  <div className="flow-icon">{ROLE_ICON[r]}</div>
                  <div className="strong small">{ROLE_LABEL[r]}</div>
                  <div className="faint tiny">{['grants LG licence', 'issues Manufacturing License', 'issues Trade License', 'issues Trade License', 'sells to customers'][i]}</div>
                </div>
              </div>
            ))}
          </div>
        </Card>

        <Card title="3 · Taking part as a company" subtitle="One-time setup, then follow the checklist in your dashboard.">
          <ol className="guide-list">
            <li><b>Install MetaMask</b> from <a href="https://metamask.io/download/" target="_blank" rel="noreferrer">metamask.io</a> and create a wallet.</li>
            <li>
              <b>Click "🦊 Participant sign-in"</b> (top right). The site adds the network for you; if you prefer to add it by hand:
              <div className="kv" style={{ marginTop: 8 }}>
                <div className="kv-item"><div className="kv-k">Network</div><div className="kv-v">{IS_BESU ? 'besu' : CHAIN_NAME}</div></div>
                <div className="kv-item"><div className="kv-k">RPC URL</div><div className="kv-v mono small">{RPC_URL} <CopyButton text={RPC_URL} /></div></div>
                <div className="kv-item"><div className="kv-k">Chain ID</div><div className="kv-v">{CHAIN_ID}</div></div>
                <div className="kv-item"><div className="kv-k">Symbol</div><div className="kv-v">TRUST</div></div>
              </div>
            </li>
            <li><b>Register your company</b>: choose a role (Manufacturer, Distributor or Retailer), a unique company name and (optionally) a notification email. This creates your DID on-chain. Local Governments are added by the Root Governance Authority instead.</li>
            <li><b>Follow the checklist</b>: right after registering, a pop-up explains your next steps. The same list stays in the "Getting started" bar at the top of your dashboard and ticks itself off as you go.</li>
          </ol>
        </Card>

        <Card title="4 · Step by step, per role" subtitle="Exactly what to click and what the blockchain does at each step.">
          <Tabs value={role} onChange={setRole} tabs={Object.keys(ROLE_GUIDE).map(r => ({ id: r, label: ROLE_LABEL[r], icon: ROLE_ICON[r] }))} />
          <p className="muted" style={{ marginBottom: 14 }}>{g.intro}</p>
          <ol className="onb-list">
            {g.steps.map((s, i) => (
              <li key={s.id} className="onb-item">
                <span className="onb-num">{i + 1}</span>
                <div className="grow">
                  <div className="onb-title">{s.title}{s.optional && <span className="faint small"> · optional</span>}</div>
                  <div className="step-body">
                    <div><b>What you do:</b> {s.do}</div>
                    <div className="faint"><b>What happens on-chain:</b> {s.happens}</div>
                  </div>
                </div>
              </li>
            ))}
          </ol>
        </Card>

        <Card title="5 · Life of a product" subtitle="Every event below is recorded on-chain and shown on the product's public page.">
          <div className="lifecycle">
            {LIFECYCLE.map(([icon, t, txt]) => (
              <div key={t} className="lc-item"><div className="lc-icon">{icon}</div><div><div className="strong">{t}</div><div className="muted small">{txt}</div></div></div>
            ))}
          </div>
        </Card>

        <Card title="6 · Questions">
          <div className="faq">
            {FAQ.map(([q, a]) => (
              <details key={q}><summary>{q}</summary><p className="muted">{a}</p></details>
            ))}
          </div>
        </Card>

        <Card title="7 · Get the code" subtitle="The whole project is open source: smart contracts, tests, this website and the deployment scripts.">
          <div className="row-between">
            <div>
              <a className="mono small" href={GITHUB_URL} target="_blank" rel="noreferrer">{GITHUB_URL.replace('https://', '')}</a>
              <div className="faint small" style={{ marginTop: 4 }}>Download it or clone it, then follow the README to run it on your own computer or deploy your own copy.</div>
            </div>
            <div className="row">
              <CopyButton text={`git clone ${GITHUB_URL}.git`} label="Copy clone command" />
              <a className="btn btn-secondary" href={`${GITHUB_URL}/archive/refs/heads/main.zip`}>⬇ Download ZIP</a>
              <a className="btn btn-primary" href={GITHUB_URL} target="_blank" rel="noreferrer">Open on GitHub ↗</a>
            </div>
          </div>
        </Card>

        <div className="row" style={{ justifyContent: 'center' }}>
          <Button variant="secondary" onClick={() => go('/products')}>Browse all products</Button>
          <Button onClick={() => go('/app')}>🦊 Participant sign-in</Button>
        </div>
      </div>
    </div>
  )
}
