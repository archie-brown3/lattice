import { useId, useLayoutEffect, useRef, useState, type DragEvent, type MouseEvent } from 'react'
import { Handle, NodeToolbar, Position, useViewport, type NodeProps, type Node } from '@xyflow/react'
import type { Answer, Authority, Evidence, RunState } from './core/model.ts'
import type { PaletteKind } from './shell/blocks.ts'
import { DRAG_MIME } from './shell/Palette.tsx'

type Sized = { onSize: (id: string, width: number, height: number) => void }
type DropHandler = (kind: PaletteKind) => void

function readDragKind(e: DragEvent): PaletteKind | null {
  const raw = e.dataTransfer.getData(DRAG_MIME) || e.dataTransfer.getData('text/plain')
  return raw ? (raw as PaletteKind) : null
}

export type StepData = Sized & {
  id: string
  kind: string
  title: string
  meta: string
  state: RunState
  command?: string
  cases?: string[]
  /** Cases with no blocks yet; their chip gets a "+". */
  emptyCases?: string[]
  /** The case whose insert menu is open. */
  openCase?: string
  onAddCase?: (key: string, button: Element) => void
  result?: string
  /** Why it failed or hit a limit. */
  reason?: string
  /** A judge's verdict and what it inspected. */
  verdict?: string
  link?: { href: string; text: string }
  params: [string, string][]
  expanded: boolean
  highlighted: boolean
  toggle: () => void
  approve?: () => void
  escalation?: { reason: string; answer?: Answer | null }
  log?: string[]
  stats?: [string, string][]
  onDropAfter?: DropHandler
}

export type ExitRow = {
  label: string; authority: Authority; status: 'pass' | 'fail' | 'pending'; detail?: string; refs: string[]
  inspects?: Evidence[]; citations?: number
}
export type ExitData = Sized & {
  id: string
  rows: ExitRow[]
  mode: 'all' | 'any' | 'one'
  checkAfter?: string
  feedback?: string
  outcome?: { state: string; reason: string }
  hover: (refs: string[] | null) => void
}

export type JoinData = Sized & { id: string; title: string; state: RunState; detail: string[] }

export type LoopData = {
  icon?: 'map'
  title: string
  round: string
  meters: { label: string; value: string; fill: number }[]
  pinned?: { files: number; missing: string[]; changed: string[] }
  pinHelp?: { text: string; globs: string[]; always: string }
  outcome?: string
  onDropInside?: DropHandler
}

const stateLabel: Record<RunState, string> = {
  idle: 'Idle', running: 'Running', waiting: 'Needs you', claimed: 'Claimed', verified: 'Verified', done: 'Done', limit: 'Hit limit', failed: 'Failed', paused: 'Paused', cancelled: 'Cancelled',
}
const authorityLabel: Record<Authority, string> = { deterministic: 'test', llm: 'judge', human: 'person', count: 'count' }

// Semantic zoom: below 60% nodes drop to title and status only.
const useZoomedOut = () => useViewport().zoom < 0.6

/** Reports the element's rendered size, so the layout can grow with what nodes show. */
function useReportSize(id: string, onSize: Sized['onSize']) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const report = () => onSize(id, el.offsetWidth, el.offsetHeight)
    report()
    const ro = new ResizeObserver(report)
    ro.observe(el)
    return () => ro.disconnect()
  }, [id, onSize])
  return ref
}

function PixelBar({ fill, cells = 16 }: { fill: number; cells?: number }) {
  const f = Math.min(1, fill) * cells
  return (
    <span className="pixels" aria-hidden="true">
      {Array.from({ length: cells }, (_, i) => <span key={i} data-on={i < f - 1 || (i < f + 1 && i % 2 === 0) || undefined} />)}
    </span>
  )
}

const Chevron = ({ open }: { open: boolean }) => (
  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true" style={{ transform: open ? 'rotate(180deg)' : undefined }}>
    <path d="M3 4.5 6 7.5 9 4.5" />
  </svg>
)

function KindGlyph({ kind }: { kind: string }) {
  const k = kind.toLowerCase()
  if (k === 'agent') return <span className="kind-glyph" data-k="agent" aria-hidden="true"><svg width="12" height="12" viewBox="0 0 16 16" fill="none"><path d="M8 2l1.8 4.2L14 8l-4.2 1.8L8 14l-1.8-4.2L2 8l4.2-1.8L8 2z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" /></svg></span>
  if (k === 'command') return <span className="kind-glyph" data-k="command" aria-hidden="true"><svg width="12" height="12" viewBox="0 0 16 16" fill="none"><path d="M3 5l3 3-3 3M8 11h5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg></span>
  if (k === 'person') return <span className="kind-glyph" data-k="person" aria-hidden="true"><svg width="12" height="12" viewBox="0 0 16 16" fill="none"><circle cx="8" cy="5.5" r="2.5" stroke="currentColor" strokeWidth="1.5" /><path d="M3.5 13.5c.6-2.3 2.3-3.5 4.5-3.5s3.9 1.2 4.5 3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg></span>
  if (k === 'gate') return <span className="kind-glyph" data-k="gate" aria-hidden="true"><svg width="12" height="12" viewBox="0 0 16 16" fill="none"><path d="M8 2l5.5 6L8 14 2.5 8 8 2z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" /></svg></span>
  if (k === 'branch') return <span className="kind-glyph" data-k="branch" aria-hidden="true"><svg width="12" height="12" viewBox="0 0 16 16" fill="none"><path d="M4 3v10M4 8c0-2 2-3 4-3h4M4 8c0 2 2 3 4 3h4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg></span>
  if (k === 'parallel') return <span className="kind-glyph" data-k="parallel" aria-hidden="true"><svg width="12" height="12" viewBox="0 0 16 16" fill="none"><path d="M3 4h10M3 8h10M3 12h10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg></span>
  return null
}

// Clicks anywhere on a card toggle it, except on controls and inside the open body, where people read and select text.
const fromCard = (e: MouseEvent) => !(e.target as HTMLElement).closest('input, button, a, textarea, select, .step-body')

export function StepNode({ data }: NodeProps<Node<StepData>>) {
  const ref = useReportSize(data.id, data.onSize)
  const compact = useZoomedOut()
  const open = data.expanded && !compact
  const busy = data.state === 'running'
  const [dropOver, setDropOver] = useState(false)
  const kindKey = data.kind.toLowerCase()
  return (
    <div ref={ref} className="step" data-kind={kindKey} data-state={data.state} data-open={open || undefined} data-lit={data.highlighted || undefined} data-drop-over={dropOver || undefined}
      onClick={(e) => { if (fromCard(e)) data.toggle() }}
      onDragOver={(e) => { if (!data.onDropAfter) return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy'; setDropOver(true) }}
      onDragLeave={() => setDropOver(false)}
      onDrop={(e) => {
        if (!data.onDropAfter) return
        e.preventDefault(); e.stopPropagation(); setDropOver(false)
        const k = readDragKind(e)
        if (k) data.onDropAfter(k)
      }}>
      <Handle id="l" type="target" position={Position.Left} />
      <Handle id="t" type="target" position={Position.Top} />
      <div className="step-head">
        <span className="dot" aria-hidden="true" />
        <KindGlyph kind={data.kind} />
        <span className="step-title">{data.title}</span>
        <span className="step-state">{stateLabel[data.state]}</span>
        {!compact && (
          <button className="icon-btn nodrag" onClick={data.toggle} aria-expanded={open} aria-label={open ? `Collapse ${data.title}` : `Expand ${data.title}`}>
            <Chevron open={open} />
          </button>
        )}
      </div>
      {!compact && <div className="step-meta">{data.kind} · {data.meta}</div>}
      {!compact && data.command && <div className="step-cmd"><code>$ {data.command}</code></div>}
      {!compact && data.cases && data.cases.length > 0 && (
        <div className="step-cases">{data.cases.map((c) => (
          <span key={c} className="case">
            <span className="case-chip">{c}</span>
            {data.emptyCases?.includes(c) && (
              <button type="button" className="chip-add nopan nodrag" data-insert="" aria-label={`Add a block to case ${c}`} aria-haspopup="listbox" aria-expanded={data.openCase === c}
                onClick={(e) => { e.stopPropagation(); data.onAddCase?.(c, e.currentTarget) }}>
                <svg width="8" height="8" viewBox="0 0 12 12" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M6 2v8M2 6h8" /></svg>
              </button>
            )}
          </span>
        ))}</div>
      )}
      {!compact && data.result && <div className="step-result"><code>{data.result}</code></div>}
      {!compact && data.verdict && <div className="step-result">{data.verdict}</div>}
      {!compact && data.reason && <div className="step-reason" title={data.reason}>{data.reason}</div>}
      {!compact && data.link && <div className="step-result"><a className="step-link nodrag" href={data.link.href}>{data.link.text}</a></div>}
      {!compact && data.escalation && (
        <div className="escalation" data-answered={data.escalation.answer !== undefined || undefined}>
          <span>Escalated: {data.escalation.reason}</span>
          {data.escalation.answer && (
            <span className="escalation-answer">
              {data.escalation.answer.by}: {data.escalation.answer.decision}{data.escalation.answer.note ? ` — ${data.escalation.answer.note}` : ''}
            </span>
          )}
          {data.escalation.answer === null && <span className="escalation-answer">No answer (paused)</span>}
        </div>
      )}
      {!compact && busy && <div className="step-pad"><span className="pixels busy" aria-hidden="true">{Array.from({ length: 32 }, (_, i) => <span key={i} style={{ animationDelay: `${i * 45}ms` }} />)}</span></div>}

      {open && (
        <div className="step-body">
          <dl className="params">
            {data.params.filter(([, v]) => v !== '').map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
          {data.log && busy && (
            <div className="live">
              {data.stats && <div className="stats">{data.stats.map(([k, v]) => <span key={k}>{k} <b>{v}</b></span>)}</div>}
              <ol role="log" aria-live="polite">
                {data.log.map((l, i) => <li key={l} data-last={i === data.log!.length - 1 || undefined}>{l}</li>)}
              </ol>
            </div>
          )}
        </div>
      )}
      {!compact && data.approve && (
        <div className="actions">
          <button className="btn primary nodrag" onClick={data.approve}>Approve</button>
          <span className="hint">The run is paused here until you decide.</span>
        </div>
      )}
      <Handle id="r" type="source" position={Position.Right} />
      <Handle id="b" type="source" position={Position.Bottom} />
    </div>
  )
}

/** A loop's exit: the entities it is judged against, each with its live verdict. */
export function ExitNode({ data }: NodeProps<Node<ExitData>>) {
  const ref = useReportSize(data.id, data.onSize)
  const compact = useZoomedOut()
  const joiner = data.mode === 'any' ? 'Exit when any holds' : data.mode === 'all' ? 'Exit when all hold' : 'Exit when'
  return (
    <div ref={ref} className="exit" data-outcome={data.outcome?.state}>
      <Handle id="l" type="target" position={Position.Left} />
      <Handle id="t" type="target" position={Position.Top} />
      <div className="exit-head">
        <span>{joiner}</span>
        {data.checkAfter && !compact && <span className="exit-note">checked after {data.checkAfter}</span>}
      </div>
      <ul className="conditions">
        {data.rows.map((r) => (
          <li key={r.label} data-status={r.status} onMouseEnter={() => data.hover(r.refs)} onMouseLeave={() => data.hover(null)}>
            <span className="mark" aria-hidden="true" />
            <span className="cond">{r.label}</span>
            <span className="authority">{authorityLabel[r.authority]}</span>
            {!compact && r.refs.length > 0 && <span className="reads">reads {r.refs.join(', ')}</span>}
            {!compact && r.inspects && r.inspects.length > 0 && (
              <span className="reads">
                inspects {r.inspects.join(', ')}{r.citations !== undefined ? ` · ${r.citations} citation${r.citations === 1 ? '' : 's'}` : ''}
              </span>
            )}
          </li>
        ))}
      </ul>
      {!compact && data.feedback && <p className="feedback">Not yet: {data.feedback}</p>}
      {!compact && data.outcome && <p className="outcome">{data.outcome.state === 'done' ? 'Exited: ' : 'Stopped: '}{data.outcome.reason}</p>}
      <Handle id="r" type="source" position={Position.Right} />
      <Handle id="b" type="source" position={Position.Bottom} />
    </div>
  )
}

/** Where a parallel's branches or a map's items meet: the rule that settles them, and what it settled. */
export function JoinNode({ data }: NodeProps<Node<JoinData>>) {
  const ref = useReportSize(data.id, data.onSize)
  const compact = useZoomedOut()
  return (
    <div ref={ref} className="join" data-state={data.state}>
      <Handle id="l" type="target" position={Position.Left} />
      <Handle id="t" type="target" position={Position.Top} />
      <div className="join-head">
        <span className="dot" aria-hidden="true" />
        <span className="join-title">{data.title}</span>
        {data.state === 'failed' && <span className="step-state">Failed</span>}
      </div>
      {!compact && data.detail.length > 0 && <div className="join-detail">{data.detail.map((d) => <span key={d}>{d}</span>)}</div>}
      <Handle id="r" type="source" position={Position.Right} />
      <Handle id="b" type="source" position={Position.Bottom} />
    </div>
  )
}

/** "N pinned", explained on hover and on keyboard focus. NodeToolbar draws above the nodes inside the loop, which a plain tooltip would not. */
function Pins({ count, help }: { count: number; help: NonNullable<LoopData['pinHelp']> }) {
  const [shown, setShown] = useState(false)
  const id = useId()
  return (
    <>
      <span className="loop-label pins" tabIndex={0} aria-describedby={shown ? id : undefined}
        onMouseEnter={() => setShown(true)} onMouseLeave={() => setShown(false)} onFocus={() => setShown(true)} onBlur={() => setShown(false)}>
        {count} pinned
      </span>
      <NodeToolbar isVisible={shown} position={Position.Top} align="start">
        <div className="pin-help" role="tooltip" id={id}>
          <p>{help.text}{help.globs.map((g) => <code key={g}>{g}</code>)}</p>
          <p>{help.always}</p>
        </div>
      </NodeToolbar>
    </>
  )
}

export function LoopNode({ data }: NodeProps<Node<LoopData>>) {
  const compact = useZoomedOut()
  const pinChanged = (data.pinned?.changed.length ?? 0) > 0
  const [dropOver, setDropOver] = useState(false)
  return (
    <div className="loop" data-outcome={data.outcome} data-flagged={pinChanged || undefined} data-drop-over={dropOver || undefined}
      onDragOver={(e) => { if (!data.onDropInside) return; e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy'; setDropOver(true) }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as globalThis.Node | null)) setDropOver(false) }}
      onDrop={(e) => {
        if (!data.onDropInside) return
        e.preventDefault(); e.stopPropagation(); setDropOver(false)
        const k = readDragKind(e)
        if (k) data.onDropInside(k)
      }}>
      <Handle id="t" type="target" position={Position.Top} />
      <Handle id="l" type="target" position={Position.Left} />
      <Handle id="b" type="source" position={Position.Bottom} />
      <Handle id="r" type="source" position={Position.Right} />
      <header className="loop-head">
        <div className="loop-title">
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
            {data.icon === 'map'
              ? <><path d="M2 3h10M2 7h10M2 11h10" /><path d="M5 1.5v3M9 5.5v3M4 9.5v3" /></>
              : <><path d="M11 5.5A4.5 4.5 0 1 0 11.5 9" /><path d="M11.5 2.5v3h-3" /></>}
          </svg>
          <span>{data.title}</span>
          <span className="loop-label">{data.round}</span>
          {data.pinned && data.pinHelp && <Pins count={data.pinned.files} help={data.pinHelp} />}
        </div>
        {!compact && (data.meters.length > 0 || pinChanged || (data.pinned?.missing.length ?? 0) > 0) && (
          <div className="loop-sub">
            {data.meters.map((m) => (
              <span className="meter" key={m.label}>
                <span>{m.label} <b>{m.value}</b></span>
                <PixelBar fill={m.fill} />
              </span>
            ))}
            {pinChanged && <span className="pin-alert">Pinned changed: {data.pinned!.changed.join(', ')}</span>}
            {(data.pinned?.missing.length ?? 0) > 0 && <span className="pin-missing">Unmatched pin: {data.pinned!.missing.join(', ')}</span>}
          </div>
        )}
      </header>
      {data.onDropInside && <div className="loop-drop-hint" aria-hidden="true">Drop inside {data.title}</div>}
    </div>
  )
}
