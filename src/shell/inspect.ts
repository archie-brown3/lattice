// What the Node Inspector says about one block, as data, so the three disclosure levels can be tested without rendering.
import type { HarnessInfo, ModelOption } from '../api-types.ts'
import { EFFORTS, type AgentRun, type Block, type Condition, type Effort, type Harness, type RunState, type Verdict } from '../core/model.ts'
import type { Issue } from '../core/validate.ts'
import type { Live } from '../demo.ts'
import { describe } from '../core/conditions.ts'
import { conditionOf, failureReason, inspected, money } from '../graph.ts'

export { money }

export const EFFORT_LABELS: Record<Effort, string> = { off: 'Off', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' }
export const HARNESS_LABELS: Record<Harness, string> = { claude: 'Claude', agy: 'agy', pi: 'pi', codex: 'Codex' }

export type Inspection = {
  summary: { kind: string; title: string; state?: RunState; line?: string; reason?: string }
  details: [label: string, value: string][]
  /** `dir` is the run subfolder an attempt's files are in: the block's id, or 'judges' for a judge session. */
  engineering: { attempts: { n: number; usd?: number; ended?: string; session?: string; dir?: string }[]; issues: Issue[] }
}

/** The issues that mean the routine is not a routine at all, so the canvas must not try to draw it. */
export const shapeErrors = (issues: Issue[]) => issues.filter((i) => i.level === 'error' && i.rule === 'shape')
const who = (to: Record<string, string>) => Object.values(to)[0] ?? ''

/** A verdict in words. Only a deterministic or human pass is "verified"; a model's pass and a count are not, and say so. */
export function verdictLine(v: Verdict, c?: Condition): string {
  const evidence = inspected(v, c)
  const seen = evidence ?? v.detail
  if (!v.pass) return `Failed: ${v.detail}${evidence ? ` · ${evidence}` : ''}`
  switch (v.authority) {
    case 'deterministic': return `Verified by tests · ${seen}`
    case 'human': return `Verified by approval · ${seen}`
    case 'llm': return `Claimed by a model judge, not verified · ${seen}`
    case 'count': return `Counted, not verified · ${seen}`
  }
}

function summaryOf(b: Block, live?: Live): Inspection['summary'] {
  const state = live?.states[b.id]
  const verdict = live?.verdicts[b.id]
  const why = live && failureReason(live, b.id)
  // A gate that stops the run logs the verdict's own detail as its reason, which the line already says.
  const base = { title: b.title ?? b.id, ...(state ? { state } : {}), ...(why && why !== verdict?.detail ? { reason: why } : {}) }
  const withLine = (kind: string, role: string) => {
    const line = state === 'claimed' ? 'Claimed, not verified'
      : state === 'verified' ? 'Verified by a passing check'
      : verdict ? verdictLine(verdict, conditionOf(b))
      : why ? undefined : role
    return { kind, ...base, ...(line ? { line } : {}) }
  }
  if (b.kind === 'step') {
    const r = b.run
    return withLine(r.kind === 'agent' ? 'Agent' : r.kind === 'command' ? 'Command' : 'Person', r.kind === 'agent' ? r.role : r.kind === 'command' ? r.command : r.who)
  }
  if (b.kind === 'gate') return withLine('Gate', describe(b.pass))
  if (b.kind === 'loop') return withLine('Loop', describe(b.until))
  return withLine(b.kind[0]!.toUpperCase() + b.kind.slice(1), '')
}

function detailsOf(b: Block): [string, string][] {
  const rows: [string, string][] = []
  if (b.kind === 'step') {
    const r = b.run
    if (r.kind === 'agent') {
      const budget = [r.budget?.usd !== undefined && money(r.budget.usd), r.budget?.turns !== undefined && `${r.budget.turns} turns`, r.budget?.minutes !== undefined && `${r.budget.minutes} min`].filter(Boolean).join(', ')
      rows.push(['Role', r.role], ['Harness', r.harness ?? 'run default'], ['Session host', r.host ?? 'run default'], ['Model', r.model ?? 'default'], ['Effort', r.effort ?? 'default'], ['Session', r.session ?? 'fresh'], ['Budget', budget || 'none'], ['Prompt', r.prompt ?? ''])
    } else if (r.kind === 'command') rows.push(['Command', r.command])
    else rows.push(['Who', r.who], ['Asks', r.ask])
    rows.push(['Reads', (b.in ?? []).join(', ')], ['Writes', (b.out ?? []).join(', ')])
  } else if (b.kind === 'gate') {
    const f = b.onFail
    rows.push(['Passes when', describe(b.pass)], ['On fail', !f ? 'go round again' : f === 'stop' ? 'stop the run' : f === 'retry' ? 'go round again' : `escalate to ${who(f.to as Record<string, string>)}`])
  } else if (b.kind === 'loop') {
    const l = b.limits
    rows.push(['Until', describe(b.until)], ['Limits', [`${l.iterations} iterations`, l.minutes !== undefined && `${l.minutes} min`, l.usd !== undefined && money(l.usd)].filter(Boolean).join(', ')],
      ['On limit', b.onLimit ?? 'flag'], ['Checked after', b.checkAfter ?? ''], ['Also pins', (b.pin ?? []).join(', ')])
  } else rows.push(['Kind', b.kind])
  return rows.filter(([, v]) => v !== '')
}

export function inspect(block: Block, live?: Live, issues: Issue[] = []): Inspection {
  // The fold keeps each attempt's cost and ending; only the latest keeps its session.
  const last = live?.attempts[block.id]
  const attempts = last
    ? [...Array.from({ length: last.n - 1 }, (_, i) => {
        const t = live.timing[`${block.id}#${i + 1}`]
        return { n: i + 1, ...(t?.usd !== undefined ? { usd: t.usd } : {}), ...(t?.ended ? { ended: t.ended } : {}) }
      }), { n: last.n, usd: last.usd, ended: last.ended, ...(last.session ? { session: last.session } : {}) }]
    : []
  const judged = (live?.judges?.[block.id] ?? []).map((j) => ({ n: j.n, dir: 'judges', usd: j.usd, ...(j.ended ? { ended: j.ended } : {}), ...(j.session ? { session: j.session } : {}) }))
  return { summary: summaryOf(block, live), details: detailsOf(block), engineering: { attempts: [...attempts, ...judged], issues: issues.filter((i) => i.at === block.id) } }
}

/** "<file>: <message>", without naming the file twice when the message already does. */
export const loadFailure = (file: string, message: string) => (message.startsWith(file) ? message : `${file}: ${message}`)

/**
 * The manifest's `loaded` block (what the session really had), read defensively: it is JSON from disk.
 * The role's plugin is the routine's; everything else is the person's own setup, which `settings` says whether it was loaded.
 */
export function manifestView(manifest: unknown) {
  const m = manifest as { harness?: unknown; settings?: unknown; loaded?: { model?: unknown; tools?: unknown; plugins?: unknown; mcp_servers?: unknown } } | null | undefined
  const l = m?.loaded
  if (!l || typeof l !== 'object') return undefined
  const harness = m?.harness === 'pi' ? 'pi' : m?.harness === 'agy' ? 'agy' : 'claude'
  const names = (v: unknown) => (Array.isArray(v) ? v.map((x) => (typeof x === 'string' ? x : (x as { name?: string })?.name ?? '')).filter(Boolean) : [])
  const all = names(l.plugins)
  const safe = m.settings === 'safe' // only judges run in safe mode, which lists installed plugins and loads none
  const plugins = safe ? [] : all.filter((p) => !p.startsWith('lattice-role-'))
  const tools = names(l.tools)
  const count = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
  const heading = safe ? `Judge session setup (${count(tools.length, 'tool')})`
    : harness === 'pi' ? `Your pi setup (${count(tools.length, 'tool')})`
    : harness === 'agy' ? `Your agy setup (${count(tools.length, 'tool')})`
    : `Your Claude Code setup (${count(plugins.length, 'plugin')}, ${count(tools.length, 'tool')})`
  const note = safe ? 'Judges run in safe mode, without your setup.'
    : harness === 'pi' ? m.settings === 'inherit' ? 'This session ran with your own pi setup, context files included.' : "Sessions get the project's CLAUDE.md and AGENTS.md from Lattice, plus the role's skills; your personal context files stay out."
    : harness === 'agy' ? m.settings === 'inherit' ? 'This session ran with your whole setup as is.' : 'Sessions load your own setup, with slash commands off.'
    : m.settings === 'inherit' ? 'This session inherited your whole setup, your personal CLAUDE.md included.'
    : "Sessions load your setup plus the role's skills; your personal CLAUDE.md stays out."
  return {
    ...(typeof l.model === 'string' ? { model: l.model } : {}),
    rolePlugin: all.find((p) => p.startsWith('lattice-role-')),
    plugins, servers: names(l.mcp_servers), tools,
    heading, note,
  }
}

/** How to reattach a person to a finished session, in the words of the harness that ran it. */
export function resumeCommand(manifest: unknown, session?: string): string | undefined {
  const m = manifest as { harness?: unknown; session?: unknown } | null | undefined
  const sid = session ?? (typeof m?.session === 'string' ? m.session : undefined)
  if (!sid) return undefined
  if (m?.harness === 'codex') return /^[a-z0-9-]+$/i.test(sid) ? `codex resume ${sid}` : undefined
  if (m?.harness === 'pi') return `pi --session ${sid}`
  if (m?.harness === 'agy') return `agy --resume ${sid}`
  return `claude --resume ${sid}`
}

/** Model suggestions and reasoning levels for an agent step's chosen harness (or all harnesses when blank / run default). */
export function stepHarnessOptions(harness: Harness | undefined, harnesses?: HarnessInfo[]): {
  models: ModelOption[]
  efforts: readonly Effort[]
} {
  if (harness) {
    const info = harnesses?.find((h) => h.id === harness)
    if (info) return { models: info.models, efforts: info.efforts }
    return { models: [], efforts: EFFORTS }
  }
  const seen = new Map<string, ModelOption>()
  for (const h of harnesses ?? []) for (const m of h.models) if (!seen.has(m.id)) seen.set(m.id, m)
  return { models: [...seen.values()], efforts: EFFORTS }
}

/** A step's model list with its own value kept when the harness no longer lists it, so the file is shown as it is. */
export function withModel(models: ModelOption[], id: string | undefined): ModelOption[] {
  return id && !models.some((m) => m.id === id) ? [...models, { id, label: id }] : models
}

/**
 * A step's own model and reasoning level once its harness changes: a model or level the new harness does not offer is dropped.
 * A step back on the run default keeps both, since every harness is then in play.
 */
export function reconcileStep(run: Pick<AgentRun, 'model' | 'effort'>, harness: Harness | undefined, harnesses?: HarnessInfo[]): Pick<AgentRun, 'model' | 'effort'> {
  const info = harness ? harnesses?.find((h) => h.id === harness) : undefined
  const model = info && run.model && !info.models.some((m) => m.id === run.model) ? undefined : run.model
  const effort = info && run.effort && !info.efforts.includes(run.effort) ? undefined : run.effort
  return { ...(model ? { model } : {}), ...(effort ? { effort } : {}) }
}

/** What a step sets for itself — harness, model and reasoning — as one quiet line. Nothing when all three are run defaults. */
export function stepSettings(run: AgentRun, harnesses?: HarnessInfo[]): string | undefined {
  const model = run.model && (harnesses?.flatMap((h) => h.models).find((m) => m.id === run.model)?.label ?? run.model)
  const parts = [run.harness && HARNESS_LABELS[run.harness], run.host && (run.host === 'herdr' ? 'Herdr' : 'Headless'), model, run.effort && EFFORT_LABELS[run.effort]]
  return parts.filter(Boolean).join(' · ') || undefined
}

/** Whether Max turns currently shows "No limit" as active. */
export const maxTurnsNoLimit = (turns: number | undefined, editingCustom: boolean): boolean =>
  turns === undefined && !editingCustom

/** Next UI state when clicking the Max turns "No limit" toggle: turns off to allow typing, or turns on and unsets budget.turns. */
export function toggleMaxTurnsNoLimit(turns: number | undefined, editingCustom: boolean): { editingCustom: boolean; unset: boolean } {
  if (maxTurnsNoLimit(turns, editingCustom)) return { editingCustom: true, unset: false }
  return { editingCustom: false, unset: turns !== undefined }
}
