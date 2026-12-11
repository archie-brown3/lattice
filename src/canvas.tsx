import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ReactFlow, Background, BackgroundVariant, useNodesState, useReactFlow, useViewport, ViewportPortal, type Edge, type Node } from '@xyflow/react'
import '@xyflow/react/dist/base.css'
import { ExitNode, JoinNode, LoopNode, StepNode, type ExitData, type ExitRow, type JoinData, type LoopData, type StepData } from './nodes'
import { blockIdForNode, callHref, conditionOf, exitId, failureReason, inspected, joinId, judgeText, keyOpens, money, pinHelp, roundLabel, toGraph } from './graph.ts'
import { clock } from './live.ts'
import { edgeAxis, layout } from './layout.ts'
import type { Live } from './demo.ts'
import { describe, leaves, refsOf } from './core/conditions.ts'
import { find } from './core/walk.ts'
import type { Block, Join, Routine, RunState } from './core/model.ts'
import type { Place } from './core/edit.ts'
import type { PaletteKind } from './shell/blocks.ts'
import { DRAG_MIME } from './shell/Palette.tsx'
import { emptyCases, insertPoints, pointFor, type InsertPoint, type Rect } from './insert.ts'
import { InsertMenu } from './InsertMenu.tsx'

const none: Record<string, boolean> = {}
const nodeTypes = { step: StepNode, loop: LoopNode, exit: ExitNode, join: JoinNode }

const joinLabel = (j?: Join) => (typeof j === 'object' ? `best by ${describe(j.best)}` : j ?? 'all')

function describeBlock(b: Block): { kind: string; meta: string; params: [string, string][] } {
  if (b.kind === 'gate') {
    const onFail = b.onFail === 'stop' ? 'stop the run' : typeof b.onFail === 'object' ? `escalate to ${'person' in b.onFail.to ? b.onFail.to.person : 'step' in b.onFail.to ? b.onFail.to.step : b.onFail.to.routine}` : 'go round again'
    return { kind: 'Gate', meta: describe(b.pass), params: [['Passes when', describe(b.pass)], ['On fail', onFail]] }
  }
  if (b.kind === 'branch') {
    const on = typeof b.on === 'string' ? b.on : describe(b.on)
    return { kind: 'Branch', meta: `on ${on}`, params: [['On', on], ['Cases', [...Object.keys(b.cases), ...(b.else ? ['else'] : [])].join(', ')]] }
  }
  if (b.kind === 'parallel') return { kind: 'Parallel', meta: `${b.branches.length} branches`, params: [['Branches', String(b.branches.length)], ['Join', joinLabel(b.join)]] }
  if (b.kind === 'call') return { kind: 'Call', meta: b.routine, params: [['Routine', b.routine], ['With', Object.entries(b.with ?? {}).map(([k, v]) => `${k}=${v}`).join(', ')]] }
  if (b.kind !== 'step') return { kind: b.kind, meta: '', params: [] }
  const r = b.run
  if (r.kind === 'agent') return {
    kind: 'Agent', meta: r.role,
    params: [['Role', r.role], ['Session', r.session ?? 'fresh'], ['Budget', r.budget?.usd ? money(r.budget.usd) : 'none'], ['Max turns', String(r.budget?.turns ?? '')], ['Reads', (b.in ?? []).join(', ')]],
  }
  if (r.kind === 'command') return { kind: 'Command', meta: 'deterministic', params: [['Command', r.command], ['Outputs', (b.out ?? []).join(', ')]] }
  return { kind: 'Person', meta: r.who, params: [['Who', r.who], ['Asks', r.ask]] }
}

const summary = (o?: Record<string, unknown>) => o && Object.keys(o).length
  ? Object.entries(o).map(([k, v]) => `${k} ${String(v)}`).join(' · ') : undefined

/** What the canvas shows and how it is driven: the scripted demo can be paused and restarted; a real run is only watched. */
export type Source = { live: Live; runId?: string; paused?: boolean; waitingOn?: string | null; togglePause?: () => void; approve?: () => void; restart?: () => void }

export function Canvas({ routine, source: demo, selected, onSelect, dragging, onDropBlock, changed, onInsert, slashAt, insertError, children }: {
  routine: Routine; source: Source; selected?: string; onSelect?: (id: string | null) => void
  dragging?: PaletteKind | null; onDropBlock?: (kind: PaletteKind, at: Place) => void
  /** Blocks the prompt bar just added or changed. */
  changed?: string[]
  /** Offered while the routine can take a new block: draws the "+" points. Answers the new block's id, or nothing if refused. */
  onInsert?: (kind: PaletteKind, place: Place) => Promise<string | undefined>
  insertError?: string
  /** Where "/" adds: asked at the key press. */
  slashAt?: () => Place
  /** Overlays on the canvas area. */
  children?: ReactNode
}) {
  const { live } = demo
  const graph = useMemo(() => toGraph(routine), [routine])
    // Which nodes the person expanded; a restarted run (new `started`) collapses them all again.
  const [opened, setOpened] = useState<{ at: number; map: Record<string, boolean> }>({ at: live.started, map: {} })
  const open = opened.at === live.started ? opened.map : none
  const [lit, setLit] = useState<string[] | null>(null)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(id) }, [])
  const elapsed = Math.max(0, (now - live.started) / 1000)
  const { fitView, screenToFlowPosition } = useReactFlow()

  // Nodes report their own rendered size; the layout re-runs whenever one changes.
  const [sizes, setSizes] = useState<Record<string, { width: number; height: number }>>({})
  const onSize = useCallback((id: string, width: number, height: number) =>
    setSizes((s) => (s[id]?.width === width && s[id]?.height === height ? s : { ...s, [id]: { width, height } })), [])

  // The "+" the pointer or focus is on, and the one whose menu is open.
  const [hovered, setHovered] = useState<Place>()
  const [menu, setMenu] = useState<{ point: InsertPoint; instant?: boolean; closing?: boolean; refused?: boolean }>()
  const [adding, setAdding] = useState(false)
  const openId = menu && !menu.closing ? menu.point.id : undefined
  // An empty case has no canvas point: its chip's "+" opens the menu where it sits.
  const addCases = !!onInsert || adding
  const toggleCase = useCallback((branch: string, key: string, button: Element) => {
    const id = `case:${branch}:${key}`
    const r = button.getBoundingClientRect()
    const at = screenToFlowPosition({ x: r.x + r.width / 2, y: r.y + r.height / 2 }, { snapToGrid: false })
    setMenu((m) => (m && !m.closing && m.point.id === id ? { ...m, closing: true }
      : { point: { id, place: { in: branch, case: key }, ...at, label: `Add a block to case ${key}` } }))
  }, [screenToFlowPosition])

  const data = useMemo(() => {
    const d: Record<string, StepData | ExitData | LoopData | JoinData> = {}
    const toggle = (id: string, now: boolean) => () => setOpened({ at: live.started, map: { ...open, [id]: !now } })
    for (const n of graph.nodes) {
      if (n.kind === 'trigger') {
        const t = routine.trigger
        const expanded = open.trigger ?? false
        d.trigger = {
          id: 'trigger', kind: 'Trigger', title: t.kind === 'cron' ? 'On a schedule' : t.kind === 'event' ? `On ${t.source}` : 'Run by hand',
          meta: t.kind === 'cron' ? t.schedule : t.kind === 'event' ? t.filter ?? '' : 'manual',
          state: live.finished || Object.keys(live.states).length > 0 ? 'done' : 'idle', params: t.kind === 'cron' ? [['Schedule', t.schedule], ['If missed', 'run once on wake']] : [],
          expanded, highlighted: false, toggle: toggle('trigger', expanded), onSize,
        } satisfies StepData
      } else if (n.kind === 'block' && n.block) {
        const b = n.block
        const state: RunState = live.states[b.id] ?? 'idle'
        const attempt = live.attempts[b.id]
        const info = describeBlock(b)
        const agent = b.kind === 'step' && b.run.kind === 'agent'
        const expanded = open[b.id] ?? ((agent && state === 'running') || state === 'waiting')
        const route = live.routes[b.id]
        const took = b.kind !== 'branch' || route === undefined ? undefined : route === null ? `no case for ${live.routeValues[b.id] ?? 'nothing'}` : `took ${route}`
        const child = live.calls[b.id]
        d[b.id] = {
          id: b.id, title: b.title ?? b.id, ...info, state, expanded,
          emptyCases: addCases ? emptyCases(b) : undefined,
          openCase: openId?.startsWith(`case:${b.id}:`) ? openId.slice(`case:${b.id}:`.length) : undefined,
          onAddCase: (key, button) => toggleCase(b.id, key, button),
          command: b.kind === 'step' && b.run.kind === 'command' ? b.run.command : undefined,
          cases: b.kind === 'branch' ? [...Object.keys(b.cases), ...(b.else ? ['else'] : [])] : undefined,
          result: state === 'running' ? undefined : [attempt && `#${attempt.n} · ${money(attempt.usd)}`, summary(live.outputs[b.id]), took].filter(Boolean).join(' · ') || undefined,
          reason: failureReason(live, b.id),
          // A parallel's or a map's verdicts are per candidate: its join node says what the judge saw.
          verdict: b.kind === 'gate' || b.kind === 'branch' ? judgeText(live.verdicts[b.id], conditionOf(b)) : undefined,
          link: child ? { href: callHref(location.search, child), text: `run ${child}` } : undefined,
          highlighted: !!lit?.includes(b.id), toggle: toggle(b.id, expanded), onSize,
          approve: demo.waitingOn === b.id ? demo.approve : undefined,
          escalation: live.escalations[b.id],
          log: agent ? live.log : undefined,
          stats: agent ? [['spent', money(live.usd)], ['round', String(live.iterations[graph.parentOf[b.id] ?? ''] ?? 1)]] : undefined,
          onDropAfter: onDropBlock ? (k) => onDropBlock(k, { after: b.id }) : undefined,
        } satisfies StepData
      } else if (n.kind === 'join' && n.block && (n.block.kind === 'parallel' || n.block.kind === 'map')) {
        const b = n.block
        const j = live.joins[b.id]
        const parent = live.states[b.id]
        const v = live.verdicts[b.id]
        const seen = v && inspected(v, conditionOf(b))
        d[joinId(b.id)] = {
          id: joinId(b.id), title: `Join: ${joinLabel(b.join)}`, onSize,
          state: parent === 'failed' || parent === 'limit' ? 'failed' : j ? 'done' : parent === 'running' ? 'running' : 'idle',
          detail: j ? [`${j.ok} of ${j.of} ok`, ...(j.winner !== undefined ? [`winner #${j.winner + 1}`] : []), ...(seen ? [`judge ${seen}`] : [])] : [],
        } satisfies JoinData
      } else if (n.kind === 'exit' && n.loop) {
        const l = n.loop
        const v = live.verdicts[l.id]
        const byLabel = new Map((v?.children ?? (v ? [v] : [])).map((c) => [c.label, c]))
        const rows: ExitRow[] = leaves(l.until).map((c) => {
          const cv = byLabel.get(describe(c))
          const authority = c.kind === 'judge' ? 'llm' : c.kind === 'approval' ? 'human' : c.kind === 'iterations' ? 'count' : 'deterministic'
          return {
            label: describe(c), authority, status: cv ? (cv.pass ? 'pass' : 'fail') : 'pending', detail: cv?.detail, refs: refsOf(c),
            inspects: cv?.inspects ?? (c.kind === 'judge' ? c.inspects : undefined),
            citations: cv?.citations ? cv.citations.length : undefined,
          }
        })
        const outcome = live.exits[l.id]
        const after = l.checkAfter ? find(routine, l.checkAfter) : undefined
        d[exitId(l.id)] = {
          id: exitId(l.id), rows, mode: l.until.kind === 'all' ? 'all' : l.until.kind === 'any' ? 'any' : 'one',
          checkAfter: after?.title ?? l.checkAfter, feedback: outcome ? undefined : live.feedback[l.id] || undefined, outcome,
          hover: setLit, onSize,
        } satisfies ExitData
      }
    }
    for (const l of graph.loops) {
      const n = live.iterations[l.id]
      d[l.id] = {
        title: l.title ?? l.id,
        round: roundLabel(n, l.limits.iterations, live.exits[l.id]?.state),
        meters: [
          ...(l.limits.usd ? [{ label: 'Spend', value: `${money(live.usd)} of ${money(l.limits.usd)}`, fill: live.usd / l.limits.usd }] : []),
          ...(l.limits.minutes ? [{ label: 'Time', value: `${clock(elapsed)} of ${l.limits.minutes}:00`, fill: elapsed / (l.limits.minutes * 60) }] : []),
        ],
        pinned: live.pins[l.id],
        pinHelp: pinHelp(l.pin),
        outcome: live.exits[l.id]?.state,
        onDropInside: onDropBlock ? (k) => onDropBlock(k, { in: l.id }) : undefined,
      } satisfies LoopData
    }
    for (const m of graph.maps) {
      const it = live.items[m.id]
      d[m.id] = {
        icon: 'map', title: m.title ?? m.id,
        round: it ? `item ${it.index + 1} of ${it.of}` : `up to ${m.max} items`,
        meters: [], outcome: live.exits[m.id]?.state,
        onDropInside: onDropBlock ? (k) => onDropBlock(k, { in: m.id }) : undefined,
      } satisfies LoopData
    }
    return d
  }, [routine, graph, live, open, lit, demo.waitingOn, demo.approve, onSize, elapsed, onDropBlock, addCases, openId, toggleCase])

  const frames = graph.order.flatMap((id) => graph.loops.find((l) => l.id === id) ?? graph.maps.find((m) => m.id === id) ?? [])
  const buildNodes = useCallback((): Node[] => [
    ...frames.map((l) => ({ id: l.id, type: 'loop', parentId: graph.parentOf[l.id], position: { x: 0, y: 0 }, data: {}, style: { width: 320, height: 200 }, selectable: false })),
    ...graph.nodes.map((n) => ({ id: n.id, type: n.kind === 'exit' || n.kind === 'join' ? n.kind : 'step', parentId: n.parent, position: { x: 0, y: 0 }, data: {} })),
    // Every node backed by a block (including loop exits and parallel/map joins) is a tab stop.
  ].map((n) => ({ ...n, focusable: !!blockIdForNode(routine, n.id) })) as Node[], [frames, graph, routine])
  const [nodes, setNodes, onNodesChange] = useNodesState<Node>(buildNodes())
  const structureKey = [...frames.map((f) => `${f.id}:${graph.parentOf[f.id] ?? ''}`), ...graph.nodes.map((n) => `${n.id}:${n.parent ?? ''}`)].join('|')
  useEffect(() => {
    setNodes((prev) => {
      const byId = new Map(prev.map((n) => [n.id, n]))
      return buildNodes().map((n) => {
        const old = byId.get(n.id)
        return old ? { ...n, position: old.position, ...(old.style ? { style: old.style } : {}) } : n
      })
    })
  }, [structureKey]) // eslint-disable-line react-hooks/exhaustive-deps
  // Never pass a node whose data was just removed (e.g. during the render right after deleting a block).
  const flowNodes = useMemo(
    () => nodes.filter((n) => data[n.id] !== undefined).map((n) => {
      const block = blockIdForNode(routine, n.id)
      const domAttributes = { 'data-selected': block && block === selected ? '' : undefined, 'data-changed': block && changed?.includes(block) ? '' : undefined }
      return { ...n, data: data[n.id]!, domAttributes: domAttributes as Node['domAttributes'] }
    }),
    [nodes, data, routine, selected, changed],
  )

  // A save of its own makes `onInsert` go away; the menu waits for the answer.
  if (menu && !onInsert && !adding) setMenu(undefined)
  // The "+" buttons go away with `onInsert` and send no blur or mouseleave.
  if (hovered && !onInsert) setHovered(undefined)
  const openMenu = menu && !menu.closing ? menu : undefined
  const pointed = openMenu?.point.place ?? (onInsert ? hovered : undefined)
  const closeMenu = useCallback((refocus: boolean) => {
    if (refocus) document.querySelector<HTMLElement>('[data-insert][aria-expanded="true"]')?.focus({ preventScroll: true })
    setMenu((m) => (m && !m.closing ? { ...m, closing: true } : m))
  }, [])
  const pick = async (kind: PaletteKind) => {
    if (!onInsert || !menu) return
    setAdding(true)
    setHovered(undefined) // the "+" under the pointer goes away without saying so
    const id = await onInsert(kind, menu.point.place)
    setAdding(false)
    setMenu((m) => (m ? { ...m, closing: !!id, refused: !id } : m))
  }

  const edges: Edge[] = useMemo(() => graph.edges.map(({ source, target, label }) => {
    // Edges that merge turn late, just above their target, so a long one never runs behind a card on the way.
    const merges = graph.edges.filter((e) => e.target === target).length > 1
    const t = live.states[target]
    const flowing = t === 'running' || t === 'waiting'
    const down = edgeAxis(graph, source, target) === 'DOWN'
    const hot = pointed && ('before' in pointed ? pointed.before === target : 'after' in pointed && pointed.after === source)
    const className = [flowing && 'live', hot && 'hot'].filter(Boolean).join(' ') || undefined
    return { id: `${source}-${target}`, source, target, sourceHandle: down ? 'b' : 'r', targetHandle: down ? 't' : 'l', label, type: 'smoothstep', animated: flowing, className, pathOptions: { borderRadius: 10, stepPosition: merges ? 0.85 : 0.5 } }
  }), [graph, live.states, pointed])

  const sizeable = graph.nodes.map((n) => n.id)
  const key = sizeable.map((id) => `${id}:${sizes[id]?.width}x${sizes[id]?.height}`).join('|')
  const first = useRef(true)
  const [fonts, setFonts] = useState(false)
  const [phase, setPhase] = useState<'loading' | 'ready' | 'settled'>('loading')
  useEffect(() => { document.fonts.ready.then(() => setFonts(true)) }, [])
  useEffect(() => {
    if (!fonts || sizeable.some((id) => !sizes[id])) return // node sizes change once the web fonts swap in
    let cancelled = false
    layout(graph, sizes).then((pos) => {
      if (cancelled) return
      setNodes((ns) => ns.map((n) => {
        const p = pos[n.id]
        return p ? { ...n, position: { x: p.x, y: p.y }, style: n.type === 'loop' ? { width: p.width, height: p.height } : undefined } : n
      }))
      if (first.current) {
        first.current = false
        setTimeout(() => { fitView({ padding: 0.08, maxZoom: 1 }); setPhase('ready'); setTimeout(() => setPhase('settled'), 600) }, 120)
      }
    }).catch((e) => console.error('layout failed', e))
    return () => { cancelled = true }
  }, [key, structureKey, fonts]) // eslint-disable-line react-hooks/exhaustive-deps


  const points = useMemo(() => {
    const byId = new Map(nodes.map((n) => [n.id, n]))
    const rects: Record<string, Rect> = {}
    for (const n of nodes) {
      const width = n.measured?.width, height = n.measured?.height
      if (!width || !height) continue
      let { x, y } = n.position
      for (let p = byId.get(n.parentId ?? ''); p; p = byId.get(p.parentId ?? '')) { x += p.position.x; y += p.position.y }
      rects[n.id] = { x, y, width, height }
    }
    return insertPoints(routine, graph, rects)
  }, [routine, graph, nodes])
  const shown = phase === 'loading' ? [] : onInsert ? points : adding && menu ? points.filter((p) => p.id === menu.point.id) : []

  useEffect(() => {
    if (!onInsert || !slashAt || phase === 'loading') return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return
      if ((e.target as Element | null)?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return
      const point = pointFor(routine, points, slashAt())
      if (!point) return
      e.preventDefault()
      setMenu({ point, instant: true })
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [onInsert, slashAt, phase, routine, points])

  return (
      <ReactFlow
        onMoveStart={() => closeMenu(false)}
        className={[phase === 'settled' ? 'settled' : phase === 'loading' ? 'loading' : '', dragging ? 'dragging-block' : ''].filter(Boolean).join(' ') || undefined}
        nodes={flowNodes} edges={edges} nodeTypes={nodeTypes} onNodesChange={onNodesChange as never}
        nodesDraggable={false} nodesConnectable={false} elementsSelectable={false} edgesFocusable={false}
        onDragOver={(e) => { if (!onDropBlock) return; e.preventDefault(); e.dataTransfer.dropEffect = 'copy' }}
        onDrop={(e) => {
          if (!onDropBlock) return
          e.preventDefault()
          const k = (e.dataTransfer.getData(DRAG_MIME) || e.dataTransfer.getData('text/plain')) as PaletteKind
          if (k) onDropBlock(k, {})
        }}
        onKeyDown={(e) => {
          // Only the node itself: Enter on its expand button or call link keeps its own meaning.
          const el = e.target as HTMLElement
          const id = el.classList.contains('react-flow__node') ? keyOpens(routine, e.key, el.dataset.id) : undefined
          if (id) { e.preventDefault(); onSelect?.(id) }
        }}
        onNodeClick={(_, n) => { const target = blockIdForNode(routine, n.id); if (target) onSelect?.(target) }} onPaneClick={() => onSelect?.(null)}
        minZoom={0.25} maxZoom={1.5}
      >
        <Background variant={BackgroundVariant.Dots} gap={24} size={1} color="#34312d" />
        <InsertButtons points={shown} openId={openMenu?.point.id} onHover={setHovered}
          onToggle={(point) => (openMenu?.point.id === point.id ? closeMenu(false) : setMenu({ point }))} />
        {menu && (onInsert || adding) && <MenuAt key={menu.point.id} point={menu.point} instant={menu.instant} adding={adding} closing={!!menu.closing} error={menu.refused ? insertError : undefined}
          onPick={(k) => void pick(k)} onClose={closeMenu} onGone={() => setMenu(undefined)} />}
        {children}
      </ReactFlow>
  )
}

/** The "+" buttons, in canvas coordinates so they pan and zoom with the graph, and the same size on screen at any zoom. */
function InsertButtons({ points, openId, onHover, onToggle }: {
  points: InsertPoint[]; openId?: string; onHover: (place?: Place) => void; onToggle: (point: InsertPoint) => void
}) {
  const { zoom } = useViewport()
  // The last point is the one under the whole routine: always visible, and joined to it by a short line.
  const end = points.at(-1)?.id
  return (
    <ViewportPortal>
      {points.map((p) => (
        <button key={p.id} type="button" className="insert-point nopan nodrag" data-insert="" aria-label={p.label} aria-expanded={p.id === openId} aria-haspopup="listbox"
          data-end={p.id === end && (p.id === 'end' || p.id.startsWith('after:')) ? '' : undefined}
          style={{ left: p.x, top: p.y, transform: `translate(-50%, -50%) scale(${1 / zoom})`, '--stem': `${Math.max(0, Math.min(13, 24 * zoom - 10))}px` } as React.CSSProperties}
          onMouseEnter={() => onHover(p.place)} onMouseLeave={() => onHover()} onFocus={() => onHover(p.place)} onBlur={() => onHover()}
          onClick={(e) => { e.stopPropagation(); onToggle(p) }}>
          <span aria-hidden="true"><svg width="12" height="12" viewBox="0 0 12 12" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"><path d="M6 2v8M2 6h8" /></svg></span>
        </button>
      ))}
    </ViewportPortal>
  )
}

function MenuAt({ point, ...rest }: Omit<Parameters<typeof InsertMenu>[0], 'at'> & { point: InsertPoint }) {
  const { x, y, zoom } = useViewport()
  return <InsertMenu at={{ x: point.x * zoom + x, y: point.y * zoom + y }} {...rest} />
}
