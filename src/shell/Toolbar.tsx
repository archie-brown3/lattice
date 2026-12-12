import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { HarnessInfo, RoutineDetail, StartOptions } from '../api-types.ts'
import type { RunState } from '../core/model.ts'
import { money } from '../graph.ts'
import { forEnv, reconcileTarget, startRules } from './client.ts'
import { PLAY } from './blockIcons.tsx'
import { progress } from './preflight.ts'
import { Preflight } from './Preflight.tsx'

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

/**
 * The start button and the Preflight sheet it opens (CONTEXT.md). Shared by Design's Start run and a run's Run again;
 * the choices, the target and the start error live here so they last while the bar stays mounted.
 */
/** What the sheet may change in the routine: a step's own model, saved to the file. */
export type StepEdit = { setModel: (id: string, model: string | undefined) => Promise<boolean>; error?: string }

function Start({ label, file, detail, harnesses, activeEnv = 'local', targets, saving, edit, onStart, again }: {
  label: string; file?: string; edit?: StepEdit; detail?: RoutineDetail; harnesses?: HarnessInfo[]
  activeEnv?: string; targets?: RunTargetOption[]; saving?: boolean
  onStart: (o: StartOptions, targetEnv: string, targetProject?: string) => Promise<void>
  /** A run's Run again: a plain button with a caret, not the accent Start run. */
  again?: boolean
}) {
  const [opts, setOpts] = useState<StartOptions>({ harness: 'claude' })
  const [pickedEnv, setPickedEnv] = useState<string>(activeEnv)
  const [sheet, setSheet] = useState<{ instant: boolean; closing?: boolean }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const root = useRef<HTMLDivElement>(null)
  const button = useRef<HTMLButtonElement>(null)

  const activeTarget = targets?.find((t) => t.id === pickedEnv) ?? targets?.find((t) => t.id === activeEnv)
  const targetEnvId = activeTarget?.id ?? activeEnv
  // Models, reasoning levels and harnesses are the target's own: this machine's list says nothing about another environment.
  const effectiveHarnesses = targetEnvId === activeEnv ? harnesses ?? activeTarget?.harnesses : activeTarget?.harnesses
  const remote = targetEnvId !== activeEnv
  // A remote environment runs its own copy of the routine: the sheet shows that one.
  const remoteProject = remote ? activeTarget?.projectId : undefined
  const askRemote = Boolean(sheet && remoteProject && file && activeTarget?.hasRoutine)
  const [there, setThere] = useState<{ key: string; detail: RoutineDetail }>()
  const thereKey = `${targetEnvId}/${remoteProject}/${file}`
  useEffect(() => {
    if (!askRemote) return
    let alive = true
    void forEnv(targetEnvId).routine(remoteProject!, file!).then((d) => { if (alive) setThere({ key: thereKey, detail: d }) }, () => undefined)
    return () => { alive = false }
  }, [askRemote, thereKey, targetEnvId, remoteProject, file])
  const shown = remote ? (there?.key === thereKey ? there.detail : undefined) : detail
  const loaded = startRules(detail).canStart
  const missingOnTarget = Boolean(activeTarget && activeTarget.id !== activeEnv && activeTarget.hasRoutine === false)
  const unknownOnTarget = Boolean(activeTarget && activeTarget.id !== activeEnv && activeTarget.hasRoutine === undefined)
  const unavailableTarget = Boolean(activeTarget && (!activeTarget.online || !activeTarget.projectId))
  const canStart = loaded && (!remote || Boolean(shown?.routine)) && !missingOnTarget && !unknownOnTarget && !unavailableTarget && !saving && !busy
  // Shown as it will be sent: a model or reasoning level the target never advertised is not displayed as chosen.
  const chosen = reconcileTarget(opts, effectiveHarnesses)
  const open = Boolean(sheet && !sheet.closing)

  const show = (instant: boolean) => { setError(undefined); setSheet({ instant }) }
  const close = () => {
    setSheet((s) => s && { instant: false, closing: true })
    // A frame later, so a click outside does not take the focus straight back.
    requestAnimationFrame(() => button.current?.focus())
  }
  const start = async () => {
    setBusy(true); setError(undefined)
    // Reconciled in this render, which is the moment it is sent: the target's list may have arrived after the picker was set.
    try { await onStart(chosen, targetEnvId, activeTarget?.projectId); setSheet(undefined) } catch (e) { setError((e as Error).message) }
    setBusy(false)
  }

  const onShortcut = useEffectEvent((e: KeyboardEvent) => {
    if (e.key !== 'Enter' || !(e.metaKey || e.ctrlKey) || e.repeat || e.defaultPrevented) return
    if ((e.target as Element).closest?.('input, textarea')) return
    if (open) { e.preventDefault(); if (canStart) void start() }
    else if (loaded) { e.preventDefault(); show(true) }
  })
  const onOutside = useEffectEvent((e: PointerEvent) => { if (open && !root.current?.contains(e.target as Node)) close() })
  useEffect(() => {
    window.addEventListener('keydown', onShortcut)
    document.addEventListener('pointerdown', onOutside, true)
    return () => { window.removeEventListener('keydown', onShortcut); document.removeEventListener('pointerdown', onOutside, true) }
  }, [])

  return (
    <div
      ref={root}
      className="preflight-anchor"
      onKeyDown={(e) => {
        if (!open) return
        // The sheet's keys are its own: Escape must not also close the inspector, nor "/" open the insert menu under it.
        if (e.key === 'Escape' || e.key === '/') e.stopPropagation()
        if (e.key === 'Escape') close()
      }}
    >
      <button
        ref={button}
        type="button"
        className={again ? 'btn' : 'btn accent start-btn'}
        disabled={!loaded}
        title={detail?.issues.some((i) => i.level === 'error') ? 'Fix the errors before starting' : undefined}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => (open ? close() : show(false))}
      >
        {!again && PLAY}{label}{again && <span className="start-caret" aria-hidden="true">▾</span>}
      </button>
      {sheet && (shown?.routine || remote) && (
        <Preflight
          routine={shown?.routine ?? { name: '', blocks: [] } as never}
          ceiling={shown?.ceiling}
          edit={remote || again ? undefined : edit}
          start={chosen}
          harnesses={effectiveHarnesses}
          targets={targets}
          target={activeTarget}
          remote={remote}
          instant={sheet.instant}
          closing={sheet.closing}
          busy={busy}
          canStart={canStart}
          status={missingOnTarget ? { text: `Routine not on ${activeTarget?.name} yet`, bad: true }
            : unknownOnTarget && !unavailableTarget ? { text: `Checking ${activeTarget?.name} for this routine…` }
            : undefined}
          error={error}
          onTarget={(id) => {
            setPickedEnv(id)
            setError(undefined)
            setOpts((prev) => reconcileTarget(prev, targets?.find((t) => t.id === id)?.harnesses))
          }}
          onChange={setOpts}
          onStart={() => void start()}
          onCancel={close}
          onClosed={() => setSheet(undefined)}
        />
      )}
    </div>
  )
}

/** The toolbar over a routine: what it is, whether it is sound, Undo, and Start run. */
export function DesignBar({ name, file, edit, detail, harnesses, activeEnv, targets, canUndo, onUndo, note, saving, onStart }: {
  name: string; file?: string; edit?: StepEdit; detail?: RoutineDetail; harnesses?: HarnessInfo[]; activeEnv?: string; targets?: RunTargetOption[]
  canUndo?: boolean; onUndo?: () => void; note?: string; saving?: boolean
  onStart: (o: StartOptions, targetEnv: string, targetProject?: string) => Promise<void>
}) {
  const errors = detail?.issues.filter((i) => i.level === 'error').length ?? 0
  const warnings = (detail?.issues.length ?? 0) - errors
  // A routine is only called valid once the server has opened and checked it; until then nothing is claimed.
  const problem = detail?.loadError ? 'Could not load' : errors ? `${errors} error${errors > 1 ? 's' : ''}` : warnings ? `${warnings} warning${warnings > 1 ? 's' : ''}` : undefined

  return (
    <header className="bar design-bar">
      <b className="routine-name">{name}</b>
      {detail && (problem
        ? <span className="valid" data-bad={errors > 0 || !!detail.loadError || undefined} title={detail.issues.map((i) => `${i.level}: ${i.message}`).join('\n')}>{problem}</span>
        : <span className="valid-dot" role="img" title="Valid routine" aria-label="Valid routine" />)}
      {note && <span className="note" data-bad role="alert">{note}</span>}
      <span className="grow" />
      {canUndo && onUndo && <button className="btn" onClick={onUndo} title="Undo last edit (⌘Z)">Undo</button>}
      <Start label="Start run" file={file} edit={edit} detail={detail} harnesses={harnesses} activeEnv={activeEnv} targets={targets} saving={saving} onStart={onStart} />
    </header>
  )
}

/** What a run that is no longer live offers: the routine it came from, to look at or to start again. */
export type Again = {
  file?: string
  detail?: RoutineDetail
  targets?: RunTargetOption[]
  onStart: (o: StartOptions, targetEnv: string, targetProject?: string) => Promise<void>
  onOpen: () => void
}

/** The run's toolbar: where it is; the Canvas | Logs switch; Stop while it is live (unless the question strip has its own); after, Run again. */
export function RunBar({ excludesCodex, routine, runId, status, live, usd, took, steps, ceilingUsd, tab, onTab, errorCount, again, harnesses, activeEnv, onStop }: {
  routine: string; runId: string; status: { text: string; state: RunState }; live: boolean; usd: number; excludesCodex?: boolean; took?: string
  steps?: ReturnType<typeof progress>; ceilingUsd?: number | null
  tab: 'canvas' | 'logs'; onTab: (tab: 'canvas' | 'logs') => void; errorCount?: number
  again?: Again; harnesses?: HarnessInfo[]; activeEnv?: string; onStop?: () => Promise<string | undefined>
}) {
  const [confirming, setConfirming] = useState(false)
  const [note, setNote] = useState<string>()
  const stop = async () => { setConfirming(false); setNote(await onStop?.()) }
  return (
    <header className="bar run-bar">
      <span className="crumb">Runs <span>/</span> <b>{routine}</b> <span>/</span> <code>{runId}</code></span>
      <span className="status" data-state={status.state}><span className="dot" aria-hidden="true" />{status.text}</span>
      <div className="tabs" role="tablist" aria-label="Run view">
        <button className="tab" role="tab" aria-selected={tab === 'canvas' ? 'true' : 'false'} onClick={() => onTab('canvas')}>Canvas</button>
        <button className="tab" role="tab" aria-selected={tab === 'logs' ? 'true' : 'false'} onClick={() => onTab('logs')}>
          Logs{errorCount ? <span className="tab-badge" aria-label={`${errorCount} error${errorCount === 1 ? '' : 's'}`}>{errorCount}</span> : null}
        </button>
      </div>
      <span className="grow" />
      {live && steps && steps.total > 0 && (
        <>
          {steps.total <= 24 && (
            <span className="segments" role="img" aria-label={`${steps.done} of ${steps.total} steps finished`}>
              {steps.states.map((st, i) => <span key={i} className="seg" data-state={st} />)}
            </span>
          )}
          {steps.running && <span className="where">{steps.running}</span>}
        </>
      )}
      <span className="ceiling" title="Spent so far, judges included once the run ends">{excludesCodex ? usd ? `${money(usd)} + Codex` : 'Codex spend unavailable' : live && ceilingUsd != null ? `${money(usd)} of ${money(ceilingUsd)}` : `Spent ${money(usd)}`}{took && ` · took ${took}`}</span>
      {note && <span className="note" role="status">{note}</span>}
      {!live && again && (
        <>
          <button className="btn" onClick={again.onOpen}>Open in Design</button>
          <Start label="Run again" file={again.file} detail={again.detail} harnesses={harnesses} activeEnv={activeEnv} targets={again.targets} onStart={again.onStart} again />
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
