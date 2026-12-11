import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { matchingBlocks, type PaletteKind } from './shell/blocks.ts'
import { BLOCK_ICONS } from './shell/blockIcons.tsx'

const GAP = 14
const EDGE = 8

/** The "+" menu. `at` is the "+" in the canvas area's own pixels, so the menu never scales with zoom. */
export function InsertMenu({ at, instant, adding, closing, error, onPick, onClose, onGone }: {
  at: { x: number; y: number }
  /** Opened from the keyboard: no opening animation. */
  instant?: boolean; adding: boolean; closing: boolean; error?: string
  onPick: (kind: PaletteKind) => void
  /** `refocus`: give focus back to the "+". */
  onClose: (refocus: boolean) => void
  onGone: () => void
}) {
  const [query, setQuery] = useState('')
  const [lit, setLit] = useState(0)
  const box = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const items = matchingBlocks(query)

  // Lower right of the "+", flipped left or up to stay in view. The inspector covers the canvas's right edge.
  useLayoutEffect(() => {
    const el = box.current
    const area = el?.offsetParent
    if (!el || !area) return
    const a = area.getBoundingClientRect()
    const cover = document.querySelector('.inspector')?.getBoundingClientRect().left
    const width = cover === undefined ? a.width : Math.min(a.width, cover - a.left)
    const left = at.x + GAP + el.offsetWidth > width - EDGE
    const up = at.y + GAP + el.offsetHeight > a.height - EDGE
    // The "+" may be panned out of view ("/"): the menu still opens inside the canvas.
    el.style.left = `${Math.max(EDGE, Math.min(width - EDGE - el.offsetWidth, left ? at.x - GAP - el.offsetWidth : at.x + GAP))}px`
    el.style.top = `${Math.max(EDGE, Math.min(a.height - EDGE - el.offsetHeight, up ? at.y - GAP - el.offsetHeight : at.y + GAP))}px`
    el.style.transformOrigin = `${up ? 'bottom' : 'top'} ${left ? 'right' : 'left'}`
    input.current?.focus({ preventScroll: true })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const outside = (e: PointerEvent) => {
      const t = e.target as Element
      // The open "+" closes the menu with its own click.
      if (!box.current?.contains(t) && !t.closest?.('[data-insert][aria-expanded="true"]')) onClose(false)
    }
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [onClose])

  const pick = (kind?: PaletteKind) => { if (kind && !adding && !closing) onPick(kind) }

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (items.length) setLit((i) => (i + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length)
    } else if (e.key === 'Enter') {
      e.preventDefault()
      pick(items[lit]?.kind)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation() // the inspector listens for Escape too
      onClose(true)
    } else if (e.key === 'Tab') {
      onClose(true) // not prevented: Tab then moves on from the "+"
    }
  }

  return (
    <div ref={box} className="insert-menu nowheel nopan" data-closing={closing || undefined} data-instant={instant || undefined} onKeyDown={onKeyDown}
      onAnimationEnd={() => { if (closing) onGone() }}>
      <label className="insert-search" data-query={query ? '' : undefined}>
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><circle cx="7" cy="7" r="4.5" /><path d="M10.5 10.5L14 14" /></svg>
        <input ref={input} value={query} onChange={(e) => { setQuery(e.target.value); setLit(0) }} placeholder="Add a block" aria-label="Add a block"
          role="combobox" aria-expanded="true" aria-controls="insert-list" aria-activedescendant={items[lit] ? `insert-${items[lit].kind}` : undefined}
          spellCheck={false} autoComplete="off" />
      </label>
      <div id="insert-list" role="listbox" aria-label="Blocks" className="insert-list">
        {items.map((item, i) => (
          <button key={item.kind} id={`insert-${item.kind}`} type="button" role="option" aria-selected={i === lit} tabIndex={-1}
            className="insert-row" disabled={adding} onMouseDown={(e) => e.preventDefault()} onMouseEnter={() => setLit(i)} onClick={() => pick(item.kind)}>
            <span className="insert-icon" aria-hidden="true">{BLOCK_ICONS[item.kind]}</span>
            <span className="insert-name">{item.label}</span>
            <span className="insert-desc">{item.desc}</span>
          </button>
        ))}
      </div>
      {items.length === 0 && <p className="insert-none">No block matches “{query}”</p>}
      {error && <p className="insert-error" role="alert">{error}</p>}
    </div>
  )
}
