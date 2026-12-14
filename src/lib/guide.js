// Step-by-step guidance per role. Used by the welcome pop-up, the dashboard
// "Getting started" bar, the Register page and the public How-it-works page.
//
// Each step: title, do (what you click), happens (what the blockchain does),
// tab (dashboard tab that the "Go" button opens), done(facts) → bool.

export const ROLE_GUIDE = {
  RootGA: {
    intro: 'You are the root of trust. Only you can add Local Governments, and every licence in the system traces back to the LG licence that you grant.',
    steps: [
      { id: 'lg', title: 'Add a Local Government', tab: 'lg',
        do: 'Open "Local Governments" and fill in the form: the wallet address the office gave you, its name and its region. Click "Add Local Government" and confirm twice in MetaMask.',
        happens: 'DIDRegistry.registerLocalGovt creates the DID with its region, then TrustRegistry.authorizeIssuer marks the LG as trusted. From now on it can license Manufacturers.',
        done: f => f.lgLicensed > 0 },
      { id: 'monitor', title: 'Watch the network', tab: 'audit',
        do: 'Use the Audit trail tab and the public Trust map to see every licence and product event.',
        happens: 'Every action is written to the AuditLog contract and can never be edited.',
        done: f => f.lgLicensed > 0 && f.products > 0 },
      { id: 'transfer', title: 'Replace a Local Government', tab: 'lg', optional: true,
        do: 'Click "⇄ Transfer" next to the LG, choose the Local Government that takes over and confirm. Tick the box to revoke the old LG right after.',
        happens: 'CredentialRegistry.transferLicences re-issues every Manufacturing Licence from the new LG with the same expiry date. Nobody below is suspended.',
        done: () => false },
      { id: 'revoke', title: 'Revoke when needed', tab: 'lg', optional: true,
        do: 'Click "Revoke licence" next to an LG. If it still has Manufacturers you are warned first and can transfer them instead.',
        happens: 'Cascading revocation: that LG\'s Manufacturers, their Distributors and Retailers are suspended instantly. Re-granting, or transferring the licences afterwards, restores them.',
        done: () => false },
    ],
  },

  LocalGovt: {
    intro: 'You license the Manufacturers of your region. The Root Governance Authority added you and grants your licence.',
    steps: [
      { id: 'did', title: 'Added by the Root Authority', do: 'Done - the Root Governance Authority registered your wallet with your name and region. Local Governments do not register themselves.',
        happens: 'DIDRegistry.registerLocalGovt stored did:besu:<your wallet>, your name and your region.', done: () => true },
      { id: 'root', title: 'Hold an LG licence', tab: 'mf',
        do: 'Nothing to click - the Root Governance Authority grants it when it adds you. Your banner is green while the licence is active.',
        happens: 'rootGA calls TrustRegistry.authorizeIssuer(your wallet).', done: f => f.licensed },
      { id: 'issue', title: 'License a Manufacturer', tab: 'mf',
        do: 'Open "Manufacturers", pick a registered Manufacturer, choose how many days the licence is valid and click "Issue".',
        happens: 'CredentialRegistry stores a ManufacturingLicense credential (issuer = you, holder = them, expiry).', done: f => f.issued > 0 },
      { id: 'watch', title: 'Monitor and revoke', tab: 'mf', optional: true,
        do: 'Revoke a Manufacturer\'s licence from the same table if it breaks the rules.',
        happens: 'Its products freeze, and its Distributors/Retailers are suspended (cascading revocation).', done: () => false },
    ],
  },

  Manufacturer: {
    intro: 'You create products and license the Distributors that carry them. Each product is a pallet containing cases, boxes and units. Products only move to Distributors you licensed.',
    steps: [
      { id: 'did', title: 'Register your company (DID)', do: 'Done when you registered as Manufacturer.',
        happens: 'DIDRegistry stored your DID, role and unique company name on-chain.', done: () => true },
      { id: 'lic', title: 'Get a Manufacturing License', tab: 'licences',
        do: 'Ask a licensed Local Government to issue you a Manufacturing License. Your licence strip turns green when it is active.',
        happens: 'The LG calls CredentialRegistry.issueCredential(your wallet, expiry).', done: f => f.licensed },
      { id: 'partner', title: 'License a Distributor', tab: 'partners',
        do: 'Open "Distributors", pick a registered Distributor and issue a Trade License. A Distributor may also work for other Manufacturers.',
        happens: 'A TradeLicense credential links you to that Distributor. You can only ship to Distributors you licensed.', done: f => f.partners > 0 },
      { id: 'create', title: 'Create a product', tab: 'products',
        do: 'Fill in the product name, batch number and packaging structure (cases per pallet, boxes per case, units per box). Click "Commit pallet" to register it on-chain.',
        happens: 'The full packaging hierarchy is committed on-chain. Each item (pallet, case, box, unit) gets a unique ID. QR labels are generated for every packaging level.', done: f => f.products > 0 },
      { id: 'ship', title: 'Ship to a Distributor', tab: 'ship',
        do: 'Open the "Ship" tab, select a pallet, choose a Distributor and transfer the whole pallet or selected cases. Export the pallet file so the Distributor can import it.',
        happens: 'Ownership transfers on-chain. The Distributor imports the pallet file to verify and handle the items.', done: f => f.shipped },
      { id: 'track', title: 'Track it to the store', tab: 'products',
        do: 'Use "QR Labels" on any product to generate scannable codes for every packaging level (pallet, cases, boxes, units).',
        happens: 'Each transfer is recorded on-chain. Anyone can scan a QR code to verify the product is authentic.', done: f => f.delivered },
    ],
  },

  Distributor: {
    intro: 'You receive pallets from the Manufacturers that licensed you and ship cases to Retailers you license. You can work for several Manufacturers - each one is kept in its own box.',
    steps: [
      { id: 'did', title: 'Register your company (DID)', do: 'Done when you registered as Distributor.',
        happens: 'DIDRegistry stored your DID, role and unique company name on-chain.', done: () => true },
      { id: 'lic', title: 'Get a Trade License from a Manufacturer', tab: 'incoming',
        do: 'Ask each Manufacturer you work with to issue you a Trade License (one per Manufacturer).',
        happens: 'CredentialRegistry links Manufacturer to you. You can only handle that Manufacturer\'s products while its licence is active.', done: f => f.licensed },
      { id: 'partner', title: 'License a Retailer', tab: 'partners',
        do: 'Open "Retailers", pick a registered Retailer and issue a Trade License.',
        happens: 'A TradeLicense credential links you to that Retailer. You can only ship to Retailers you licensed.', done: f => f.partners > 0 },
      { id: 'accept', title: 'Accept your first shipment', tab: 'incoming',
        do: 'Open "Incoming" and click "Accept shipment". Shipments are grouped by Manufacturer.',
        happens: 'Ownership transfers to you on-chain. It reverts if your licence from that Manufacturer is no longer active.', done: f => f.received },
      { id: 'ship', title: 'Ship to a Retailer', tab: 'v2transfer',
        do: 'Open "Ship", select a pallet, and transfer the whole pallet or select individual cases to ship. Import pallet files from Manufacturers if needed.',
        happens: 'Ownership transfers on-chain. The Retailer can import the pallet file to verify each item and sell units to customers.', done: f => f.shipped },
    ],
  },

  Retailer: {
    intro: 'You receive products from the Distributors that licensed you and sell individual units to customers. Each unit can be verified by scanning its QR code.',
    steps: [
      { id: 'did', title: 'Register your company (DID)', do: 'Done when you registered as Retailer.',
        happens: 'DIDRegistry stored your DID, role and unique company name on-chain.', done: () => true },
      { id: 'lic', title: 'Get a Trade License from a Distributor', tab: 'incoming',
        do: 'Ask each Distributor you buy from to issue you a Trade License.',
        happens: 'CredentialRegistry links Distributor to you. Only Distributors that licensed you can ship to you.', done: f => f.licensed },
      { id: 'accept', title: 'Accept a shipment', tab: 'incoming',
        do: 'Open "Incoming" and click "Accept shipment". Shipments are grouped by Distributor.',
        happens: 'Ownership transfers to you on-chain.', done: f => f.received },
      { id: 'sell', title: 'Sell units to customers', tab: 'v2sell',
        do: 'Open "Sell", select a pallet and mark individual units as sold. Each sale is recorded on-chain. Duplicate sales flag a potential copied label.',
        happens: 'markSold records the sale. If the same unit is sold twice, the blockchain flags it - proving the QR label was copied.', done: f => f.verified },
    ],
  },
}

/** Steps with done flags, plus the index of the next open step. */
export function progress(role, facts) {
  const g = ROLE_GUIDE[role]
  if (!g) return { steps: [], next: -1, done: 0, total: 0 }
  const steps = g.steps.map(s => ({ ...s, isDone: !!s.done(facts || {}) }))
  const required = steps.filter(s => !s.optional)
  return {
    steps,
    next: steps.findIndex(s => !s.isDone && !s.optional),
    done: required.filter(s => s.isDone).length,
    total: required.length,
  }
}

/** Lifecycle of a product - used on the public Guide page. */
export const LIFECYCLE = [
  ['🏭', 'Created', 'A licensed Manufacturer commits a pallet with its full packaging hierarchy (cases, boxes, units). Each item gets a unique ID and a QR code for tracking.'],
  ['🚚', 'Shipped', 'The Manufacturer ships pallets to a Distributor it licensed. The Distributor ships whole pallets or individual cases to a Retailer it licensed. Each transfer is recorded on-chain.'],
  ['🛒', 'Sold', 'The Retailer marks individual units as sold. Each sale is recorded on-chain. Customers scan the QR code to verify the product is authentic.'],
  ['⚠️', 'Duplicate detected', 'If a unit is sold more than once, the blockchain flags it as a potential copied-label attack - proving the QR was duplicated.'],
  ['↩', 'Returned', 'A Retailer can send a product back to its Distributor, and a Distributor back to its Manufacturer - always with a reason stored on-chain.'],
  ['⤺', 'Recalled', 'A Manufacturer can recall its product from anyone downstream. If a licence is revoked or expires, products can be called back upstream.'],
]
