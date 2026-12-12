// The Preflight sheet (CONTEXT.md): where a run goes, what each step runs on and what it may cost.
// It only draws; Toolbar.tsx holds the choices, the target and the start.
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { Harness, HarnessInfo, RoutineDetail, StartOptions } from '../api-types.ts'
import type { Effort, Routine } from '../core/model.ts'
import { steps } from '../core/walk.ts'
import { money } from '../graph.ts'
import { BLOCK_ICONS, PLAY } from './blockIcons.tsx'
import { harnessOptions, reconcileStart, reconcileTarget } from './client.ts'
import { EFFORT_LABELS } from './inspect.ts'
import { copyText } from './logs-view.ts'
import { modelOptions } from './modelOptions.tsx'
import { preflightRows, roundsLine, type PreflightRow } from './preflight.ts'
import type { RunTargetOption, StepEdit } from './Toolbar.tsx'

const WARN_ABOVE_USD = 5 // graph's rule (src/node/cli.ts): look twice above this

const ICONS: Record<PreflightRow['icon'], ReactNode> = {
  agent: BLOCK_ICONS.agent, command: BLOCK_ICONS.command, person: BLOCK_ICONS.human, checkpoint: BLOCK_ICONS.gate,
  call: <svg viewBox="0 0 16 16" fill="none"><path d="M5 11l6-6M6 5h5v5" stroke="var(--t2)" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>,
}

type Choice = { id: string; label: string; disabled?: boolean; title?: string }

function Segmented({ label, value, choices, onPick }: { label: string; value: string; choices: Choice[]; onPick: (id: string) => void }) {
  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (!step) return
    e.preventDefault()
    const open = choices.filter((c) => !c.disabled)
    const next = open[(open.findIndex((c) => c.id === value) + step + open.length) % open.length]
    if (!next) return
    onPick(next.id)
    e.currentTarget.querySelector<HTMLElement>(`[data-id="${CSS.escape(next.id)}"]`)?.focus()
  }
  return (
    <div className="preflight-field">
      <span className="preflight-label">{label}</span>
      <div className="segmented" role="radiogroup" aria-label={label} onKeyDown={move}>
        {choices.map((c) => (
          <button key={c.id} type="button" role="radio" data-id={c.id} aria-checked={c.id === value} tabIndex={c.id === value ? 0 : -1}
            disabled={c.disabled} title={c.title} onClick={() => onPick(c.id)}>{c.label}</button>
        ))}
      </div>
    </div>
  )
}

export function Preflight({ edit, routine, ceiling, start, harnesses, targets, target, remote, instant, closing, busy, canStart, status, error, onTarget, onChange, onStart, onCancel, onClosed }: {
  edit?: StepEdit; routine: Routine; ceiling: RoutineDetail['ceiling']; start: StartOptions; harnesses?: HarnessInfo[]
  targets?: RunTargetOption[]; target?: RunTargetOption; remote: boolean
  instant: boolean; closing?: boolean; busy: boolean; canStart: boolean
  status?: { text: string; bad?: boolean }; error?: string
  onTarget: (id: string) => void; onChange: (next: StartOptions) => void
  onStart: () => void; onCancel: () => void; onClosed: () => void
}) {
  const sheet = useRef<HTMLDivElement>(null)
  // The sheet takes the focus, not Start, so a plain Enter cannot spend money.
  useEffect(() => { sheet.current?.focus() }, [])
  const [copied, setCopied] = useState(false)
  const [edited, setEdited] = useState<string[]>([])
  const pickModel = async (id: string, value: string) => {
    if (await edit?.setModel(id, value || undefined)) setEdited((e) => [...new Set([...e, id])])
  }
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [copied])

  const info = harnesses?.find((h) => h.id === start.harness)
  const rows = preflightRows(routine, start, harnesses)
  const rounds = roundsLine(routine)
  const usd = ceiling?.usd ?? null
  const set = (next: Partial<StartOptions>) => onChange({ ...reconcileTarget(start, harnesses), ...next })
  const codex = steps(routine).some(({ run }) => run.kind === 'agent' && (run.harness ?? start.harness) === 'codex')
  const interactive = steps(routine).some(({ run }) => run.kind === 'agent' && (run.host ?? start.host) === 'herdr')
  const warnings = [
    interactive ? 'Herdr opens a tab per attempt. Use fresh sessions and time limits. Spend is unavailable.' : undefined,
    codex ? 'Codex runs with full access, including review steps. Use time limits only.' : undefined,
    // A name-only match is never assumed to be the same project: say so before a run starts in it.
    remote && target?.nameOnly ? `Matched by name only: check the folder on ${target.name}.` : undefined,
    remote ? target?.warning : undefined,
    ...rows.map((r) => (r.right.kind === 'model' ? r.right.warning : undefined)),
  ].filter((w): w is string => Boolean(w))

  return (
    <div ref={sheet} className="preflight" role="dialog" aria-label="Review run" tabIndex={-1}
      data-instant={instant || undefined} data-closing={closing || undefined}
      onAnimationEnd={(e) => { if (closing && e.target === e.currentTarget) onClosed() }}>
      <fieldset disabled={busy}>
        <div className="preflight-head">
          {targets && targets.length > 1 && (
            <Segmented label="Run on" value={target?.id ?? ''} onPick={onTarget}
              choices={targets.map((t) => ({
                id: t.id, disabled: !t.online || !t.projectId,
                label: `${t.name}${!t.online ? ' (offline)' : !t.projectId ? ' (project not here)' : ''}`,
              }))} />
          )}
          <Segmented label="Session host" value={start.host ?? 'headless'}
            onPick={id => set({ host: id === 'herdr' ? 'herdr' : 'headless' })}
            choices={[{ id: 'headless', label: 'Headless' }, { id: 'herdr', label: 'Herdr' }]} />
          <Segmented label="Harness"  value={start.harness}
            onPick={(id) => onChange(reconcileStart(reconcileTarget(start, harnesses), id as Harness, harnesses))}
            choices={harnessOptions(harnesses).map((h) => ({
              id: h.id, label: h.label, disabled: !h.available,
              title: h.available ? undefined : `${h.label} (not on ${target?.name ?? 'this machine'})`,
            }))} />
          <label className="preflight-field">
            <span className="preflight-label">Model</span>
            <select className="btn" value={start.model ?? ''} onChange={(e) => set({ model: e.target.value || undefined })}>
              <option value="">Harness default</option>
              {modelOptions(info?.models ?? [])}
            </select>
          </label>
          <label className="preflight-field">
            <span className="preflight-label">Reasoning</span>
            <select className="btn" value={start.effort ?? ''} onChange={(e) => set({ effort: (e.target.value || undefined) as Effort | undefined })}>
              <option value="">Harness default</option>
              {(info?.efforts ?? []).map((effort) => <option key={effort} value={effort}>{EFFORT_LABELS[effort]}</option>)}
            </select>
          </label>
          <p className="preflight-hint">Applies to steps that don't set their own.</p>
        </div>
        <ul className="preflight-steps">
          {rows.map((r) => (
            <li key={r.id}>
              {ICONS[r.icon]}
              <div className="preflight-step"><span title={r.title}>{r.title}</span><span>{r.sub}</span></div>
              {r.right.kind === 'note' ? <span className="preflight-value" data-note title={r.right.text}>{r.right.text}</span>
                : r.right.kind === 'model' && edit
                  ? (
                    <select className="preflight-model" aria-label={`Model for ${r.title}`} value={r.right.value} data-edited={edited.includes(r.id) || undefined}
                      onChange={(e) => void pickModel(r.id, e.target.value)}>
                      <option value="">{r.right.defaultLabel}</option>
                      {modelOptions(r.right.options)}
                    </select>
                  )
                  : <span className="preflight-value">{r.right.kind === 'judge' ? r.right.model : r.right.label}</span>}
            </li>
          ))}
        </ul>
        <div className="preflight-foot">
          {status && <p data-bad={status.bad || undefined}>{status.text}</p>}
          {warnings.map((w) => <p key={w}>{w}</p>)}
          {edit?.error && <p data-bad role="alert">{edit.error}</p>}
          {error && (
            <p className="preflight-error" data-bad>
              <span role="alert">{error}</span>
              <button type="button" className="btn" onClick={async () => { if (await copyText(error)) setCopied(true) }}>{copied ? 'Copied' : 'Copy'}</button>
            </p>
          )}
          <div className="preflight-cost">
            <b data-bad={usd === null || undefined}>{usd === null ? 'No spending ceiling' : `At most ${money(usd)}`}</b>
            {usd === null && ceiling && ceiling.unbounded.length > 0 && <span>No cap on: {ceiling.unbounded.join(', ')}</span>}
            {rounds && <span>{rounds}</span>}
            {usd !== null && usd > WARN_ABOVE_USD && <span data-over>Above {money(WARN_ABOVE_USD)}. Check before starting.</span>}
          </div>
          <button type="button" className="btn cancel" onClick={onCancel}>Cancel</button>
          <button type="button" className="btn accent" disabled={!canStart} onClick={onStart}>{PLAY}{busy ? 'Starting…' : 'Start\u00a0 ⌘↩'}</button>
        </div>
      </fieldset>
    </div>
  )
}
