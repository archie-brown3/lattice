import { useState } from 'react'
import { PALETTE_ITEMS, type PaletteKind } from './blocks.ts'

export const DRAG_MIME = 'application/x-lattice-block'

const ICONS: Record<PaletteKind, React.ReactNode> = {
  agent: <svg width="13" height="13" viewBox="0 0 16 16" fill="none"><path d="M8 2l1.8 4.2L14 8l-4.2 1.8L8 14l-1.8-4.2L2 8l4.2-1.8L8 2z" stroke="var(--accent)" strokeWidth="1.4" strokeLinejoin="round" /></svg>,
  command: <svg width="13" height="13" viewBox="0 0 16 16" fill="none"><path d="M3 5l3 3-3 3M8 11h5" stroke="var(--ok)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>,
  human: <svg width="13" height="13" viewBox="0 0 16 16" fill="none"><circle cx="8" cy="5.5" r="2.5" stroke="var(--wait)" strokeWidth="1.4" /><path d="M3.5 13.5c.6-2.3 2.3-3.5 4.5-3.5s3.9 1.2 4.5 3.5" stroke="var(--wait)" strokeWidth="1.4" strokeLinecap="round" /></svg>,
  gate: <svg width="13" height="13" viewBox="0 0 16 16" fill="none"><path d="M8 2l5.5 6L8 14 2.5 8 8 2z" stroke="var(--claim)" strokeWidth="1.4" strokeLinejoin="round" /></svg>,
  loop: <svg width="13" height="13" viewBox="0 0 16 16" fill="none"><path d="M12.5 6A4.5 4.5 0 004 5M3.5 10a4.5 4.5 0 008.5 1" stroke="var(--accent)" strokeWidth="1.4" strokeLinecap="round" /><path d="M11 3.5L13 6l-2.5.5M5 12.5L3 10l2.5-.5" stroke="var(--accent)" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" /></svg>,
  branch: <svg width="13" height="13" viewBox="0 0 16 16" fill="none"><path d="M4 3v10M4 8c0-2 2-3 4-3h4M4 8c0 2 2 3 4 3h4" stroke="var(--wait)" strokeWidth="1.4" strokeLinecap="round" /></svg>,
  parallel: <svg width="13" height="13" viewBox="0 0 16 16" fill="none"><path d="M3 4h10M3 8h10M3 12h10" stroke="var(--t2)" strokeWidth="1.4" strokeLinecap="round" /></svg>,
}

export function Palette({ disabled, onPick, onDragChange }: {
  disabled?: boolean
  onPick: (kind: PaletteKind) => void
  onDragChange: (dragging: PaletteKind | null) => void
}) {
  const [collapsed, setCollapsed] = useState(false)
  if (collapsed) {
    return (
      <div className="palette-rail">
        <button className="btn" onClick={() => setCollapsed(false)} aria-label="Show building blocks">Blocks</button>
      </div>
    )
  }
  const work = PALETTE_ITEMS.filter((i) => i.group === 'work')
  const control = PALETTE_ITEMS.filter((i) => i.group === 'control')
  const renderItem = (item: (typeof PALETTE_ITEMS)[number]) => (
    <button
      key={item.kind}
      className="pal-item"
      draggable={!disabled}
      disabled={disabled}
      onDragStart={(e) => {
        e.dataTransfer.setData(DRAG_MIME, item.kind)
        e.dataTransfer.setData('text/plain', item.kind)
        e.dataTransfer.effectAllowed = 'copy'
        onDragChange(item.kind)
      }}
      onDragEnd={() => onDragChange(null)}
      onClick={() => onPick(item.kind)}
      title={`Drag onto a loop or block, or click to add ${item.label.toLowerCase()}`}
    >
      <span className="pal-icon" aria-hidden="true">{ICONS[item.kind]}</span>
      <span className="pal-text">
        <span className="pal-name">{item.label}</span>
        <span className="pal-desc">{item.desc}</span>
      </span>
    </button>
  )
  return (
    <aside className="palette" aria-label="Building blocks">
      <div className="pal-head">
        <h2>Blocks</h2>
        <button className="icon-btn" onClick={() => setCollapsed(true)} aria-label="Hide building blocks" title="Hide blocks">
          <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M7.5 2.5L4 6l3.5 3.5" /></svg>
        </button>
      </div>
      <div className="pal-scroll">
        <div className="pal-group">
          <span className="pal-label">Work</span>
          {work.map(renderItem)}
        </div>
        <div className="pal-group">
          <span className="pal-label">Control &amp; Guardrails</span>
          {control.map(renderItem)}
        </div>
      </div>
    </aside>
  )
}
