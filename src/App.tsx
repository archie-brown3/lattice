import { useEffect, useMemo, useState } from 'react'
import { ReactFlowProvider } from '@xyflow/react'
import { Canvas, type Source } from './canvas'
import { useDemoRun } from './demo.ts'
import { fetchRoutine, legacyBase, runStatus, useRunLog } from './live.ts'
import { effectMigration } from './core/examples.ts'
import { validate } from './core/validate.ts'
import type { Routine } from './core/model.ts'
import Shell from './shell/Shell.tsx'

/** The legacy header bar, now around the shared canvas, so the demo and `?run=` look as they always did. */
function Legacy({ routine, source }: { routine: Routine; source: Source }) {
  const { live } = source
  const issues = useMemo(() => validate(routine), [routine])
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(id) }, [])
  const { text, state } = runStatus(live, source, Math.max(0, (now - live.started) / 1000))
  const warnings = issues.filter((i) => i.level === 'warning').length
  const errors = issues.length - warnings
  return (
    <div className="app">
      <header className="bar">
        <span className="brand"><span className="mark" aria-hidden="true" />Lattice</span>
        <span className="crumb">Routines <span>/</span> <b>{routine.name}</b>{source.runId && <> <span>/</span> {source.runId}</>}</span>
        <span className="status" data-state={state}><span className="dot" aria-hidden="true" />{text}</span>
        <span className="grow" />
        <span className="valid" title={issues.map((i) => `${i.level}: ${i.message}`).join('\n') || 'Meets every factory principle'}>
          {errors ? `${errors} error${errors > 1 ? 's' : ''}` : warnings ? `${warnings} warning${warnings > 1 ? 's' : ''}` : 'Valid routine'}
        </span>
        {source.waitingOn && <span className="inbox">1 needs you</span>}
        {source.togglePause && <button className="btn" onClick={source.togglePause} disabled={!!live.finished || !!source.waitingOn}>{source.paused ? 'Resume' : 'Pause'}</button>}
        {source.restart && <button className="btn" onClick={source.restart}>Restart</button>}
      </header>
      <Canvas routine={routine} source={source} />
    </div>
  )
}

function DemoCanvas() {
  return <Legacy routine={effectMigration} source={useDemoRun(effectMigration)} />
}

function RunCanvas({ runId, routine }: { runId: string; routine: Routine }) {
  return <Legacy routine={routine} source={{ live: useRunLog(legacyBase(runId)), runId }} />
}

/** `?run=<id>` shows that run from .lattice/runs/<id>/; without it the scripted demo plays. */
function RunLoader({ runId }: { runId: string }) {
  const [found, setFound] = useState<{ routine: Routine } | { error: string }>()
  useEffect(() => { fetchRoutine(legacyBase(runId)).then((routine) => setFound({ routine }), (e: Error) => setFound({ error: e.message })) }, [runId])
  if (found && 'routine' in found) return <RunCanvas runId={runId} routine={found.routine} />
  return (
    <div className="app">
      <header className="bar">
        <span className="brand"><span className="mark" aria-hidden="true" />Lattice</span>
        <span className="status" data-state={found ? 'failed' : 'running'}><span className="dot" aria-hidden="true" />{found ? found.error : `Loading run ${runId}`}</span>
      </header>
    </div>
  )
}

/** The shell is the app. `?demo` plays the scripted demo, and `?run=<id>` (with no `project`) opens that run from .lattice/runs/ as it always did. */
export default function App() {
  const q = new URLSearchParams(location.search)
  const runId = q.get('run')
  const view = q.has('demo') ? <DemoCanvas /> : runId && !q.has('project') ? <RunLoader runId={runId} /> : <Shell />
  return <ReactFlowProvider>{view}</ReactFlowProvider>
}
