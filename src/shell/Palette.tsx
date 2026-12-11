import { useState } from 'react'
import { BLOCK_ICONS } from './blockIcons.tsx'
import { PALETTE_ITEMS, type PaletteKind } from './blocks.ts'

export const DRAG_MIME = 'application/x-lattice-block'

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
      <span className="pal-icon" aria-hidden="true">{BLOCK_ICONS[item.kind]}</span>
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
