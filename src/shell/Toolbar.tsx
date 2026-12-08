import { useState } from 'react'
import type { Harness, HarnessInfo, ModelOption, RoutineDetail, StartOptions } from '../api-types.ts'
import type { Effort, RunState } from '../core/model.ts'
import { money } from '../graph.ts'
import { harnessOptions, reconcileStart, reconcileTarget, startRules } from './client.ts'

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

export type RunTargetOption = {
  id: string
  name: string
  online: boolean
  projectId?: string
  warning?: string
  hasRoutine?: boolean
  nameOnly?: boolean
  harnesses?: HarnessInfo[]
}

/** The environment, harness, model and reasoning pickers, the start button, and its confirmation. Shared by Start run and Run again. */
function Start({ label, detail, harnesses, activeEnv = 'local', targets, onStart }: {
  label: string; detail?: RoutineDetail; harnesses?: HarnessInfo[]
  activeEnv?: string; targets?: RunTargetOption[]
  onStart: (o: StartOptions, targetEnv: string, targetProject?: string) => Promise<void>
}) {
  const [opts, setOpts] = useState<StartOptions>({ harness: 'claude' })
  const [pickedEnv, setPickedEnv] = useState<string>(activeEnv)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  const activeTarget = targets?.find((t) => t.id === pickedEnv) ?? targets?.find((t) => t.id === activeEnv)
  const targetEnvId = activeTarget?.id ?? activeEnv
  // Models, reasoning levels and harnesses are the target's own: this machine's list says nothing about another environment.
  const effectiveHarnesses = targetEnvId === activeEnv ? harnesses ?? activeTarget?.harnesses : activeTarget?.harnesses
  const { canStart: baseCanStart, confirm: costConfirm } = startRules(detail)
  const missingOnTarget = Boolean(activeTarget && activeTarget.id !== activeEnv && activeTarget.hasRoutine === false)
  const unknownOnTarget = Boolean(activeTarget && activeTarget.id !== activeEnv && activeTarget.hasRoutine === undefined)
  const unavailableTarget = Boolean(activeTarget && (!activeTarget.online || !activeTarget.projectId))
  const canStart = baseCanStart && !missingOnTarget && !unknownOnTarget && !unavailableTarget
  // A name-only match is never assumed to be the same project: say so, and ask before a run starts in it.
  const asks = [
    activeTarget?.nameOnly && `Matched by name only: check the folder on ${activeTarget.name}.`,
    activeTarget?.warning,
    costConfirm,
  ].filter((s): s is string => Boolean(s))
  const confirm = asks.length === 0 ? undefined
    : costConfirm ? asks.join(' ')
    : activeTarget ? `${asks.join(' ')} Start on ${activeTarget.name}?`
    : asks.join(' ')

  // Shown as it will be sent: a model or reasoning level the target never advertised is not displayed as chosen.
  const chosen = reconcileTarget(opts, effectiveHarnesses)
  const info = effectiveHarnesses?.find((h) => h.id === chosen.harness)
  const efforts = info?.efforts ?? FALLBACK_EFFORTS

  const start = async () => {
    setConfirming(false); setBusy(true); setError(undefined)
    // Reconciled in this render, which is the moment it is sent: the target's list may have arrived after the picker was set.
    try { await onStart(chosen, targetEnvId, activeTarget?.projectId) } catch (e) { setError((e as Error).message); setBusy(false) }
  }

  return (
    <>
      {error && <span className="note" data-bad role="alert">{error}</span>}
      {!error && missingOnTarget && activeTarget && <span className="note" data-bad>Routine not on {activeTarget.name} yet</span>}
      {!error && !missingOnTarget && unknownOnTarget && activeTarget && <span className="note">Checking {activeTarget.name} for this routine…</span>}
      {confirming ? (
        <>
          <span className="note">{confirm}</span>
          <button className="btn accent" onClick={start}>Start</button>
          <button className="btn" onClick={() => setConfirming(false)}>Cancel</button>
        </>
      ) : (
        <>
          {targets && targets.length > 1 && (
            <select
              className="btn env-pick"
              aria-label="Run environment"
              value={targetEnvId}
              onChange={(e) => {
                const nextId = e.target.value
                setPickedEnv(nextId)
                setError(undefined)
                const nextHarnesses = targets.find((t) => t.id === nextId)?.harnesses
                setOpts((prev) => reconcileTarget(prev, nextHarnesses))
              }}
            >
              {targets.map((t) => {
                const disabled = !t.online || !t.projectId
                const suffix = !t.online ? ' (offline)' : !t.projectId ? ' (project not here)' : ''
                return <option key={t.id} value={t.id} disabled={disabled}>On: {t.name}{suffix}</option>
              })}
            </select>
          )}
          <select className="btn" aria-label="Harness" value={chosen.harness} onChange={(e) => setOpts((prev) => reconcileStart(reconcileTarget(prev, effectiveHarnesses), e.target.value as Harness, effectiveHarnesses))}>
            {harnessOptions(effectiveHarnesses).map((h) => <option key={h.id} value={h.id} disabled={!h.available}>{h.available ? h.label : `${h.label} (not on ${activeTarget?.name ?? 'this machine'})`}</option>)}
          </select>
          <select className="btn model-pick" aria-label="Model" value={chosen.model ?? ''} onChange={(e) => setOpts((prev) => ({ ...reconcileTarget(prev, effectiveHarnesses), model: e.target.value || undefined }))}>
            <option value="">Model: default</option>
            {modelOptions(info?.models ?? [])}
          </select>
          <select className="btn" aria-label="Reasoning" value={chosen.effort ?? ''} onChange={(e) => setOpts((prev) => ({ ...reconcileTarget(prev, effectiveHarnesses), effort: (e.target.value || undefined) as Effort | undefined }))}>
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
export function DesignBar({ name, detail, harnesses, activeEnv, targets, canUndo, onUndo, note, onStart }: {
  name: string; detail?: RoutineDetail; harnesses?: HarnessInfo[]; activeEnv?: string; targets?: RunTargetOption[]
  canUndo?: boolean; onUndo?: () => void; note?: string
  onStart: (o: StartOptions, targetEnv: string, targetProject?: string) => Promise<void>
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
      <Start label="Start run" detail={detail} harnesses={harnesses} activeEnv={activeEnv} targets={targets} onStart={onStart} />
    </header>
  )
}

/** What a run that is no longer live offers: the routine it came from, to look at or to start again. */
export type Again = {
  detail?: RoutineDetail
  targets?: RunTargetOption[]
  onStart: (o: StartOptions, targetEnv: string, targetProject?: string) => Promise<void>
  onOpen: () => void
}

/** The toolbar over a run: where it is; Stop while it is live (unless the question strip has its own); after, Run again. */
export function RunBar({ routine, runId, status, live, usd, took, again, harnesses, activeEnv, onStop }: {
  routine: string; runId: string; status: { text: string; state: RunState }; live: boolean; usd: number; took?: string
  again?: Again; harnesses?: HarnessInfo[]; activeEnv?: string; onStop?: () => Promise<string | undefined>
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
          <Start label="Run again" detail={again.detail} harnesses={harnesses} activeEnv={activeEnv} targets={again.targets} onStart={again.onStart} />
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
