import type { Block, Gate, Loop, Parallel, Result, Routine, RunState, Step, Verdict } from './model.ts'
import { describe, evaluate, type Effects, type EvalContext } from './conditions.ts'

/** One try at a step, as the executor reports it: its session, spend and the folder its files are in. */
export type Attempt = { n: number; session?: string; usd: number; dir: string; ended: string; status?: Result['status'] }

/** Everything a run may do to the outside world, injected so the runner stays pure and testable. */
export type Executor = Effects & {
  step: (step: Step, ctx: { iteration: number; outputs: EvalContext['outputs'] }) => Promise<{ output?: Record<string, unknown>; usd?: number; attempt?: Attempt }>
  /** Outputs awaiting human review, for backpressure. */
  open?: () => number
  now?: () => number
}

export type RunEvent =
  | { type: 'iteration'; loop: string; n: number }
  | { type: 'step'; id: string; state: RunState }
  | { type: 'attempt'; step: string; attempt: Attempt }
  | { type: 'verdict'; at: string; verdict: Verdict }
  | { type: 'exit'; at: string; state: 'done' | 'limit' | 'failed' | 'waiting'; reason: string }
  /** The run log's last line, whatever the outcome. */
  | { type: 'end'; state: 'done' | 'limit' | 'failed' | 'waiting' }

type Signal = 'ok' | 'retry' | 'exit' | 'limit' | 'failed' | 'waiting'

export type RunResult = { state: 'done' | 'limit' | 'failed' | 'waiting'; outputs: EvalContext['outputs']; usd: number }

/**
 * Runs a routine. The rules it enforces are the loop's contract:
 * - a loop ends only when its `until` holds, or a limit is hit, which is flagged, never a silent finish;
 * - a failing gate ends the iteration and sends the work round again (the return edge);
 * - an agent's work is "claimed" until a deterministic or human verdict passes, then "verified";
 * - a failing exit's detail is handed to the next iteration as `<loop>.feedback`, so back pressure is something the agent can act on.
 */
export async function run(r: Routine, exec: Executor, emit: (e: RunEvent) => void = () => {}): Promise<RunResult> {
  const outputs: EvalContext['outputs'] = {}
  const now = exec.now ?? (() => Date.now())
  let usd = 0
  let iteration = 0
  const claimed = new Set<string>()

  // All spend counts toward a loop's usd limit, so the judge's goes through the same tally as a step's.
  const effects: Effects = { ...exec, judge: async (criteria, seen) => { const j = await exec.judge(criteria, seen); usd += j.usd ?? 0; return j } }

  const verdict = async (at: string, c: Parameters<typeof evaluate>[0]) => {
    const v = await evaluate(c, { iteration, outputs, effects })
    emit({ type: 'verdict', at, verdict: v })
    if (v.pass && (v.authority === 'deterministic' || v.authority === 'human')) {
      for (const id of claimed) emit({ type: 'step', id, state: 'verified' })
      claimed.clear()
    }
    return v
  }

  async function seq(blocks: Block[], stopAfter?: { id: string; check: () => Promise<boolean> }): Promise<Signal> {
    for (const b of blocks) {
      const s = await block(b)
      if (s !== 'ok') return s
      if (stopAfter && b.id === stopAfter.id && (await stopAfter.check())) return 'exit'
    }
    return 'ok'
  }

  async function block(b: Block): Promise<Signal> {
    switch (b.kind) {
      case 'step': return step(b)
      case 'gate': return gate(b)
      case 'loop': return loop(b)
      case 'parallel': return parallel(b)
      // Rejected by validate until the runner supports them.
      case 'branch': case 'map': case 'call':
        emit({ type: 'exit', at: b.id, state: 'failed', reason: `a ${b.kind} block cannot run yet` })
        return 'failed'
    }
  }

  async function step(s: Step): Promise<Signal> {
    emit({ type: 'step', id: s.id, state: s.run.kind === 'human' ? 'waiting' : 'running' })
    try {
      const res = await exec.step(s, { iteration, outputs })
      if (res.attempt) emit({ type: 'attempt', step: s.id, attempt: res.attempt })
      outputs[s.id] = res.output ?? {}
      usd += res.usd ?? 0
    } catch (e) {
      // A failed attempt still spent money: the executor's error carries it.
      usd += typeof (e as { usd?: unknown })?.usd === 'number' ? (e as { usd: number }).usd : 0
      emit({ type: 'step', id: s.id, state: 'failed' })
      emit({ type: 'exit', at: s.id, state: 'failed', reason: String(e) })
      return 'failed'
    }
    // Agents only ever claim; something else verifies.
    if (s.run.kind === 'agent' && !s.run.readonly) { claimed.add(s.id); emit({ type: 'step', id: s.id, state: 'claimed' }) }
    else emit({ type: 'step', id: s.id, state: 'done' })
    return 'ok'
  }

  async function gate(g: Gate): Promise<Signal> {
    emit({ type: 'step', id: g.id, state: 'running' })
    const v = await verdict(g.id, g.pass)
    emit({ type: 'step', id: g.id, state: v.pass ? 'done' : 'failed' })
    if (v.pass) return 'ok'
    if (g.onFail && g.onFail !== 'retry') { emit({ type: 'exit', at: g.id, state: 'failed', reason: v.detail }); return 'failed' }
    return 'retry'
  }

  async function loop(l: Loop): Promise<Signal> {
    const started = now()
    const usdAtStart = usd
    const outer = iteration
    let result: Signal = 'limit'
    let reason = `hit its limit of ${l.limits.iterations} iterations without ${describe(l.until)}`
    for (let i = 1; i <= l.limits.iterations; i++) {
      if (l.limits.minutes !== undefined && now() - started >= l.limits.minutes * 60_000) { reason = `hit its ${l.limits.minutes}-minute limit`; break }
      if (l.limits.usd !== undefined && usd - usdAtStart >= l.limits.usd) { reason = `hit its $${l.limits.usd} spending limit`; break }
      if (l.backpressure && (exec.open?.() ?? 0) >= l.backpressure.maxOpen) {
        emit({ type: 'exit', at: l.id, state: 'waiting', reason: `${l.backpressure.maxOpen} output(s) already await review` })
        iteration = outer
        return 'waiting'
      }
      iteration = i
      emit({ type: 'iteration', loop: l.id, n: i })
      const exitHolds = async () => {
        const v = await verdict(l.id, l.until)
        if (!v.pass) outputs[l.id] = { ...outputs[l.id], feedback: v.detail, iteration: i }
        return v.pass
      }
      const s = await seq(l.body, l.checkAfter ? { id: l.checkAfter, check: exitHolds } : undefined)
      if (s === 'exit') { result = 'ok'; break }
      if (s === 'retry') continue
      if (s !== 'ok') { iteration = outer; return s }
      if (!l.checkAfter && (await exitHolds())) { result = 'ok'; break }
    }
    iteration = outer
    if (result === 'ok') { emit({ type: 'exit', at: l.id, state: 'done', reason: describe(l.until) }); return 'ok' }
    emit({ type: 'exit', at: l.id, state: l.onLimit === 'fail' ? 'failed' : 'limit', reason })
    return l.onLimit === 'fail' ? 'failed' : 'limit'
  }

  async function parallel(p: Parallel): Promise<Signal> {
    const results = await Promise.all(p.branches.map((b) => seq(b)))
    const ok = p.join === 'any' ? results.some((s) => s === 'ok') : results.every((s) => s === 'ok')
    return ok ? 'ok' : results.find((s) => s !== 'ok') ?? 'failed'
  }

  const s = await seq(r.blocks)
  const state = s === 'ok' ? 'done' : s === 'retry' ? 'failed' : s === 'exit' ? 'done' : s
  emit({ type: 'end', state })
  return { state, outputs, usd }
}
