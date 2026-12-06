import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ReactFlow, ReactFlowProvider, Background, BackgroundVariant, useNodesState, useReactFlow, type Edge, type Node } from '@xyflow/react'
import '@xyflow/react/dist/base.css'
import { ExitNode, LoopNode, StepNode, type ExitData, type ExitRow, type LoopData, type StepData } from './nodes'
import { exitId, toGraph } from './graph.ts'
import { edgeAxis, layout } from './layout.ts'
import { useDemoRun, type Live } from './demo.ts'
import { fetchRoutine, useRunLog } from './live.ts'
import { effectMigration } from './core/examples.ts'
import { describe, leaves, refsOf } from './core/conditions.ts'
import { validate } from './core/validate.ts'
import { find } from './core/walk.ts'
import type { Block, Routine, RunState } from './core/model.ts'

const nodeTypes = { step: StepNode, loop: LoopNode, exit: ExitNode }
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`

function describeBlock(b: Block): { kind: string; meta: string; params: [string, string][] } {
  if (b.kind === 'gate') {
    const onFail = b.onFail === 'stop' ? 'stop the run' : typeof b.onFail === 'object' ? `escalate to ${'person' in b.onFail.to ? b.onFail.to.person : 'step' in b.onFail.to ? b.onFail.to.step : b.onFail.to.routine}` : 'go round again'
    return { kind: 'Gate', meta: describe(b.pass), params: [['Passes when', describe(b.pass)], ['On fail', onFail]] }
  }
  if (b.kind !== 'step') return { kind: b.kind, meta: '', params: [] }
  const r = b.run
  if (r.kind === 'agent') return {
    kind: 'Agent', meta: r.role,
    params: [['Role', r.role], ['Session', r.session ?? 'fresh'], ['Budget', r.budget?.usd ? `$${r.budget.usd}` : 'none'], ['Max turns', String(r.budget?.turns ?? '')], ['Reads', (b.in ?? []).join(', ')]],
  }
  if (r.kind === 'command') return { kind: 'Command', meta: 'deterministic', params: [['Command', r.command], ['Outputs', (b.out ?? []).join(', ')]] }
  return { kind: 'Person', meta: r.who, params: [['Who', r.who], ['Asks', r.ask]] }
}

const summary = (o?: Record<string, unknown>) => o && Object.keys(o).length
  ? Object.entries(o).map(([k, v]) => `${k} ${String(v)}`).join(' · ') : undefined

/** What the canvas shows and how it is driven: the scripted demo can be paused and restarted; a real run is only watched. */
type Source = { live: Live; runId?: string; paused?: boolean; waitingOn?: string | null; togglePause?: () => void; approve?: () => void; restart?: () => void }

function Canvas({ routine, source: demo }: { routine: Routine; source: Source }) {
  const { live } = demo
  const graph = useMemo(() => toGraph(routine), [routine])
  const issues = useMemo(() => validate(routine), [routine])
  const [open, setOpen] = useState<Record<string, boolean>>({})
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
    const d: Record<string, StepData | ExitData | LoopData> = {}
    const toggle = (id: string, now: boolean) => () => setOpen((o) => ({ ...o, [id]: !now }))
    for (const n of graph.nodes) {
      if (n.kind === 'trigger') {
        const t = routine.trigger
        const expanded = open.trigger ?? false
        d.trigger = {
          id: 'trigger', kind: 'Trigger', title: t.kind === 'cron' ? 'On a schedule' : t.kind === 'event' ? `On ${t.source}` : 'Run by hand',
          meta: t.kind === 'cron' ? t.schedule : t.kind === 'event' ? t.filter ?? '' : 'manual',
          state: 'done', params: t.kind === 'cron' ? [['Schedule', t.schedule], ['If missed', 'run once on wake']] : [],
          expanded, highlighted: false, toggle: toggle('trigger', expanded), onSize,
        } satisfies StepData
      } else if (n.kind === 'block' && n.block) {
        const b = n.block
        const state: RunState = live.states[b.id] ?? 'idle'
        const attempt = live.attempts[b.id]
        const info = describeBlock(b)
        const agent = b.kind === 'step' && b.run.kind === 'agent'
        const expanded = open[b.id] ?? ((agent && state === 'running') || state === 'waiting')
        d[b.id] = {
          id: b.id, title: b.title ?? b.id, ...info, state, expanded,
          result: state === 'running' ? undefined : [attempt && `#${attempt.n} · $${attempt.usd.toFixed(2)}`, summary(live.outputs[b.id])].filter(Boolean).join(' · ') || undefined,
          highlighted: !!lit?.includes(b.id), toggle: toggle(b.id, expanded), onSize,
          approve: demo.waitingOn === b.id ? demo.approve : undefined,
          escalation: live.escalations[b.id],
          log: agent ? live.log : undefined,
          stats: agent ? [['spent', `$${live.usd.toFixed(2)}`], ['round', String(live.iterations[graph.parentOf[b.id] ?? ''] ?? 1)]] : undefined,
        } satisfies StepData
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
        round: n ? `round ${n} of ${l.limits.iterations}` : `up to ${l.limits.iterations} rounds`,
        meters: [
          ...(l.limits.usd ? [{ label: 'Spend', value: `$${live.usd.toFixed(2)} of $${l.limits.usd}`, fill: live.usd / l.limits.usd }] : []),
          ...(l.limits.minutes ? [{ label: 'Time', value: `${clock(elapsed)} of ${l.limits.minutes}:00`, fill: elapsed / (l.limits.minutes * 60) }] : []),
        ],
        pinned: live.pins[l.id],
        outcome: live.exits[l.id]?.state,
      } satisfies LoopData
    }
    return d
  }, [routine, graph, live, open, lit, demo.waitingOn, demo.approve, onSize, elapsed])

  const [nodes, setNodes, onNodesChange] = useNodesState<Node>([
    ...graph.loops.map((l) => ({ id: l.id, type: 'loop', parentId: graph.parentOf[l.id], position: { x: 0, y: 0 }, data: {}, style: { width: 320, height: 200 }, selectable: false })),
    ...graph.nodes.map((n) => ({ id: n.id, type: n.kind === 'exit' ? 'exit' : 'step', parentId: n.parent, position: { x: 0, y: 0 }, data: {} })),
  ] as Node[])
  const flowNodes = useMemo(() => nodes.map((n) => ({ ...n, data: data[n.id] })), [nodes, data])

  const edges: Edge[] = useMemo(() => graph.edges.map(({ source, target, label }) => {
    const t = live.states[target]
    const flowing = t === 'running' || t === 'waiting'
    const down = edgeAxis(graph, source, target) === 'DOWN'
    return { id: `${source}-${target}`, source, target, sourceHandle: down ? 'b' : 'r', targetHandle: down ? 't' : 'l', label, type: 'smoothstep', animated: flowing, className: flowing ? 'live' : undefined, pathOptions: { borderRadius: 10 } }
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
  }, [key, fonts]) // eslint-disable-line react-hooks/exhaustive-deps

  const status = live.finished
    ? (live.finished === 'done' ? (demo.runId ? 'Run finished' : 'Run finished, all items migrated') : live.finished === 'paused' ? 'Paused' : `Run stopped: ${live.finished}`)
    : demo.waitingOn ? 'Waiting on your review'
    : `${demo.paused ? 'Paused' : 'Running'}, ${clock(elapsed)}`
  const statusState = live.finished === 'done' ? 'done' : live.finished === 'paused' ? 'paused' : live.finished ? 'failed' : demo.waitingOn ? 'waiting' : demo.paused ? 'idle' : 'running'
  const warnings = issues.filter((i) => i.level === 'warning').length
  const errors = issues.length - warnings

  return (
    <div className="app">
      <header className="bar">
        <span className="brand"><span className="mark" aria-hidden="true" />Graph Wizard</span>
        <span className="crumb">Routines <span>/</span> <b>{routine.name}</b>{demo.runId && <> <span>/</span> {demo.runId}</>}</span>
        <span className="status" data-state={statusState}><span className="dot" aria-hidden="true" />{status}</span>
        <span className="grow" />
        <span className="valid" title={issues.map((i) => `${i.level}: ${i.message}`).join('\n') || 'Meets every factory principle'}>
          {errors ? `${errors} error${errors > 1 ? 's' : ''}` : warnings ? `${warnings} warning${warnings > 1 ? 's' : ''}` : 'Valid routine'}
        </span>
        {demo.waitingOn && <span className="inbox">1 needs you</span>}
        {demo.togglePause && <button className="btn" onClick={demo.togglePause} disabled={!!live.finished || !!demo.waitingOn}>{demo.paused ? 'Resume' : 'Pause'}</button>}
        {demo.restart && <button className="btn" onClick={() => { demo.restart?.(); setOpen({}) }}>Restart</button>}
      </header>
      <ReactFlow
        className={phase === 'settled' ? 'settled' : phase === 'loading' ? 'loading' : undefined}
        nodes={flowNodes} edges={edges} nodeTypes={nodeTypes} onNodesChange={onNodesChange as never}
        nodesDraggable={false} nodesConnectable={false} elementsSelectable={false}
        minZoom={0.25} maxZoom={1.5}
      >
        <Background variant={BackgroundVariant.Dots} gap={24} size={1} color="#34312d" />
      </ReactFlow>
    </div>
  )
}

function DemoCanvas() {
  return <Canvas routine={effectMigration} source={useDemoRun(effectMigration)} />
}

function RunCanvas({ runId, routine }: { runId: string; routine: Routine }) {
  return <Canvas routine={routine} source={{ live: useRunLog(runId), runId }} />
}

/** `?run=<id>` shows that run from .gw/runs/<id>/; without it the scripted demo plays. */
function RunLoader({ runId }: { runId: string }) {
  const [found, setFound] = useState<{ routine: Routine } | { error: string }>()
  useEffect(() => { fetchRoutine(runId).then((routine) => setFound({ routine }), (e: Error) => setFound({ error: e.message })) }, [runId])
  if (found && 'routine' in found) return <RunCanvas runId={runId} routine={found.routine} />
  return (
    <div className="app">
      <header className="bar">
        <span className="brand"><span className="mark" aria-hidden="true" />Graph Wizard</span>
        <span className="status" data-state={found ? 'failed' : 'running'}><span className="dot" aria-hidden="true" />{found ? found.error : `Loading run ${runId}`}</span>
      </header>
    </div>
  )
}

export default function App() {
  const runId = new URLSearchParams(location.search).get('run')
  return <ReactFlowProvider>{runId ? <RunLoader runId={runId} /> : <DemoCanvas />}</ReactFlowProvider>
}
