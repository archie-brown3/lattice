// Preflight's rules (CONTEXT.md): what each step of a routine will run on, how many rounds it may take,
// and how far a live run has got. Pure; the sheet and the run bar only draw it.
import type { HarnessInfo, ModelOption, StartOptions } from '../api-types.ts'
import { leaves } from '../core/conditions.ts'
import type { AgentRun, Block, Harness, Routine, RunState, Step } from '../core/model.ts'
import { steps, walk } from '../core/walk.ts'
import type { Live } from '../demo.ts'
import { conditionOf } from '../graph.ts'
import { harnessOptions } from './client.ts'
import { EFFORT_LABELS } from './inspect.ts'

/** A step's model select. `value` is the step's own model ('' for none); `label` is what the runner will use. */
export type ModelCell = { kind: 'model'; value: string; label: string; defaultLabel: string; options: ModelOption[]; warning?: string }
export type PreflightRow = {
  id: string
  icon: 'agent' | 'command' | 'person' | 'checkpoint' | 'call'
  title: string
  sub: string
  right: ModelCell | { kind: 'note'; text: string } | { kind: 'judge'; model: string }
}

// The hosts' rule (src/node/host-pi.ts, host-agy.ts), which the app may not import: pi and agy drop these.
const CLAUDE_ALIASES = ['haiku', 'sonnet', 'opus']
const dropsAliases = (h: Harness) => h !== 'claude'

const harnessName = (h: Harness) => harnessOptions().find((o) => o.id === h)?.label ?? h
const titleOf = (b: Block) => b.title ?? b.id

function modelCell(title: string, a: AgentRun, start: StartOptions, harnesses?: HarnessInfo[]): ModelCell {
  const harness = a.harness ?? start.harness
  const models = harnesses?.find((h) => h.id === harness)?.models ?? []
  const labelOf = (id: string) => models.find((m) => m.id === id)?.label ?? id
  const run = start.model && !(dropsAliases(harness) && CLAUDE_ALIASES.includes(start.model)) ? start.model : undefined
  const defaultLabel = `Default · ${run ? labelOf(run) : `${harnessName(harness)} default`}`
  const value = a.model ?? ''
  const options = value && !models.some((m) => m.id === value) ? [...models, { id: value, label: value }] : models
  const unlisted = !value && run && models.length > 0 && !models.some((m) => m.id === run)
  return {
    kind: 'model', value, label: value ? labelOf(value) : defaultLabel, defaultLabel, options,
    ...(unlisted ? { warning: `${title} would get ${run}, which ${harnessName(harness)} does not list.` } : {}),
  }
}

function judgeModel(own: string | undefined, start: StartOptions, harnesses?: HarnessInfo[]): string {
  const id = own ?? (dropsAliases(start.harness) ? start.model : undefined) ?? 'haiku'
  const listed = harnesses?.find((h) => h.id === start.harness)?.models.find((m) => m.id === id)
  return listed?.label ?? (id === 'haiku' ? 'Haiku' : id)
}

function stepRow(s: Step, start: StartOptions, harnesses?: HarnessInfo[]): PreflightRow {
  const head = { id: s.id, title: titleOf(s) }
  const a = s.run
  if (a.kind === 'command') return { ...head, icon: 'command', sub: 'shell', right: { kind: 'note', text: 'no model' } }
  if (a.kind === 'human') return { ...head, icon: 'person', sub: a.who, right: { kind: 'note', text: 'waits for you' } }
  const sub = [a.role, a.effort && EFFORT_LABELS[a.effort], a.harness && `on ${harnessName(a.harness)}`, (a.host ?? start.host) === 'herdr' ? 'Herdr' : a.host && 'Headless'].filter(Boolean).join(' · ')
  return { ...head, icon: 'agent', sub, right: modelCell(head.title, a, start, harnesses) }
}

/** One row per step, call and judge, in walk order. A judge that settles a block's body (a loop's exit, a join) follows that body. */
export function preflightRows(routine: Routine, start: StartOptions, harnesses?: HarnessInfo[]): PreflightRow[] {
  const judges = (b: Block): PreflightRow[] => {
    const c = conditionOf(b)
    const found = c ? leaves(c).flatMap((l) => (l.kind === 'judge' ? [l] : [])) : []
    return found.map((l, i) => ({
      id: `${b.id}:judge${i ? `:${i}` : ''}`, icon: 'checkpoint', title: titleOf(b), sub: 'judge',
      right: { kind: 'judge', model: judgeModel(l.model, start, harnesses) },
    }))
  }
  const rows = (blocks: Block[]): PreflightRow[] => blocks.flatMap((b): PreflightRow[] => {
    switch (b.kind) {
      case 'step': return [stepRow(b, start, harnesses)]
      case 'call': return [{ id: b.id, icon: 'call', title: titleOf(b), sub: 'calls another routine', right: { kind: 'note', text: b.routine } }]
      case 'gate': return judges(b)
      case 'loop': case 'map': return [...rows(b.body), ...judges(b)]
      case 'parallel': return [...rows(b.branches.flat()), ...judges(b)]
      case 'branch': return [...judges(b), ...rows([...Object.values(b.cases).flat(), ...(b.else ?? [])])]
    }
  })
  return rows(routine.blocks)
}

/** "5 rounds", or "5, 3 rounds" for several loops; nothing without a loop. */
export function roundsLine(routine: Routine): string | undefined {
  const caps = [...walk(routine.blocks)].flatMap(({ block }) => (block.kind === 'loop' && block.limits?.iterations ? [block.limits.iterations] : []))
  if (!caps.length) return undefined
  return `${caps.join(', ')} ${caps.length === 1 && caps[0] === 1 ? 'round' : 'rounds'}`
}

const FINISHED: RunState[] = ['done', 'verified', 'claimed']

/** The run bar's segments, one state per step block, and where the run is. */
export function progress(routine: Routine, live: Pick<Live, 'states' | 'iterations'>): { states: RunState[]; done: number; total: number; running?: string } {
  const all = steps(routine)
  const states = all.map((s) => live.states[s.id] ?? 'idle')
  const out = { states, done: states.filter((s) => FINISHED.includes(s)).length, total: all.length }
  const step = all[states.indexOf('running')]
  if (!step) return out
  const loop = [...walk(routine.blocks)].find((w) => w.block === step)?.parents.at(-1)
  const round = loop && live.iterations[loop.id]
  return { ...out, running: round ? `${titleOf(step)} · round ${round} of ${loop.limits.iterations}` : titleOf(step) }
}
