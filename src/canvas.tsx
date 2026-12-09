import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ReactFlow, Background, BackgroundVariant, useNodesState, useReactFlow, type Edge, type Node } from '@xyflow/react'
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

export function Canvas({ routine, source: demo, selected, onSelect, dragging, onDropBlock, changed }: {
  routine: Routine; source: Source; selected?: string; onSelect?: (id: string | null) => void
  dragging?: PaletteKind | null; onDropBlock?: (kind: PaletteKind, at: Place) => void
  /** Blocks the prompt bar just added or changed. */
  changed?: string[]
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
  const { fitView } = useReactFlow()

  // Nodes report their own rendered size; the layout re-runs whenever one changes.
  const [sizes, setSizes] = useState<Record<string, { width: number; height: number }>>({})
  const onSize = useCallback((id: string, width: number, height: number) =>
    setSizes((s) => (s[id]?.width === width && s[id]?.height === height ? s : { ...s, [id]: { width, height } })), [])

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
  }, [routine, graph, live, open, lit, demo.waitingOn, demo.approve, onSize, elapsed, onDropBlock])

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

  const edges: Edge[] = useMemo(() => graph.edges.map(({ source, target, label }) => {
    // Edges that merge turn late, just above their target, so a long one never runs behind a card on the way.
    const merges = graph.edges.filter((e) => e.target === target).length > 1
    const t = live.states[target]
    const flowing = t === 'running' || t === 'waiting'
    const down = edgeAxis(graph, source, target) === 'DOWN'
    return { id: `${source}-${target}`, source, target, sourceHandle: down ? 'b' : 'r', targetHandle: down ? 't' : 'l', label, type: 'smoothstep', animated: flowing, className: flowing ? 'live' : undefined, pathOptions: { borderRadius: 10, stepPosition: merges ? 0.85 : 0.5 } }
  }), [graph, live.states])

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


  return (
      <ReactFlow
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
      </ReactFlow>
  )
}
