import { useState } from 'react'
import type { Harness, HarnessInfo, ModelOption, RoutineDetail, StartOptions } from '../api-types.ts'
import type { Effort, RunState } from '../core/model.ts'
import { money } from '../graph.ts'
import { reconcileStart, startRules } from './client.ts'

/** The reasoning levels shown before the server has said which ones a harness takes. */
const FALLBACK_EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max']
const EFFORT_LABELS: Record<Effort, string> = { off: 'Off', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' }

/** A harness's models as options, grouped by provider when it names one (pi does). */
const modelOptions = (models: ModelOption[]) => {
  const option = (m: ModelOption) => <option key={m.id} value={m.id}>{m.label}</option>
  if (!models.some((m) => m.provider)) return models.map(option)
  const byProvider = new Map<string, ModelOption[]>()
  for (const m of models) byProvider.set(m.provider ?? '', [...(byProvider.get(m.provider ?? '') ?? []), m])
  return [...byProvider].map(([provider, list]) => (provider
    ? <optgroup key={provider} label={provider}>{list.map(option)}</optgroup>
    : list.map(option)))
}

/** The harness, model and reasoning pickers, the start button, and its confirmation. Shared by Start run and Run again. */
function Start({ label, detail, harnesses, onStart }: { label: string; detail?: RoutineDetail; harnesses?: HarnessInfo[]; onStart: (o: StartOptions) => Promise<void> }) {
  const [opts, setOpts] = useState<StartOptions>({ harness: 'claude' })
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const { canStart, confirm } = startRules(detail)
  const info = harnesses?.find((h) => h.id === opts.harness)
  const efforts = info?.efforts ?? FALLBACK_EFFORTS

  const start = async () => {
    setConfirming(false); setBusy(true); setError(undefined)
    try { await onStart(opts) } catch (e) { setError((e as Error).message); setBusy(false) }
  }

  return (
    <>
      {error && <span className="note" data-bad role="alert">{error}</span>}
      {confirming ? (
        <>
          <span className="note">{confirm}</span>
          <button className="btn accent" onClick={start}>Start</button>
          <button className="btn" onClick={() => setConfirming(false)}>Cancel</button>
        </>
      ) : (
        <>
          <select className="btn" aria-label="Harness" value={opts.harness} onChange={(e) => setOpts((prev) => reconcileStart(prev, e.target.value as Harness, harnesses))}>
            <option value="claude">Claude</option>
            <option value="agy">agy</option>
            <option value="pi">pi</option>
          </select>
          <select className="btn model-pick" aria-label="Model" value={opts.model ?? ''} onChange={(e) => setOpts((prev) => ({ ...prev, model: e.target.value || undefined }))}>
            <option value="">Model: default</option>
            {modelOptions(info?.models ?? [])}
          </select>
          <select className="btn" aria-label="Reasoning" value={opts.effort ?? ''} onChange={(e) => setOpts((prev) => ({ ...prev, effort: (e.target.value || undefined) as Effort | undefined }))}>
            <option value="">Reasoning: default</option>
            {efforts.map((effort) => <option key={effort} value={effort}>{EFFORT_LABELS[effort]}</option>)}
          </select>
          <button className="btn accent" disabled={!canStart || busy} onClick={() => (confirm ? setConfirming(true) : void start())}>{busy ? 'Starting…' : label}</button>
        </>
      )}
    </>
  )
}

/** The toolbar over a routine: what it is, whether it is sound, what a run may cost, Undo, and Start. */
export function DesignBar({ name, detail, harnesses, canUndo, onUndo, note, onStart }: {
  name: string; detail?: RoutineDetail; harnesses?: HarnessInfo[]; canUndo?: boolean; onUndo?: () => void; note?: string
  onStart: (o: StartOptions) => Promise<void>
}) {
  const errors = detail?.issues.filter((i) => i.level === 'error').length ?? 0
  const warnings = (detail?.issues.length ?? 0) - errors
  // A routine is only called valid once the server has opened and checked it; until then nothing is claimed.
  const valid = !detail ? undefined : detail.loadError ? 'Could not load' : errors ? `${errors} error${errors > 1 ? 's' : ''}` : warnings ? `${warnings} warning${warnings > 1 ? 's' : ''}` : 'Valid routine'
  const cost = detail?.ceiling

  return (
    <header className="bar">
      <span className="crumb">Routines <span>/</span> <b>{name}</b></span>
      {valid && <span className="valid" data-bad={errors > 0 || !!detail?.loadError || undefined} title={detail?.issues.map((i) => `${i.level}: ${i.message}`).join('\n')}>{valid}</span>}
      {note && <span className="note" data-bad role="alert">{note}</span>}
      <span className="grow" />
      {canUndo && onUndo && <button className="btn" onClick={onUndo} title="Undo last edit (⌘Z)">Undo</button>}
      {detail?.routine && <span className="ceiling">{cost ? (cost.usd === null ? 'No ceiling' : `Ceiling ${money(cost.usd)}`) : ''}</span>}
      <Start label="Start run" detail={detail} harnesses={harnesses} onStart={onStart} />
    </header>
  )
}

/** What a run that is no longer live offers: the routine it came from, to look at or to start again. */
export type Again = { detail?: RoutineDetail; onStart: (o: StartOptions) => Promise<void>; onOpen: () => void }

/** The toolbar over a run: where it is; Stop while it is live (unless the question strip has its own); after, Run again. */
export function RunBar({ routine, runId, status, live, usd, took, again, harnesses, onStop }: {
  routine: string; runId: string; status: { text: string; state: RunState }; live: boolean; usd: number; took?: string
  again?: Again; harnesses?: HarnessInfo[]; onStop?: () => Promise<string | undefined>
}) {
  const [confirming, setConfirming] = useState(false)
  const [note, setNote] = useState<string>()
  const stop = async () => { setConfirming(false); setNote(await onStop?.()) }
  return (
    <header className="bar">
      <span className="crumb">Runs <span>/</span> <b>{routine}</b> <span>/</span> <code>{runId}</code></span>
      <span className="status" data-state={status.state}><span className="dot" aria-hidden="true" />{status.text}</span>
      <span className="grow" />
      <span className="ceiling" title="Spent so far, judges included once the run ends">Spent {money(usd)}{took && ` · took ${took}`}</span>
      {note && <span className="note" role="status">{note}</span>}
      {!live && again && (
        <>
          <button className="btn" onClick={again.onOpen}>Open in Design</button>
          <Start label="Run again" detail={again.detail} harnesses={harnesses} onStart={again.onStart} />
        </>
      )}
      {live && onStop && (confirming ? (
        <>
          <span className="note">Stop this run? Agents stop mid-step.</span>
          <button className="btn danger" onClick={stop}>Stop run</button>
          <button className="btn" onClick={() => setConfirming(false)}>Keep running</button>
        </>
      ) : <button className="btn" onClick={() => setConfirming(true)}>Stop</button>)}
    </header>
  )
}
