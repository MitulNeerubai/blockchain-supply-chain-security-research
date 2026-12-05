import { useState } from 'react'
import { loadChildren } from '../lib/chain'
import { useDirectory } from '../lib/app'
import { shortId } from '../lib/format'
import { Button } from './ui'
import { StatusPill } from './Products'

export function PackagingTree({ product, onNavigate }) {
  const [children, setChildren] = useState(null)
  const [loading, setLoading] = useState(false)
  const [expanded, setExpanded] = useState(false)

  async function toggle() {
    if (expanded) { setExpanded(false); return }
    if (!children) {
      setLoading(true)
      try { setChildren(await loadChildren(product.id)) }
      catch { setChildren([]) }
      setLoading(false)
    }
    setExpanded(true)
  }

  const hasKids = product.children?.length > 0 || (children && children.length > 0)
  if (!hasKids && !product.parent && !children) {
    return (
      <Button variant="ghost" size="sm" onClick={toggle} disabled={loading}>
        {loading ? 'Loading...' : 'Show packages'}
      </Button>
    )
  }

  return (
    <div className="pkg-tree-inline">
      <div className="pkg-tree-toggle" onClick={toggle} style={{ cursor: 'pointer' }}>
        <span style={{ opacity: 0.5, marginRight: 4 }}>{expanded ? '▾' : '▸'}</span>
        <span className="small strong">
          {product.packagingLevel || 'Package'} #{shortId(product.id)}
        </span>
        <span className="small muted" style={{ marginLeft: 6 }}>
          {product.children?.length || children?.length || '?'} sub-packages
        </span>
        {loading && <span className="spinner" style={{ marginLeft: 6 }} />}
      </div>
      {expanded && children && (
        <div className="pkg-tree-children">
          {children.length === 0 && <span className="small muted" style={{ paddingLeft: 20 }}>No sub-packages</span>}
          {children.map(c => (
            <PackagingNode key={c.id} product={c} depth={1} onNavigate={onNavigate} />
          ))}
        </div>
      )}
    </div>
  )
}

function PackagingNode({ product, depth, onNavigate }) {
  const d = useDirectory()
  const [children, setChildren] = useState(null)
  const [expanded, setExpanded] = useState(false)
  const [loading, setLoading] = useState(false)

  async function toggle() {
    if (expanded) { setExpanded(false); return }
    if (!children) {
      setLoading(true)
      try { setChildren(await loadChildren(product.id)) }
      catch { setChildren([]) }
      setLoading(false)
    }
    setExpanded(true)
  }

  const pkgLabel = product.packagingLevel || 'Package'

  return (
    <div style={{ paddingLeft: depth * 16 }}>
      <div className="pkg-node-row">
        <span className="pkg-connector">└</span>
        <span className={`pkg-level-sm pkg-level-${pkgLabel.toLowerCase()}`}>{pkgLabel}</span>
        <a href={`#/product/${product.id}`} className="link small" onClick={e => { if (onNavigate) { e.preventDefault(); onNavigate(product.id) } }}>
          #{shortId(product.id)}
        </a>
        <span className="small muted">qty {product.quantity}</span>
        <StatusPill status={product.status} />
        {product.status === 1 && product.pending && <span className="small muted">to {d.name(product.pending)}</span>}
        {loading && <span className="spinner" />}
        {product.packagingLevel !== 'Unit' && (
          <button className="pkg-expand-btn" onClick={toggle} title={expanded ? 'Collapse' : 'Show children'}>
            {expanded ? '−' : '+'}
          </button>
        )}
      </div>
      {expanded && children && children.length > 0 && (
        <div>
          {children.map(c => (
            <PackagingNode key={c.id} product={c} depth={depth + 1} onNavigate={onNavigate} />
          ))}
        </div>
      )}
      {expanded && children && children.length === 0 && (
        <div className="small muted" style={{ paddingLeft: (depth + 1) * 16 + 20 }}>No sub-packages</div>
      )}
    </div>
  )
}
