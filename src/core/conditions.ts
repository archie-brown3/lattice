import type { Authority, Citation, Condition, Evidence, Op, Verdict } from './model.ts'

// Constructors, so a routine reads like its intent: until: all(tests('pnpm test'), judge([...]))
export const tests = (command: string, label?: string): Condition => ({ kind: 'tests', command, label })
export const check = (ref: string, op: Op, value: number | string | boolean, label?: string): Condition => ({ kind: 'check', ref, op, value, label })
export const judge = (criteria: string[], inspects: Evidence[], sees?: string[], threshold = 0.8, label?: string): Condition => ({ kind: 'judge', criteria, inspects, sees, threshold, label })
export const iterations = (n: number, label?: string): Condition => ({ kind: 'iterations', n, label })
export const approval = (who: string, label?: string): Condition => ({ kind: 'approval', who, label })
export const all = (...of: Condition[]): Condition => ({ kind: 'all', of })
export const any = (...of: Condition[]): Condition => ({ kind: 'any', of })

/** What evaluating a condition may call out to. Injected, so the core never shells out or calls a model itself. */
export type Effects = {
  /** `signal` aborts when the candidate asking was cancelled, so the executor can stop the command. `meta` names the block asking, so its command log can be filed under the step. */
  command: (command: string, signal?: AbortSignal, meta?: { at?: string; label?: string }) => Promise<{ code: number; output: string; logStream?: string }>
  /** Gets the whole condition, so the executor knows what the judge may inspect. `signal` as for `command`. */
  judge: (c: Extract<Condition, { kind: 'judge' }>, seen: Record<string, unknown>, signal?: AbortSignal) => Promise<{ score: number; reason: string; citations: Citation[]; usd?: number; judge?: { n: number; session?: string; ended?: string } }>
  /** `at` is the block asking (its id and title), so a person sees what they are approving. */
  approve: (who: string, at?: { id: string; title?: string }) => Promise<boolean>
}

export type EvalContext = {
  iteration: number
  outputs: Record<string, Record<string, unknown>>
  effects: Effects
}

/** Resolves "step.field" (or "step" for a step's whole output) against outputs so far. */
export function resolve(ref: string, outputs: EvalContext['outputs']): unknown {
  const [step, ...path] = ref.split('.')
  let v: unknown = outputs[step]
  for (const k of path) v = v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined
  return v
}

const compare = (a: unknown, op: Op, b: unknown) => {
  switch (op) {
    case '==': return a === b
    case '!=': return a !== b
    case '<': return (a as number) < (b as number)
    case '<=': return (a as number) <= (b as number)
    case '>': return (a as number) > (b as number)
    case '>=': return (a as number) >= (b as number)
  }
}

export async function evaluate(c: Condition, ctx: EvalContext): Promise<Verdict> {
  return { ...(await decide(c, ctx)), label: describe(c) }
}

async function decide(c: Condition, ctx: EvalContext): Promise<Verdict> {
  switch (c.kind) {
    case 'tests': {
      const label = describe(c)
      const r = await ctx.effects.command(c.command, undefined, { label })
      if (r.code === 0) return { pass: true, authority: 'deterministic', detail: `${label} passed` }
      // The failing tail is the feedback the next iteration acts on, so hand it over in the verdict itself.
      const tail = r.output.trim().split('\n').slice(-12).join('\n').slice(-800)
      const detail = tail ? `${label} failed (exit ${r.code}):\n${tail}` : `${label} failed (exit ${r.code})`
      return { pass: false, authority: 'deterministic', detail }
    }
    case 'check': {
      const v = resolve(c.ref, ctx.outputs)
      if (v === undefined) return { pass: false, authority: 'deterministic', detail: `${c.ref} has no value yet` }
      return { pass: compare(v, c.op, c.value), authority: 'deterministic', ...(typeof v === 'number' ? { score: v } : {}), detail: `${c.ref} is ${JSON.stringify(v)}, needs ${c.op} ${JSON.stringify(c.value)}` }
    }
    case 'judge': {
      const seen = Object.fromEntries((c.sees ?? []).map((r) => [r, resolve(r, ctx.outputs)]))
      // Named outputs that are all missing mean nothing to judge; with none named, the judge inspects its evidence itself.
      if (c.sees?.length && Object.values(seen).every((v) => v === undefined)) {
        return { pass: false, authority: 'llm', detail: 'insufficient evidence: nothing to judge yet' }
      }
      const { score, reason, citations, usd, judge: session } = await ctx.effects.judge(c, seen)
      const t = c.threshold ?? 0.8
      // The judge's own session, so its manifest and cost can be found from the verdict.
      const seenBy = { inspects: c.inspects, citations, score, ...(session ? { judge: { ...session, usd: usd ?? 0 } } : {}) }
      // A verdict nobody can check is not a verdict, whatever the score.
      if (!citations.length) return { pass: false, authority: 'llm', detail: `no citation: judge scored ${score.toFixed(2)} but cited nothing (${reason})`, ...seenBy }
      return { pass: score >= t, authority: 'llm', detail: `judge scored ${score.toFixed(2)} (needs ${t}): ${reason}`, ...seenBy }
    }
    case 'iterations':
      return { pass: ctx.iteration >= c.n, authority: 'count', detail: `iteration ${ctx.iteration} of ${c.n}` }
    case 'approval': {
      const ok = await ctx.effects.approve(c.who)
      return { pass: ok, authority: 'human', detail: ok ? `approved by ${c.who}` : `not approved by ${c.who}` }
    }
    case 'all':
    case 'any': {
      // Cheapest authority first, and stop early: a failing test should not cost a judge call or a human's time.
      const children: Verdict[] = []
      for (const child of [...c.of].sort((a, b) => cost(a) - cost(b))) {
        const v = await evaluate(child, ctx)
        children.push(v)
        if (c.kind === 'all' ? !v.pass : v.pass) break
      }
      const pass = c.kind === 'all' ? children.length === c.of.length && children.every((v) => v.pass) : children.some((v) => v.pass)
      return { pass, authority: strongest(children), detail: `${c.kind === 'all' ? 'all of' : 'any of'} ${c.of.length}`, children }
    }
  }
}

/** Order checks by what they spend: counts and comparisons, then commands, then models, then people. */
function cost(c: Condition): number {
  switch (c.kind) {
    case 'iterations': case 'check': return 0
    case 'tests': return 1
    case 'judge': return 2
    case 'approval': return 3
    case 'all': case 'any': return Math.max(...c.of.map(cost))
  }
}

function strongest(vs: Verdict[]): Authority {
  const rank: Authority[] = ['count', 'llm', 'deterministic', 'human']
  return vs.reduce<Authority>((a, v) => (rank.indexOf(v.authority) > rank.indexOf(a) ? v.authority : a), 'count')
}

/** The steps a condition depends on: what the canvas links a loop's exit to. */
export function refsOf(c: Condition): string[] {
  switch (c.kind) {
    case 'check': return [c.ref.split('.')[0]]
    case 'judge': return (c.sees ?? []).map((r) => r.split('.')[0])
    case 'all': case 'any': return [...new Set(c.of.flatMap(refsOf))]
    default: return []
  }
}

/** One short human sentence per condition, for the canvas and CLI. */
export function describe(c: Condition): string {
  if (c.label) return c.label
  switch (c.kind) {
    case 'tests': return `\`${c.command}\` passes`
    case 'check': return `${c.ref} ${c.op} ${JSON.stringify(c.value)}`
    case 'judge': return `judge: ${c.criteria.join('; ')}`
    case 'iterations': return `${c.n} iteration${c.n === 1 ? '' : 's'}`
    case 'approval': return c.who === 'you' ? 'you approve' : `${c.who} approves`
    case 'all': return c.of.map(describe).join(' and ')
    case 'any': return c.of.map(describe).join(' or ')
  }
}

/** Leaf conditions, flattened, for showing each one as its own chip. */
export function leaves(c: Condition): Condition[] {
  return c.kind === 'all' || c.kind === 'any' ? c.of.flatMap(leaves) : [c]
}
