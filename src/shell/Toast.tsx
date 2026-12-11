import { useEffect, useRef, useState } from 'react'

/** "<Name> added · Undo", for 6 seconds; the clock stops while it is hovered or focused. */
export function Toast({ text, onUndo, onClose }: { text: string; onUndo: () => void; onClose: () => void }) {
  const [held, setHeld] = useState({ hover: false, focus: false })
  const [leaving, setLeaving] = useState(false)
  const left = useRef(6000)
  const paused = held.hover || held.focus
  useEffect(() => {
    if (paused || leaving) return
    const from = Date.now()
    const timer = setTimeout(() => setLeaving(true), left.current)
    return () => { clearTimeout(timer); left.current -= Date.now() - from }
  }, [paused, leaving])
  return (
    <div className="toast nopan" role="status" data-leaving={leaving || undefined}
      onMouseEnter={() => setHeld((h) => ({ ...h, hover: true }))} onMouseLeave={() => setHeld((h) => ({ ...h, hover: false }))}
      onFocus={() => setHeld((h) => ({ ...h, focus: true }))} onBlur={() => setHeld((h) => ({ ...h, focus: false }))}
      onAnimationEnd={() => { if (leaving) onClose() }}>
      <span>{text}</span>
      <button type="button" onClick={() => { onUndo(); onClose() }}>Undo</button>
    </div>
  )
}
