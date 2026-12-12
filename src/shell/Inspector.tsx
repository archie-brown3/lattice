import { useEffect, useRef, useState } from 'react'
import type { AttemptDetail, HarnessInfo } from '../api-types.ts'
import { describe } from '../core/conditions.ts'
import { HARNESSES, type Block, type Condition, type Evidence, type Harness, type Op } from '../core/model.ts'
import type { Issue } from '../core/validate.ts'
import type { Live } from '../demo.ts'
import type { PaletteKind } from './blocks.ts'
import { forEnv, remoteResumeCommand } from './client.ts'
import type { Editor } from './editor.ts'
import { RunReport, type RunSource } from './Diagnostics.tsx'
import { attemptRows, resultWords, STATE_WORD, stateLine } from './diagnostics.ts'
import { EFFORT_LABELS, HARNESS_LABELS, inspect, manifestView, maxTurnsNoLimit, money, reconcileStep, resumeCommand, stepHarnessOptions, toggleMaxTurnsNoLimit, withModel } from './inspect.ts'
import { modelOptions } from './modelOptions.tsx'

/** The rows EditFields carries for a block, so a run keeps the rest listed under the form. */
function formRows(b: Block): string[] {
  if (b.kind === 'gate') return ['Passes when', 'On fail']
  if (b.kind === 'loop') return ['Until', 'Limits', 'Also pins']
  if (b.kind !== 'step') return []
  return b.run.kind === 'agent' ? ['Role', 'Harness', 'Session host', 'Model', 'Effort', 'Budget', 'Prompt']
    : b.run.kind === 'command' ? ['Command'] : ['Who', 'Asks']
}

/**
 * The Node Inspector, over the canvas's right edge. In Design it edits the block (Details open, Engineering closed);
 * with a run selected it leads with how the block is doing, and its settings are one click down.
 *
 * `editBlock` is the file's own copy of the block when a run is selected: an edit changes the routine file, not the run's snapshot.
 */
export function Inspector({ block, editBlock, live, issues, env, ssh, projectPath, project, run, routine, running, now, onOpenLog, editor, locked, harnesses, onClose }: {
  block: Block; editBlock?: Block; live?: Live; issues?: Issue[]; env?: string; ssh?: string; projectPath?: string; project: string; run?: string
  /** With a run: the routine's name, whether the run is still going, the time now and how to open a log stream. */
  routine?: string; running?: boolean; now?: number; onOpenLog?: (stream: string) => void
  editor?: Editor; harnesses?: HarnessInfo[]; onClose: () => void
  /** The prompt bar is editing this routine, or a run too young to edit past is still going. */
  locked?: boolean
}) {
  const { summary, details, engineering } = inspect(block, live, issues)
  const problems = engineering.issues
  // A run's settings may only be edited where the routine file still has the block; the run's copy is never written.
  const editing = editBlock ?? (run ? undefined : block)
  const canEdit = Boolean(editor?.editable && editing)
  const source: RunSource | undefined = run && live && onOpenLog ? { env, project, run, running: Boolean(running), onOpenLog } : undefined
  // A loop logs no state until it exits, so one still going (or cut off) is read from its iterations.
  const iteration = source && block.kind === 'loop' && !summary.state ? live!.iterations[block.id] : undefined
  const state = summary.state ?? (iteration === undefined ? 'idle' : source!.running ? 'running' : 'cancelled')
  const rows = source ? attemptRows(live!, block.id, source.running, now ?? 0) : []
  // The Settings tag sums up what the form below edits: the file's block when there is one, else the run's.
  const shown = editing ?? block
  const agent = shown.kind === 'step' && shown.run.kind === 'agent' ? shown.run : undefined
  const gist = source && agent ? [agent.role, agent.effort, agent.budget?.usd === undefined ? undefined : `$${agent.budget.usd.toFixed(2)} cap`].filter(Boolean).join(' · ') : ''
  // With a run selected, the rows the form cannot carry still belong to the run, so they stay listed under it.
  const rest = run && editing ? details.filter(([k]) => !formRows(editing).includes(k)) : []
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    addEventListener('keydown', esc)
    return () => removeEventListener('keydown', esc)
  }, [onClose])

  return (
    <aside className="inspector" aria-label={`Inspector: ${summary.title}`}>
      <header className="insp-head">
        <div className="insp-kind"><span>{summary.kind}</span><code>{block.id}</code></div>
        <button className="icon-btn" onClick={onClose} aria-label="Close inspector"><svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><path d="M2 2l8 8M10 2l-8 8" /></svg></button>
      </header>
      <div className="insp-body">
        {locked && canEdit && !run && <p className="insp-locked" role="status">The prompt bar is editing this routine…</p>}
        <section className="insp-summary" data-state={state}>
          <h2>{summary.title}</h2>
          <p className="insp-state"><span className="dot" aria-hidden="true" />{iteration !== undefined ? `${source!.running ? 'Running ·' : 'Stopped in'} iteration ${iteration}` : source ? stateLine(rows, state) : STATE_WORD[state]}</p>
          {/* With attempts, the cards below say why; these lines would repeat them. */}
          {rows.length === 0 && summary.reason && <p className="insp-line">{summary.reason}</p>}
          {rows.length === 0 && summary.line && <p className="insp-line">{summary.line}</p>}
        </section>

        {source && <RunReport source={source} block={block.id} routine={routine!} state={state} rows={rows} failure={live!.failures.findLast((f) => f.at === block.id)} />}

        <details className="insp-level" open={!run || Boolean(agent && canEdit)}>
          <summary>{source ? 'Settings' : 'Details'}{problems.length > 0 && <span className="tag bad">{problems.length} issue{problems.length > 1 ? 's' : ''}</span>}{gist && <span className="tag">{gist}</span>}</summary>
          {canEdit && editor && editing
            ? <>
                <fieldset className="insp-lock" disabled={locked}>
                  <EditFields key={editing.id} block={editing} editor={editor} harnesses={harnesses} onRemoved={onClose} canRemove={!run}
                    note={run ? (locked ? 'Locked while the run is going. Settings apply to the next one.' : 'Changes apply to the next run.') : undefined} />
                </fieldset>
                {rest.length > 0 && <dl>{rest.map(([k, v]) => <div key={k}><dt>{k}</dt><dd data-mono={k === 'Reads' || k === 'Writes' || undefined}>{v}</dd></div>)}</dl>}
              </>
            : <dl>{details.map(([k, v]) => <div key={k}><dt>{k}</dt><dd data-mono={k === 'Command' || k === 'Reads' || k === 'Writes' || undefined}>{v}</dd></div>)}</dl>}
          {problems.map((i, n) => <p key={n} className="insp-issue" data-level={i.level}><b>{i.level}</b> {i.message}</p>)}
        </details>

        <details className="insp-level">
          <summary>Engineering{engineering.attempts.length > 0 && <span className="tag mono">{engineering.attempts.length} attempt{engineering.attempts.length > 1 ? 's' : ''}</span>}</summary>
          {engineering.attempts.length === 0
            ? <p className="empty">{run ? 'No attempts yet.' : 'Attempts appear once the routine has run.'}</p>
            : <Attempts key={block.id} step={block.id} attempts={engineering.attempts} env={env} ssh={ssh} projectPath={projectPath} project={project} run={run} />}
        </details>
      </div>
    </aside>
  )
}

function TextField({ label, value, mono, multi, list, onSave }: {
  label: string; value: string; mono?: boolean; multi?: boolean; list?: string; onSave: (v: string) => void
}) {
  const [edit, setEdit] = useState<{ base: string; draft: string }>({ base: value, draft: value })
  const draft = edit.base === value ? edit.draft : value
  const setDraft = (next: string) => setEdit({ base: value, draft: next })
  const commit = () => { if (draft !== value) onSave(draft) }
  return (
    <label className="insp-field">
      <span>{label}</span>
      {multi
        ? <textarea value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.currentTarget.blur() } }} />
        : <input list={list} data-mono={mono || undefined} value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setDraft(value); e.currentTarget.blur() } }} />}
    </label>
  )
}

function NumberField({ label, value, step, min, onSave }: {
  label: string; value: number | undefined; step?: number; min?: number; onSave: (v: number | undefined) => void
}) {
  const str = value === undefined ? '' : String(value)
  const [edit, setEdit] = useState<{ base: string; draft: string }>({ base: str, draft: str })
  const draft = edit.base === str ? edit.draft : str
  const setDraft = (next: string) => setEdit({ base: str, draft: next })
  const commit = () => {
    if (draft === str) return
    const trimmed = draft.trim()
    if (!trimmed) { onSave(undefined); return }
    const n = Number(trimmed)
    if (!Number.isNaN(n)) onSave(n)
  }
  return (
    <label className="insp-field">
      <span>{label}</span>
      <input type="number" step={step} min={min} value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); if (e.key === 'Escape') { setDraft(str); e.currentTarget.blur() } }} />
    </label>
  )
}

function MaxTurnsField({ value, onSave }: { value: number | undefined; onSave: (v: number | undefined) => void }) {
  const str = value === undefined ? '' : String(value)
  const [edit, setEdit] = useState<{ base: string; draft: string }>({ base: str, draft: str })
  const [editingCustom, setEditingCustom] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const draft = edit.base === str ? edit.draft : str
  const setDraft = (next: string) => setEdit({ base: str, draft: next })
  const noLimit = maxTurnsNoLimit(value, editingCustom)

  const commit = () => {
    const trimmed = draft.trim()
    if (!trimmed) {
      setEditingCustom(false)
      if (value !== undefined) onSave(undefined)
      return
    }
    const n = Number(trimmed)
    if (!Number.isNaN(n) && n >= 1) {
      const rounded = Math.round(n)
      setEditingCustom(false)
      if (rounded !== value) onSave(rounded)
    }
  }

  const onToggle = () => {
    const next = toggleMaxTurnsNoLimit(value, editingCustom)
    setEditingCustom(next.editingCustom)
    if (next.unset) {
      setDraft('')
      onSave(undefined)
    } else if (next.editingCustom) {
      queueMicrotask(() => inputRef.current?.focus())
    }
  }

  return (
    <div className="insp-field">
      <span>Max turns</span>
      <div className="insp-turns">
        <input
          ref={inputRef}
          type="number"
          step={1}
          min={1}
          aria-label="Max turns"
          disabled={noLimit}
          placeholder={noLimit ? 'No limit' : 'e.g. 10'}
          value={noLimit ? '' : draft}
          onChange={(e) => setDraft(e.target.value)}
          onBlur={commit}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
            if (e.key === 'Escape') { setDraft(str); setEditingCustom(false); e.currentTarget.blur() }
          }}
        />
        <button
          type="button"
          className="btn insp-nolimit"
          aria-pressed={noLimit}
          onClick={onToggle}
        >
          No limit
        </button>
      </div>
    </div>
  )
}

function EditFields({ block, editor, harnesses, note, canRemove = true, onRemoved }: {
  block: Block; editor: Editor; harnesses?: HarnessInfo[]; note?: string; canRemove?: boolean; onRemoved: () => void
}) {
  const set = (path: string, value: unknown) => editor.setField(block.id, path, value)
  const allModels = stepHarnessOptions(undefined, harnesses).models
  const agentRun = block.kind === 'step' && block.run.kind === 'agent' ? block.run : undefined
  const stepOpts = stepHarnessOptions(agentRun?.harness, harnesses)
  const stepEfforts = agentRun?.effort && !stepOpts.efforts.includes(agentRun.effort)
    ? [...stepOpts.efforts, agentRun.effort]
    : stepOpts.efforts
  // The step's harness decides which models and levels exist, so what the new one does not offer goes with the change.
  const changeHarness = async (value: string) => {
    if (!agentRun) return
    const harness = (value || undefined) as Harness | undefined
    const keep = reconcileStep(agentRun, harness, harnesses)
    if (keep.model !== agentRun.model) await set('run.model', keep.model)
    if (keep.effort !== agentRun.effort) await set('run.effort', keep.effort)
    await set('run.harness', harness)
  }
  return (
    <div className="insp-form">
      {note && <p className="insp-note">{note}</p>}
      {allModels.length > 0 && (
        <datalist id="lattice-models">
          {allModels.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
        </datalist>
      )}
      <TextField label="Name" value={block.title ?? ''} onSave={(v) => set('title', v.trim() || undefined)} />

      {agentRun && (
        <>
          <div className="insp-row">
            <label className="insp-field">
              <span>Role</span>
              <select value={agentRun.role} onChange={(e) => set('run.role', e.target.value)}>
                {[...new Set([agentRun.role, ...editor.roles])].map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
            </label>
            <label className="insp-field">
              <span>Reasoning</span>
              <select value={agentRun.effort ?? ''} onChange={(e) => set('run.effort', e.target.value || undefined)}>
                <option value="">Run default</option>
                {stepEfforts.map((level) => <option key={level} value={level}>{EFFORT_LABELS[level]}</option>)}
              </select>
            </label>
          </div>
          <div className="insp-row insp-harness-row">
            <label className="insp-field">
              <span>Harness</span>
              <select value={agentRun.harness ?? ''} onChange={(e) => void changeHarness(e.target.value)}>
                <option value="">Run default</option>
                {HARNESSES.map((id) => <option key={id} value={id}>{HARNESS_LABELS[id]}</option>)}
              </select>
            </label>
            <label className="insp-field">
              <span>Model</span>
              <select value={agentRun.model ?? ''} onChange={(e) => set('run.model', e.target.value || undefined)}>
                <option value="">Run default</option>
                {modelOptions(withModel(stepOpts.models, agentRun.model))}
              </select>
            </label>
          </div>
          <label className="insp-field">
            <span>Session host</span>
            <select value={agentRun.host ?? ''} onChange={e => set('run.host', e.target.value || undefined)}>
              <option value="">Run default</option>
              <option value="headless">Headless</option>
              <option value="herdr">Herdr</option>
            </select>
          </label>
          <NumberField label="Time limit (minutes)" value={agentRun.budget?.minutes} step={1} min={0.01} onSave={(v) => set('run.budget.minutes', v)} />
          {agentRun.harness === 'codex' && <p className="insp-note">Codex runs with full access. Clear any spending or turn caps before starting.</p>}
          {((agentRun.harness !== 'codex' && agentRun.host !== 'herdr') || agentRun.budget?.usd !== undefined) && <NumberField label="Spending cap ($)" value={agentRun.budget?.usd} step={0.05} min={0.01} onSave={(v) => set('run.budget.usd', v)} />}
          {((agentRun.harness !== 'codex' && agentRun.host !== 'herdr') || agentRun.budget?.turns !== undefined) && <MaxTurnsField value={agentRun.budget?.turns} onSave={(v) => set('run.budget.turns', v)} />}
          <TextField label="Instructions" value={agentRun.prompt ?? ''} multi onSave={(v) => set('run.prompt', v)} />
        </>
      )}

      {block.kind === 'step' && block.run.kind === 'command' && (
        <TextField label="Command" value={block.run.command} mono onSave={(v) => set('run.command', v)} />
      )}

      {block.kind === 'step' && block.run.kind === 'human' && (
        <>
          <TextField label="Who" value={block.run.who} onSave={(v) => set('run.who', v)} />
          <TextField label="Question" value={block.run.ask} multi onSave={(v) => set('run.ask', v)} />
        </>
      )}

      {block.kind === 'loop' && (
        <>
          <div className="insp-row">
            <NumberField label="Max rounds" value={block.limits.iterations} step={1} min={1} onSave={(v) => { if (v !== undefined) set('limits.iterations', Math.round(v)) }} />
            <NumberField label="Spending cap ($)" value={block.limits.usd} step={0.1} min={0.05} onSave={(v) => set('limits.usd', v)} />
          </div>
          <ConditionEditor label="Stops when" value={block.until} onChange={(c) => set('until', c)} />
          <TextField
            label="Pinned files (comma-separated)"
            value={(block.pin ?? []).join(', ')}
            mono
            onSave={(v) => {
              const list = v.split(',').map((s) => s.trim()).filter(Boolean)
              set('pin', list.length > 0 ? list : undefined)
            }}
          />
        </>
      )}

      {block.kind === 'gate' && (
        <>
          <ConditionEditor label="Passes when" value={block.pass} onChange={(c) => set('pass', c)} />
          <label className="insp-field">
            <span>On fail</span>
            <select value={typeof block.onFail === 'string' ? block.onFail : 'retry'} onChange={(e) => set('onFail', e.target.value)}>
              <option value="retry">Go round again</option>
              <option value="stop">Stop the run</option>
            </select>
          </label>
        </>
      )}

      {block.kind === 'branch' && (
        <>
          {typeof block.on === 'string'
            ? <TextField label="Route on output" value={block.on} mono onSave={(v) => { if (v.trim()) set('on', v.trim()) }} />
            : <ConditionEditor label="Condition" value={block.on} onChange={(c) => set('on', c)} />}
          <div className="insp-cases">
            <span className="insp-sub">Cases</span>
            {[...Object.entries(block.cases), ...(block.else ? [['else', block.else] as const] : [])].map(([name, list]) => (
              <div key={name} className="insp-case">
                <div className="insp-case-head">
                  <b>{name}</b>
                  <span className="hint">{list.length} block{list.length === 1 ? '' : 's'}</span>
                  <AddCaseBlock disabled={editor.saving} onAdd={(k) => void editor.addBlock(k, { in: block.id, case: name })} />
                </div>
                {list.length > 0 && (
                  <p className="insp-case-list">{list.map((b) => b.title ?? b.id).join(' → ')}</p>
                )}
              </div>
            ))}
          </div>
        </>
      )}

      {editor.error && <p className="insp-issue" data-level="error" role="alert">{editor.error}</p>}

      {canRemove && (
        <div className="insp-actions">
          <button className="btn danger" disabled={editor.saving} onClick={async () => { if (await editor.removeBlock(block.id)) onRemoved() }}>
            Remove block
          </button>
        </div>
      )}
    </div>
  )
}

function AddCaseBlock({ disabled, onAdd }: { disabled?: boolean; onAdd: (k: PaletteKind) => void }) {
  return (
    <select
      className="case-add"
      aria-label="Add block to case"
      disabled={disabled}
      value=""
      onChange={(e) => { if (e.target.value) onAdd(e.target.value as PaletteKind) }}
    >
      <option value="">+ Add block…</option>
      <option value="agent">Agent</option>
      <option value="command">Command</option>
      <option value="human">Person</option>
      <option value="gate">Checkpoint</option>
    </select>
  )
}

function defaultCondition(kind: 'tests' | 'approval' | 'judge' | 'check'): Condition {
  if (kind === 'tests') return { kind: 'tests', command: 'npm test', label: 'tests pass' }
  if (kind === 'approval') return { kind: 'approval', who: 'you' }
  if (kind === 'judge') return { kind: 'judge', criteria: ['Output meets the goal'], inspects: ['files'], threshold: 0.8, role: 'judge', model: 'haiku' }
  return { kind: 'check', ref: 'step.done', op: '==', value: true }
}

function ConditionEditor({ label, value, onChange }: { label: string; value: Condition; onChange: (c: Condition) => void }) {
  const simple = value.kind === 'tests' || value.kind === 'approval' || value.kind === 'judge' || value.kind === 'check'
  return (
    <div className="insp-cond">
      <label className="insp-field">
        <span>{label}</span>
        <select
          value={simple ? value.kind : 'other'}
          onChange={(e) => {
            const k = e.target.value
            if (k === 'tests' || k === 'approval' || k === 'judge' || k === 'check') onChange(defaultCondition(k))
          }}
        >
          <option value="tests">Tests command</option>
          <option value="approval">Human approval</option>
          <option value="judge">AI judge</option>
          <option value="check">Check output</option>
          {!simple && <option value="other">{describe(value)}</option>}
        </select>
      </label>

      {value.kind === 'tests' && (
        <TextField label="Test command" value={value.command} mono onSave={(cmd) => { if (cmd.trim()) onChange({ ...value, command: cmd.trim() }) }} />
      )}

      {value.kind === 'approval' && (
        <TextField label="Approver" value={value.who} onSave={(who) => { if (who.trim()) onChange({ ...value, who: who.trim() }) }} />
      )}

      {value.kind === 'judge' && (
        <>
          <TextField label="Model" value={value.model ?? ''} mono list="lattice-models" onSave={(m) => onChange({ ...value, model: m.trim() || undefined })} />
          <TextField
            label="Criteria (one per line)"
            value={value.criteria.join('\n')}
            multi
            onSave={(text) => {
              const criteria = text.split('\n').map((s) => s.trim()).filter(Boolean)
              if (criteria.length > 0) onChange({ ...value, criteria })
            }}
          />
          <label className="insp-field">
            <span>Judge inspects</span>
            <select
              value={value.inspects.includes('files') && value.inspects.includes('transcript') ? 'both' : value.inspects[0] ?? 'files'}
              onChange={(e) => {
                const v = e.target.value
                const inspects: Evidence[] = v === 'both' ? ['files', 'transcript'] : [v as Evidence]
                onChange({ ...value, inspects })
              }}
            >
              <option value="files">Project files</option>
              <option value="transcript">Agent transcript</option>
              <option value="both">Files &amp; transcript</option>
            </select>
          </label>
        </>
      )}

      {value.kind === 'check' && (
        <div className="insp-row">
          <TextField label="Output ref" value={value.ref} mono onSave={(ref) => { if (ref.trim()) onChange({ ...value, ref: ref.trim() }) }} />
          <label className="insp-field">
            <span>Operator</span>
            <select value={value.op} onChange={(e) => onChange({ ...value, op: e.target.value as Op })}>
              {(['==', '!=', '>', '>=', '<', '<='] as const).map((op) => <option key={op} value={op}>{op}</option>)}
            </select>
          </label>
        </div>
      )}
    </div>
  )
}

function Attempts({ step, attempts, env, ssh, projectPath, project, run }: {
  step: string; attempts: ReturnType<typeof inspect>['engineering']['attempts']; env?: string; ssh?: string; projectPath?: string; project: string; run?: string
}) {
  const [open, setOpen] = useState<string>()
  return (
    <>
      <ul className="attempts">
        {attempts.map((a) => {
          const key = `${a.dir ?? step}/${a.n}`
          return (
          <li key={key}>
            <button className="attempt" aria-expanded={open === key} disabled={!run} onClick={() => setOpen(open === key ? undefined : key)}>
              <span className="mono">{a.dir === 'judges' ? `judge #${a.n}` : `#${a.n}`}</span>
              <span className="grow">{a.ended ?? ''}</span>
              <span className="mono" title={a.usd === undefined ? undefined : `$${a.usd.toFixed(4)}`}>{a.usd === undefined ? '' : money(a.usd)}</span>
            </button>
            {open === key && run && <AttemptView env={env} ssh={ssh} projectPath={projectPath} project={project} run={run} step={a.dir ?? step} n={a.n} session={a.session} />}
          </li>
          )
        })}
      </ul>
    </>
  )
}

function AttemptView({ env, ssh, projectPath, project, run, step, n, session }: {
  env?: string; ssh?: string; projectPath?: string; project: string; run: string; step: string; n: number; session?: string
}) {
  const [got, setGot] = useState<{ detail?: AttemptDetail; error?: string }>()
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    let alive = true
    forEnv(env).attempt(project, run, step, n).then((detail) => alive && setGot({ detail }), (e: Error) => alive && setGot({ error: e.message }))
    return () => { alive = false }
  }, [env, project, run, step, n])
  if (!got) return <p className="empty">Loading…</p>
  if (got.error || !got.detail) return <p className="insp-issue" data-level="error">{got.error}</p>
  const { manifest, result, transcriptPath } = got.detail
  const said = resultWords(result)
  const loaded = manifestView(manifest)
  const baseCommand = resumeCommand(manifest, session)
  const command = baseCommand ? remoteResumeCommand(baseCommand, ssh, projectPath) : undefined
  return (
    <div className="attempt-detail">
      {loaded ? (
        <>
          <dl>
            {loaded.model && <div><dt>Model</dt><dd data-mono>{loaded.model}</dd></div>}
            {loaded.rolePlugin && <div><dt>Role plugin</dt><dd data-mono>{loaded.rolePlugin}</dd></div>}
          </dl>
          <details className="setup">
            <summary>{loaded.heading}</summary>
            <p>{loaded.note}</p>
            <dl>
              <div><dt>Plugins</dt><dd data-mono>{loaded.plugins.join(', ') || 'none'}</dd></div>
              <div><dt>MCP servers</dt><dd data-mono>{loaded.servers.join(', ') || 'none'}</dd></div>
              <div><dt>Tools</dt><dd data-mono data-scroll>{loaded.tools.join(', ') || 'none reported'}</dd></div>
            </dl>
          </details>
        </>
      ) :<p className="empty">No manifest recorded for this attempt.</p>}
      {said && (
        <>
          <h3>Result</h3>
          <dl>
            {said.summary && <div><dd>{said.summary}</dd></div>}
            {said.outputs.map(([k, v]) => <div key={k}><dt>{k}</dt><dd data-mono>{v}</dd></div>)}
          </dl>
        </>
      )}
      <h3>Transcript</h3>
      <p className="path">{transcriptPath}</p>
      {command && (
        <button className="btn" onClick={() => { void navigator.clipboard.writeText(command).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) }) }}>
          {copied ? 'Copied' : 'Copy resume command'}
        </button>
      )}
    </div>
  )
}
