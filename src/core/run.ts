import type { Answer, Block, Escalation, Gate, Loop, Parallel, Result, Routine, RunState, Step, Verdict } from './model.ts'
import { describe, evaluate, type Effects, type EvalContext } from './conditions.ts'

/** One try at a step, as the executor reports it: its session, spend and the folder its files are in. */
export type Attempt = { n: number; session?: string; usd: number; dir: string; ended: string; status?: Result['status'] }

/** Everything a run may do to the outside world, injected so the runner stays pure and testable. */
export type Executor = Effects & {
  step: (step: Step, ctx: { iteration: number; outputs: EvalContext['outputs'] }) => Promise<{ output?: Record<string, unknown>; usd?: number; attempt?: Attempt; escalate?: { reason: string; to?: Escalation['to'] } }>
  /** Fingerprints of everything pinned for this loop: path → sha256 ('absent' for a pattern that matches nothing). Called at loop start and before every exit. */
  pin: (l: Loop) => Promise<Record<string, string>>
  /** Asks the target. undefined: no one answered. */
  escalate: (e: { at: string; reason: string; to: Escalation['to'] }) => Promise<Answer | undefined>
  /** Outputs awaiting human review, for backpressure. */
  open?: () => number
  now?: () => number
}

export type RunEvent =
  | { type: 'iteration'; loop: string; n: number }
  | { type: 'step'; id: string; state: RunState }
  | { type: 'attempt'; step: string; attempt: Attempt }
  | { type: 'verdict'; at: string; verdict: Verdict }
  | { type: 'exit'; at: string; state: EndState; reason: string }
  /** What a loop pinned when it started; `missing` are patterns that matched nothing, so a typo doesn't silently pin nothing. */
  | { type: 'pinned'; loop: string; files: string[]; missing: string[] }
  | { type: 'pin-changed'; loop: string; changed: string[] }
  | { type: 'escalation'; at: string; reason: string; to: Escalation['to'] }
  /** null: no one answered. */
  | { type: 'answer'; at: string; answer: Answer | null }
  /** The run log's last line, whatever the outcome. */
  | { type: 'end'; state: EndState; usd?: number } // usd: the run's whole spend, judges included

export type EndState = 'done' | 'limit' | 'failed' | 'waiting' | 'paused'
type Signal = 'ok' | 'retry' | 'exit' | 'limit' | 'failed' | 'waiting' | 'paused'

export type RunResult = { state: EndState; outputs: EvalContext['outputs']; usd: number }

/**
 * Runs a routine. The rules it enforces are the loop's contract:
 * - a loop ends only when its `until` holds, or a limit is hit, which is flagged, never a silent finish;
 * - a failing gate ends the iteration and sends the work round again (the return edge);
 * - an agent's work is "claimed" until a deterministic or human verdict passes, then "verified";
 * - a failing exit's detail is handed to the next iteration as `<loop>.feedback`, so back pressure is something the agent can act on;
 * - what a loop pins is fingerprinted at its start and again before it exits: a change fails the exit and escalates;
 * - an escalation nobody answers pauses the run (or stops it, if the routine says so); it never lets the run carry on.
 */
export async function run(r: Routine, exec: Executor, emit: (e: RunEvent) => void = () => {}): Promise<RunResult> {
  const outputs: EvalContext['outputs'] = {}
  const now = exec.now ?? (() => Date.now())
  let usd = 0
  let iteration = 0
  const claimed = new Set<string>()

  // All spend counts toward a loop's usd limit, so the judge's goes through the same tally as a step's.
  const effects: Effects = { ...exec, judge: async (c, seen) => { const j = await exec.judge(c, seen); usd += j.usd ?? 0; return j } }
  /** Set once an escalation has ended the run, so nothing asks about the same run twice. */
  let ended = false

  const record = (at: string, v: Verdict) => {
    emit({ type: 'verdict', at, verdict: v })
    if (v.pass && (v.authority === 'deterministic' || v.authority === 'human')) {
      for (const id of claimed) emit({ type: 'step', id, state: 'verified' })
      claimed.clear()
    }
    return v
  }
  const verdict = async (at: string, c: Parameters<typeof evaluate>[0]) => record(at, await evaluate(c, { iteration, outputs, effects }))

  /**
   * Hands a decision to a person. An answer of continue returns the answer; anything else ends the run
   * (the exit is emitted here) and returns the state it ended in. No target and no answer both take the fallback.
   */
  async function escalate(at: string, reason: string, to: Escalation['to'] | undefined, fallback?: Escalation['fallback']): Promise<Answer | 'paused' | 'failed'> {
    const target = to ?? r.escalation?.to
    let answer: Answer | undefined
    if (target) {
      emit({ type: 'escalation', at, reason, to: target })
      answer = await exec.escalate({ at, reason, to: target })
      emit({ type: 'answer', at, answer: answer ?? null })
    }
    if (answer?.decision === 'continue') return answer
    ended = true
    const state = answer || (fallback ?? r.escalation?.fallback) === 'stop' ? 'failed' : 'paused'
    emit({ type: 'exit', at, state, reason: answer ? `stopped by ${answer.by}${answer.note ? `: ${answer.note}` : ''} (${reason})` : `escalation unanswered: ${reason}` })
    return state
  }

  async function seq(blocks: Block[], stopAfter?: { id: string; check: () => Promise<Signal | undefined> }): Promise<Signal> {
    for (const b of blocks) {
      const s = await block(b)
      if (s !== 'ok') return s
      if (stopAfter && b.id === stopAfter.id) {
        const c = await stopAfter.check()
        if (c) return c
      }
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
      usd += res.usd ?? 0
      if (res.escalate) {
        // The answer reaches the step's next attempt through its output; there is no extra attempt, so the cost ceiling holds.
        emit({ type: 'step', id: s.id, state: 'waiting' })
        const a = await escalate(s.id, res.escalate.reason, res.escalate.to)
        if (typeof a === 'string') { if (a === 'failed') emit({ type: 'step', id: s.id, state: 'failed' }); return a }
        outputs[s.id] = { answer: a.note, answeredBy: a.by }
      } else outputs[s.id] = res.output ?? {}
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
    if (v.pass) { emit({ type: 'step', id: g.id, state: 'done' }); return 'ok' }
    if (typeof g.onFail === 'object') {
      emit({ type: 'step', id: g.id, state: 'waiting' })
      const a = await escalate(g.id, v.detail, g.onFail.to, g.onFail.fallback)
      if (typeof a === 'string') { if (a === 'failed') emit({ type: 'step', id: g.id, state: 'failed' }); return a }
      // A person let it through: the gate passes, with their authority.
      record(g.id, { pass: true, authority: 'human', detail: `${a.by} let it pass${a.note ? `: ${a.note}` : ''}`, label: v.label })
      emit({ type: 'step', id: g.id, state: 'done' })
      return 'ok'
    }
    emit({ type: 'step', id: g.id, state: 'failed' })
    if (g.onFail === 'stop') { emit({ type: 'exit', at: g.id, state: 'failed', reason: v.detail }); return 'failed' }
    return 'retry'
  }

  async function loop(l: Loop): Promise<Signal> {
    const started = now()
    const usdAtStart = usd
    const outer = iteration
    let result: Signal = 'limit'
    let baseline = await exec.pin(l)
    const present = Object.keys(baseline).filter((k) => baseline[k] !== 'absent')
    emit({ type: 'pinned', loop: l.id, files: present, missing: Object.keys(baseline).filter((k) => baseline[k] === 'absent') })
    /** What moved since the baseline: changed, added or removed keys. */
    const compare = async () => {
      const now = await exec.pin(l)
      const changed = [...new Set([...Object.keys(baseline), ...Object.keys(now)])].filter((k) => baseline[k] !== now[k]).sort()
      if (changed.length) emit({ type: 'pin-changed', loop: l.id, changed })
      return { now, changed }
    }
    /** Escalates a pin change. undefined: the person accepted it, so it becomes the new baseline. */
    const settle = async (p: { now: Record<string, string>; changed: string[] }): Promise<Signal | undefined> => {
      const a = await escalate(l.id, `pinned files changed: ${p.changed.join(', ')}`, r.escalation?.to ?? { person: 'owner' })
      if (typeof a === 'string') return a
      baseline = p.now
    }
    const guardExit = async () => { const p = await compare(); return p.changed.length ? settle(p) : undefined }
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
      /** 'exit' when the exit holds; a signal when an escalation ended the run; undefined when it failed and the loop goes on. */
      const exitHolds = async (): Promise<Signal | undefined> => {
        let v = await evaluate(l.until, { iteration, outputs, effects })
        let moved: Awaited<ReturnType<typeof compare>> | undefined
        if (v.pass) {
          const p = await compare()
          // The bar moved under the loop, so passing it means nothing: the exit fails, deterministically.
          if (p.changed.length) { moved = p; v = { pass: false, authority: 'deterministic', detail: `pinned files changed: ${p.changed.join(', ')}`, label: v.label } }
        }
        record(l.id, v)
        if (v.pass) return 'exit'
        outputs[l.id] = { ...outputs[l.id], feedback: v.detail, iteration: i }
        return moved ? settle(moved) : undefined
      }
      const s = await seq(l.body, l.checkAfter ? { id: l.checkAfter, check: exitHolds } : undefined)
      if (s === 'exit') { result = 'ok'; break }
      if (s === 'paused' || (s === 'failed' && ended)) { iteration = outer; return s }
      if (s === 'retry') continue
      if (s !== 'ok') {
        iteration = outer
        // A failed exit is checked too, so an agent that broke a pinned file on the way out is seen. Not when a person already ended the run.
        return s === 'failed' && !ended ? (await guardExit()) ?? s : s
      }
      if (!l.checkAfter) {
        const x = await exitHolds()
        if (x === 'exit') { result = 'ok'; break }
        if (x) { iteration = outer; return x }
      }
    }
    iteration = outer
    if (result === 'ok') { emit({ type: 'exit', at: l.id, state: 'done', reason: describe(l.until) }); return 'ok' }
    const halted = await guardExit()
    if (halted) return halted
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
  emit({ type: 'end', state, usd })
  return { state, outputs, usd }
}
