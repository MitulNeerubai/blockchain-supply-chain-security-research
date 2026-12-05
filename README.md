# Blockchain-Based Supply Chain Traceability System

A supply chain traceability system built on blockchain and Self-Sovereign Identity (SSI). Every company holds a verifiable on-chain identity, receives licences down a chain of trust, and can only move products to partners they have licensed. Anyone can verify a product's full chain of custody by scanning its QR code - no account needed.

**Live demo:** [mitul.didlab.org](https://mitul.didlab.org)

> **DIDLab - Digital Identity and Distributed Ledger Laboratory, UMKC**
> Supervisor: Dr. A S M Touhidul Hasan

---

## Overview

| | |
|---|---|
| **Products tracked** | 180+ across manufacturers, distributors, and retailers |
| **Smart contracts** | 7 deployed on Hyperledger Besu (+ 1 linked library) |
| **Test scenarios** | 55 across 9 categories |
| **Packaging levels** | 4 (pallet, case, box, unit) |
| **Supply chain roles** | 5 (Root GA, Local Government, Manufacturer, Distributor, Retailer) |
| **Research foundation** | 6 peer-reviewed papers across Elsevier and MDPI journals |

## Key capabilities

- **End-to-end traceability** - track every product from creation to sale, with every shipment, return, and recall linked to its batch and origin
- **Credential-based access control** - only licensed parties can ship or receive products, verified on-chain at every handoff
- **Cascading compliance enforcement** - revoke one licence and every party below it is automatically suspended
- **Master data validation** - required fields, unique batch numbers, and data integrity checks enforced at the blockchain level
- **Multi-level packaging** - pallet, case, box, and unit with full parent-child lineage and on-chain children tracking
- **Hash-chain product IDs** - cryptographic parent-child linkage through IDs themselves (`id = keccak256(parent, serial)`), implementing Algorithm 1 from the TTS paper
- **Automated recall workflows** - credential expiration mid-transit triggers automatic recall to sender
- **QR camera scanner** - scan a product's QR code with any device camera to verify its full supply chain journey, no account needed
- **Data classification** - manufacturers control which product details are public and which stay restricted
- **Hybrid on-chain/IPFS storage** - core data on-chain for contract logic, sensitive details (ingredients, nutrition, certifications) encrypted (AES-256-GCM + ECDH key wrapping) on IPFS

---

## Chain of trust

```
rootGA (deployer)
  └─ grants LG licence ─────────────▶ Local Government
                                         └─ Manufacturing License ─▶ Manufacturer
                                                                       └─ Trade License ─▶ Distributor
                                                                                            └─ Trade License ─▶ Retailer
```

| Role | Registers as | Licensed by | Can license | Products |
|---|---|---|---|---|
| **rootGA** | - (deployer wallet) | - | Local Governments | - |
| **Local Government** | added by rootGA (wallet, name, region) - cannot self-register | rootGA | Manufacturers | - |
| **Manufacturer** | `Manufacturer` | Local Government | Distributors | create, ship to *its* Distributors, recall |
| **Distributor** | `Distributor` | Manufacturer | Retailers | accept, ship to *its* Retailers, recall from them |
| **Retailer** | `Retailer` | Distributor | - | accept, verify chain, share QR |

Rules enforced **on-chain**:

- **Unique company names** - stored in the DID, case-insensitive (`Acme` = `ACME`).
- **Role-locked licensing** - each role can only license the next role down; the licence type follows from the holder's role.
- **One live licence per wallet** - a new licence supersedes the old one.
- **Cascading revocation** - a licence is only valid while its issuer is still trusted. Revoking an LG suspends its Manufacturers, their Distributors and their Retailers; re-granting restores them.
- **Replacing a Local Government without disruption** - rootGA calls `transferLicences(from, to, limit)`: every live Manufacturing License is re-issued by the receiving LG with the same expiry date, then the old LG is revoked. Nobody below is suspended.
- **Local Governments are added by rootGA only** - with a name and a region (for example `Jackson County, MO`). `registerDID` rejects the `LocalGovt` role.
- **Public product details are the Manufacturer's choice** - `publicFields` (quantity, batch number, description, created date) is set when the product is created and decides what the public QR page shows. It is a display preference: the data itself is still on-chain.
- **Licensed handoffs** - `shipTo` only accepts a recipient whose live licence *you* issued. Every handoff is two-step (ship → recipient confirms).
- **No side-door transfers** - direct ERC-721 `transferFrom` is blocked.

## Contracts (`contracts/`)

| Contract | Purpose |
|---|---|
| `TrustRegistry` | rootGA grants / revokes LG licences |
| `DIDRegistry` | `registerDID(role, companyName)` for Manufacturers/Distributors/Retailers, `registerLocalGovt(wallet, name, region)` (rootGA only), unique names, full directory (`getAllDIDs`) |
| `CredentialRegistry` | `issueCredential(holder, expiresAt)`, revoke, cascading validity, `licensedBy(holder)`, `transferLicences(from, to, limit)` (rootGA only) |
| `ProductTransfer` | ERC-721 products: hash-chain ID generation, create (with `publicFields`), ship, confirm, cancel, force-recall, reclaim, split with on-chain children tracking |
| `Custody` | Linked library (DELEGATECALL) handling custody checks - keeps ProductTransfer under the gas limit |
| `TraceabilityAudit` | Read-only MF → DT → RT chain verification |
| `AuditLog` | Append-only on-chain log written by the other contracts |

## Project layout

```
contracts/            Solidity sources (ProductTransfer, Custody, CredentialRegistry, DIDRegistry, TrustRegistry, TraceabilityAudit, AuditLog, KeyStore)
test/                 Hardhat tests (npm test) - 55 scenarios
deploy_all.cjs        Deploys all contracts, writes src/deployment.json (addresses + ABIs)
scripts/              Benchmark, seed data, gas metrics
src/                  React app (Vite)
  lib/                chain access (chain.js), IPFS encryption (ipfs.js), formatting, email API, React contexts
  components/         UI kit, licence panel, product list, packaging tree, QR scanner, timeline
  pages/              Connect, Register, RootGA, LocalGovt, Manufacturer, Distributor, Retailer, Verify, AllProducts
server.js             Email-OTP API (/api/*) + static server for dist/
notifier.js           Emails participants on chain events
```

## Setup

> **Step-by-step deployment guide: [DEPLOY.md](DEPLOY.md)**

```bash
npm install
cp .env.example .env      # set PRIVATE_KEY_ROOTGA, GMAIL_USER, GMAIL_PASS
npm test                  # contract tests
```

MetaMask network: name `besu`, RPC `https://eth.didlab.org`, chain ID `252501`, currency `TRUST` (the app offers to add it automatically).

## Deploy (every time a contract changes)

```bash
npm run deploy:besu       # deploys all 6 contracts; deployer = rootGA; writes src/deployment.json
npm run build             # builds the UI with the new addresses into dist/
```

Then publish `dist/` to the web root, e.g. on the server:

```bash
rm -f /srv/www/assets/index-*.js /srv/www/assets/index-*.css
cp dist/index.html /srv/www/index.html
cp dist/assets/* /srv/www/assets/
```

There is nothing to paste into `App.jsx` any more - addresses and ABIs come from `src/deployment.json`.
A redeploy starts from an empty chain state: everyone registers again and licences are re-issued.

## Local development

```bash
npm run node:local        # terminal 1 - local chain (chain ID 1337)
npm run deploy:local      # terminal 2
npm run dev               # terminal 3 - http://localhost:5173
npm run server            # optional - email OTP API on :3001
```

## Email notifications

`server.js` verifies a 6-digit code sent to the email **and** a MetaMask signature from the wallet, then stores `{ wallet → email }` in `emails.json`. `notifier.js` (`npm run notifier`) emails the right company when a shipment is sent, received, cancelled, recalled or reclaimed, and when licences are issued or revoked.

## Research foundation

This system implements the **Trusted Traceability Service (TTS)** framework and draws from a body of 6 peer-reviewed publications by Dr. A S M Touhidul Hasan's research group:

| # | Paper | Journal | Publisher | Year |
|---|---|---|---|---|
| 1 | Privacy-Preserving K-Nearest Neighbors Training over Blockchain | Electronics | MDPI | 2020 |
| 2 | Towards Convergence of IoT and Blockchain for Secure Supply Chain Transaction | Symmetry | MDPI | 2022 |
| 3 | Novel Secure and Distributed Architecture for Privacy-Preserving Healthcare | JNCA | Elsevier | 2023 |
| 4 | Peer-to-Peer Blockchain-Based Agricultural Product Traceability | Decision Analytics Journal | Elsevier | 2023 |
| 5 | SSI-FL: Self-Sovereign Identity Based Privacy-Preserving Federated Learning | JPDC | Elsevier | 2024 |
| 6 | **Trusted Traceability Service (TTS)** - the primary paper this system implements | Electronics | MDPI | 2025 |

## Technology stack

| Layer | Technology |
|---|---|
| Blockchain | Hyperledger Besu (EVM-compatible) |
| Smart contracts | Solidity ^0.8.24, Hardhat, OpenZeppelin |
| Frontend | React, Vite |
| Off-chain storage | IPFS with AES-256-GCM encryption |
| Identity | On-chain DIDs with verifiable credentials |
| Testing | 55 test cases across 9 suites (Mocha/Chai) |

## Author

**Mitul Neerubai** - B.S. Computer Science, UMKC | Research Analyst, DIDLab

- [LinkedIn](https://linkedin.com/in/mitul-neerubai)
- [GitHub](https://github.com/MitulNeerubai)

Supervisor: **Dr. A S M Touhidul Hasan** - DIDLab, UMKC
