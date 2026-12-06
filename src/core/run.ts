import type { Answer, Block, Branch, Call, Escalation, Gate, Join, Loop, MapBlock, Parallel, Result, Routine, RunState, Step, Verdict } from './model.ts'
import { describe, evaluate, resolve, type Effects, type EvalContext } from './conditions.ts'

/** One try at a step, as the executor reports it: its session, spend and the folder its files are in. */
export type Attempt = { n: number; session?: string; usd: number; dir: string; ended: string; status?: Result['status'] }

/** Everything a run may do to the outside world, injected so the runner stays pure and testable. */
export type Outputs = EvalContext['outputs']
/** What a join publishes at its block's id. A candidate's result is the output of its last step. */
export type JoinOutput = { results: (Record<string, unknown> | null)[]; ok: number; winner?: number; result?: Record<string, unknown> }
/** What a called routine's child run hands back. */
export type CallOutcome = { run: string; state: RunResult['state']; outputs: Outputs; usd: number }

export type Executor = Effects & {
  /** `key` is '' at the top level, else the map items the step sits in, e.g. 'fan[2]/'. `signal` aborts when a `first` join has its winner. */
  step: (step: Step, ctx: { iteration: number; outputs: Outputs; key?: string; signal?: AbortSignal }) => Promise<{ output?: Record<string, unknown>; usd?: number; attempt?: Attempt; escalate?: { reason: string; to?: Escalation['to'] } }>
  /** Runs another routine as a child run. Absent: a call block fails. `started` reports the child run's id as soon as it exists. */
  call?: (c: Call, ctx: { inputs: Record<string, unknown>; signal?: AbortSignal; started: (run: string) => void }) => Promise<CallOutcome>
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
  | { type: 'step'; id: string; state: RunState; item?: string }
  | { type: 'attempt'; step: string; attempt: Attempt; item?: string }
  | { type: 'verdict'; at: string; verdict: Verdict; item?: string }
  | { type: 'exit'; at: string; state: EndState; reason: string; item?: string }
  /** Which case a branch took: its key, 'else', or null when none matched. */
  | { type: 'route'; at: string; case: string | null; value?: string; item?: string }
  | { type: 'item'; map: string; index: number; of: number }
  | { type: 'join'; at: string; join: 'all' | 'any' | 'first' | 'best'; ok: number; of: number; winner?: number; item?: string }
  | { type: 'call'; at: string; run: string; item?: string }
  /** What a loop pinned when it started; `missing` are patterns that matched nothing, so a typo doesn't silently pin nothing. */
  | { type: 'pinned'; loop: string; files: string[]; missing: string[] }
  | { type: 'pin-changed'; loop: string; changed: string[] }
  | { type: 'escalation'; at: string; reason: string; to: Escalation['to'] }
  /** null: no one answered. */
  | { type: 'answer'; at: string; answer: Answer | null }
  /** The run log's last line, whatever the outcome. */
  | { type: 'end'; state: EndState; usd?: number } // usd: the run's whole spend, judges included

export type EndState = 'done' | 'limit' | 'failed' | 'waiting' | 'paused'
type Signal = 'ok' | 'retry' | 'exit' | 'limit' | 'failed' | 'waiting' | 'paused' | 'cancelled'
/** Where a block runs: what it can read, which map item it is in, and what stops it. Map items each get their own. */
type Scope = { outputs: Outputs; iteration: number; key: string; claimed: Set<string>; signal?: AbortSignal }

export type RunResult = { state: EndState; outputs: Outputs; usd: number }

/**
 * Runs a routine. The rules it enforces are the loop's contract:
 * - a loop ends only when its `until` holds, or a limit is hit, which is flagged, never a silent finish;
 * - a failing gate ends the iteration and sends the work round again (the return edge);
 * - an agent's work is "claimed" until a deterministic or human verdict passes, then "verified";
 * - a failing exit's detail is handed to the next iteration as `<loop>.feedback`, so back pressure is something the agent can act on;
 * - what a loop pins is fingerprinted at its start and again before it exits: a change fails the exit and escalates;
 * - an escalation nobody answers pauses the run (or stops it, if the routine says so); it never lets the run carry on.
 */
export async function run(r: Routine, exec: Executor, emit: (e: RunEvent) => void = () => {}, opts: { inputs?: Record<string, unknown>; signal?: AbortSignal } = {}): Promise<RunResult> {
  const now = exec.now ?? (() => Date.now())
  // ponytail: a loop's usd limit counts all spend in the run, so concurrent items can trip it early; per-scope tallies if that bites.
  let usd = 0

  // All spend counts toward a loop's usd limit, so the judge's goes through the same tally as a step's.
  const effects: Effects = { ...exec, judge: async (c, seen) => { const j = await exec.judge(c, seen); usd += j.usd ?? 0; return j } }
  /** Set once an escalation has ended the run, so nothing asks about the same run twice. */
  let ended = false

  /** Emits an event, tagged with the map item it happened in. */
  const out = (sc: Scope, e: RunEvent) => emit(sc.key && ITEMED.has(e.type) ? { ...e, item: sc.key } as RunEvent : e)

  const record = (sc: Scope, at: string, v: Verdict) => {
    out(sc, { type: 'verdict', at, verdict: v })
    if (v.pass && (v.authority === 'deterministic' || v.authority === 'human')) {
      for (const id of sc.claimed) out(sc, { type: 'step', id, state: 'verified' })
      sc.claimed.clear()
    }
    return v
  }
  const verdict = async (at: string, c: Parameters<typeof evaluate>[0], sc: Scope) => record(sc, at, await evaluate(c, { iteration: sc.iteration, outputs: sc.outputs, effects }))

  /**
   * Hands a decision to a person. An answer of continue returns the answer; anything else ends the run
   * (the exit is emitted here) and returns the state it ended in. No target and no answer both take the fallback.
   */
  async function escalate(sc: Scope, at: string, reason: string, to: Escalation['to'] | undefined, fallback?: Escalation['fallback']): Promise<Answer | 'paused' | 'failed'> {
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
    out(sc, { type: 'exit', at, state, reason: answer ? `stopped by ${answer.by}${answer.note ? `: ${answer.note}` : ''} (${reason})` : `escalation unanswered: ${reason}` })
    return state
  }

  async function seq(blocks: Block[], sc: Scope, stopAfter?: { id: string; check: () => Promise<Signal | undefined> }): Promise<Signal> {
    for (const b of blocks) {
      if (sc.signal?.aborted) return 'cancelled'
      const s = await block(b, sc)
      if (s !== 'ok') return s
      if (stopAfter && b.id === stopAfter.id) {
        const c = await stopAfter.check()
        if (c) return c
      }
    }
    return 'ok'
  }

  async function block(b: Block, sc: Scope): Promise<Signal> {
    switch (b.kind) {
      case 'step': return step(b, sc)
      case 'gate': return gate(b, sc)
      case 'loop': return loop(b, sc)
      case 'parallel': return container(b.id, sc, () => parallel(b, sc))
      case 'branch': return container(b.id, sc, () => branch(b, sc))
      case 'map': return container(b.id, sc, () => map(b, sc))
      case 'call': return container(b.id, sc, () => call(b, sc))
    }
  }

  /** A block made of other blocks shows running while it works and the state of its outcome after. A retry is the enclosing loop going round again, so it shows nothing. */
  async function container(id: string, sc: Scope, work: () => Promise<Signal>): Promise<Signal> {
    out(sc, { type: 'step', id, state: 'running' })
    const s = await work()
    const state: Partial<Record<Signal, RunState>> = { ok: 'done', limit: 'limit', waiting: 'waiting', paused: 'paused', failed: 'failed', cancelled: 'cancelled' }
    if (state[s]) out(sc, { type: 'step', id, state: state[s] })
    return s
  }

  async function step(s: Step, sc: Scope): Promise<Signal> {
    out(sc, { type: 'step', id: s.id, state: s.run.kind === 'human' ? 'waiting' : 'running' })
    try {
      const res = await exec.step(s, { iteration: sc.iteration, outputs: sc.outputs, key: sc.key, signal: sc.signal })
      if (res.attempt) out(sc, { type: 'attempt', step: s.id, attempt: res.attempt })
      usd += res.usd ?? 0
      // A step that comes back after its candidate was cancelled does not count, whatever it returned.
      if (sc.signal?.aborted) { out(sc, { type: 'step', id: s.id, state: 'cancelled' }); return 'cancelled' }
      if (res.escalate) {
        // The answer reaches the step's next attempt through its output; there is no extra attempt, so the cost ceiling holds.
        out(sc, { type: 'step', id: s.id, state: 'waiting' })
        const a = await escalate(sc, s.id, res.escalate.reason, res.escalate.to)
        if (typeof a === 'string') { if (a === 'failed') out(sc, { type: 'step', id: s.id, state: 'failed' }); return a }
        sc.outputs[s.id] = { answer: a.note, answeredBy: a.by }
      } else sc.outputs[s.id] = res.output ?? {}
    } catch (e) {
      // A failed attempt still spent money: the executor's error carries it.
      usd += typeof (e as { usd?: unknown })?.usd === 'number' ? (e as { usd: number }).usd : 0
      if (sc.signal?.aborted) { out(sc, { type: 'step', id: s.id, state: 'cancelled' }); return 'cancelled' }
      out(sc, { type: 'step', id: s.id, state: 'failed' })
      out(sc, { type: 'exit', at: s.id, state: 'failed', reason: String(e) })
      return 'failed'
    }
    // Agents only ever claim; something else verifies.
    if (s.run.kind === 'agent' && !s.run.readonly) { sc.claimed.add(s.id); out(sc, { type: 'step', id: s.id, state: 'claimed' }) }
    else out(sc, { type: 'step', id: s.id, state: 'done' })
    return 'ok'
  }

  async function gate(g: Gate, sc: Scope): Promise<Signal> {
    out(sc, { type: 'step', id: g.id, state: 'running' })
    const v = await verdict(g.id, g.pass, sc)
    if (v.pass) { out(sc, { type: 'step', id: g.id, state: 'done' }); return 'ok' }
    if (typeof g.onFail === 'object') {
      out(sc, { type: 'step', id: g.id, state: 'waiting' })
      const a = await escalate(sc, g.id, v.detail, g.onFail.to, g.onFail.fallback)
      if (typeof a === 'string') { if (a === 'failed') out(sc, { type: 'step', id: g.id, state: 'failed' }); return a }
      // A person let it through: the gate passes, with their authority.
      record(sc, g.id, { pass: true, authority: 'human', detail: `${a.by} let it pass${a.note ? `: ${a.note}` : ''}`, label: v.label })
      out(sc, { type: 'step', id: g.id, state: 'done' })
      return 'ok'
    }
    out(sc, { type: 'step', id: g.id, state: 'failed' })
    if (g.onFail === 'stop') { out(sc, { type: 'exit', at: g.id, state: 'failed', reason: v.detail }); return 'failed' }
    return 'retry'
  }

  async function loop(l: Loop, sc: Scope): Promise<Signal> {
    const started = now()
    const usdAtStart = usd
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
      const a = await escalate(sc, l.id, `pinned files changed: ${p.changed.join(', ')}`, r.escalation?.to ?? { person: 'owner' })
      if (typeof a === 'string') return a
      baseline = p.now
    }
    const guardExit = async () => { const p = await compare(); return p.changed.length ? settle(p) : undefined }
    let reason = `hit its limit of ${l.limits.iterations} iterations without ${describe(l.until)}`
    for (let i = 1; i <= l.limits.iterations; i++) {
      if (l.limits.minutes !== undefined && now() - started >= l.limits.minutes * 60_000) { reason = `hit its ${l.limits.minutes}-minute limit`; break }
      if (l.limits.usd !== undefined && usd - usdAtStart >= l.limits.usd) { reason = `hit its $${l.limits.usd} spending limit`; break }
      if (l.backpressure && (exec.open?.() ?? 0) >= l.backpressure.maxOpen) {
        out(sc, { type: 'exit', at: l.id, state: 'waiting', reason: `${l.backpressure.maxOpen} output(s) already await review` })
        return 'waiting'
      }
      // The body shares this scope's outputs and claims; only the iteration is its own.
      const inner: Scope = { ...sc, iteration: i }
      emit({ type: 'iteration', loop: l.id, n: i })
      /** 'exit' when the exit holds; a signal when an escalation ended the run; undefined when it failed and the loop goes on. */
      const exitHolds = async (): Promise<Signal | undefined> => {
        let v = await evaluate(l.until, { iteration: i, outputs: sc.outputs, effects })
        let moved: Awaited<ReturnType<typeof compare>> | undefined
        if (v.pass) {
          const p = await compare()
          // The bar moved under the loop, so passing it means nothing: the exit fails, deterministically.
          if (p.changed.length) { moved = p; v = { pass: false, authority: 'deterministic', detail: `pinned files changed: ${p.changed.join(', ')}`, label: v.label } }
        }
        record(inner, l.id, v)
        if (v.pass) return 'exit'
        sc.outputs[l.id] = { ...sc.outputs[l.id], feedback: v.detail, iteration: i }
        return moved ? settle(moved) : undefined
      }
      const s = await seq(l.body, inner, l.checkAfter ? { id: l.checkAfter, check: exitHolds } : undefined)
      if (s === 'exit') { result = 'ok'; break }
      if (s === 'paused' || s === 'cancelled' || (s === 'failed' && ended)) return s
      if (s === 'retry') continue
      if (s !== 'ok') {
        // A failed exit is checked too, so an agent that broke a pinned file on the way out is seen. Not when a person already ended the run.
        return s === 'failed' && !ended ? (await guardExit()) ?? s : s
      }
      if (!l.checkAfter) {
        const x = await exitHolds()
        if (x === 'exit') { result = 'ok'; break }
        if (x) return x
      }
    }
    if (result === 'ok') { out(sc, { type: 'exit', at: l.id, state: 'done', reason: describe(l.until) }); return 'ok' }
    const halted = await guardExit()
    if (halted) return halted
    out(sc, { type: 'exit', at: l.id, state: l.onLimit === 'fail' ? 'failed' : 'limit', reason })
    return l.onLimit === 'fail' ? 'failed' : 'limit'
  }

  async function branch(b: Branch, sc: Scope): Promise<Signal> {
    const value = typeof b.on === 'string' ? resolve(b.on, sc.outputs) : undefined
    const key = typeof b.on === 'string' ? (value === undefined ? undefined : String(value)) : (await verdict(b.id, b.on, sc)).pass ? 'pass' : 'fail'
    const matched = key !== undefined && Object.hasOwn(b.cases, key)
    const blocks = matched ? b.cases[key] : b.else
    out(sc, { type: 'route', at: b.id, case: matched ? key : blocks ? 'else' : null, value: key })
    if (blocks) return seq(blocks, sc)
    // A value no case lists is a mistake worth stopping for; a missing pass or fail case is the if-then idiom.
    if (typeof b.on !== 'string') return 'ok'
    out(sc, { type: 'exit', at: b.id, state: 'failed', reason: `no case for ${JSON.stringify(value)} at ${b.on}, and no else` })
    return 'failed'
  }

  /** Runs n candidates, `concurrency` at a time. Under `first`, the winner aborts the rest; candidates that never started read as cancelled. */
  async function settle(n: number, concurrency: number, rule: Join, runOne: (i: number, signal: AbortSignal) => Promise<Signal>, parent?: AbortSignal) {
    const ctrl = new AbortController()
    const signal = parent ? AbortSignal.any([parent, ctrl.signal]) : ctrl.signal
    const results: Signal[] = Array(n).fill('cancelled')
    let next = 0
    let winner: number | undefined
    const worker = async () => {
      while (next < n && !signal.aborted) {
        const i = next++
        results[i] = await runOne(i, signal)
        if (rule === 'first' && results[i] === 'ok' && winner === undefined) { winner = i; ctrl.abort() }
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, n) }, worker))
    return { results, winner }
  }

  /** Decides a join from its candidates' signals and what each produced (null when it did not end ok). */
  async function join(at: string, sc: Scope, rule: Join, signals: Signal[], produced: (Record<string, unknown> | null)[], winner?: number): Promise<Signal> {
    const named = typeof rule === 'string' ? rule : 'best'
    const ok = signals.flatMap((s, i) => (s === 'ok' ? [i] : []))
    const firstBad = signals.find((s) => s !== 'ok') ?? 'failed'
    let sig: Signal
    let reason: string | undefined
    // Whoever needs a person stops the join, whatever the rule.
    const needsPerson = signals.find((s) => s === 'waiting' || s === 'paused')
    if (needsPerson) sig = needsPerson
    else if (rule === 'all') sig = ok.length === signals.length ? 'ok' : firstBad
    else if (rule === 'any') sig = ok.length ? 'ok' : firstBad
    else if (rule === 'first') sig = winner !== undefined ? 'ok' : firstBad
    else {
      let top: { i: number; score: number } | undefined
      for (const i of ok) {
        const v = await verdict(at, rule.best, { ...sc, outputs: { ...sc.outputs, candidate: produced[i] ?? {} } })
        const score = v.score ?? 0
        if (v.pass && (!top || score > top.score)) top = { i, score }
      }
      winner = top?.i
      sig = top ? 'ok' : ok.length || signals.some((s) => s === 'failed' || s === 'limit') ? 'failed' : firstBad
      if (!top) reason = `no candidate passed ${describe(rule.best)}`
    }
    // 'cancelled' leaves a join only when the whole run was cancelled from outside.
    if (sig === 'cancelled' && !sc.signal?.aborted) sig = 'failed'
    const result: JoinOutput = { results: produced, ok: ok.length, ...(winner !== undefined ? { winner, result: produced[winner] ?? undefined } : {}) }
    sc.outputs[at] = result
    out(sc, { type: 'join', at, join: named, ok: ok.length, of: signals.length, ...(winner !== undefined ? { winner } : {}) })
    if (reason) out(sc, { type: 'exit', at, state: 'failed', reason })
    return sig
  }

  async function parallel(p: Parallel, sc: Scope): Promise<Signal> {
    const rule = p.join ?? 'all'
    // Branches share the scope's outputs: ids in fixed branches are unique.
    const { results, winner } = await settle(p.branches.length, p.branches.length, rule, (i, signal) => seq(p.branches[i], { ...sc, signal }), sc.signal)
    const produced = p.branches.map((br, i) => (results[i] === 'ok' ? sc.outputs[br.at(-1)?.id ?? ''] ?? null : null))
    return join(p.id, sc, rule, results, produced, winner)
  }

  async function map(m: MapBlock, sc: Scope): Promise<Signal> {
    const list = resolve(m.over, sc.outputs)
    if (!Array.isArray(list)) {
      out(sc, { type: 'exit', at: m.id, state: 'failed', reason: `${m.over} is not a list (got ${list === null ? 'null' : typeof list})` })
      return 'failed'
    }
    if (list.length > m.max) {
      out(sc, { type: 'exit', at: m.id, state: 'limit', reason: `${m.over} has ${list.length} items, over its max of ${m.max}` })
      return 'limit'
    }
    const rule = m.join ?? 'all'
    const items: Scope[] = []
    const { results, winner } = await settle(list.length, m.concurrency ?? 1, rule, (i, signal) => {
      const item: Scope = { outputs: { ...sc.outputs, [m.as]: list[i] as Outputs[string] }, iteration: sc.iteration, key: `${sc.key}${m.id}[${i}]/`, claimed: new Set(), signal }
      items[i] = item
      emit({ type: 'item', map: m.id, index: i, of: list.length })
      return seq(m.body, item)
    }, sc.signal)
    const produced = list.map((_, i) => (results[i] === 'ok' ? items[i].outputs[m.body.at(-1)?.id ?? ''] ?? null : null))
    return join(m.id, sc, rule, results, produced, winner)
  }

  async function call(c: Call, sc: Scope): Promise<Signal> {
    if (!exec.call) {
      out(sc, { type: 'exit', at: c.id, state: 'failed', reason: 'this executor cannot run a call' })
      return 'failed'
    }
    const inputs = Object.fromEntries(Object.entries(c.with ?? {}).map(([k, ref]) => [k, resolve(ref, sc.outputs)]))
    try {
      const res = await exec.call(c, { inputs, signal: sc.signal, started: (run) => out(sc, { type: 'call', at: c.id, run }) })
      usd += res.usd
      if (sc.signal?.aborted) return 'cancelled'
      sc.outputs[c.id] = res.outputs
      if (res.state === 'done') return 'ok'
      out(sc, { type: 'exit', at: c.id, state: res.state, reason: `called run ${res.run} ended ${res.state}` })
      return res.state
    } catch (e) {
      usd += typeof (e as { usd?: unknown })?.usd === 'number' ? (e as { usd: number }).usd : 0
      if (sc.signal?.aborted) return 'cancelled'
      out(sc, { type: 'exit', at: c.id, state: 'failed', reason: String(e) })
      return 'failed'
    }
  }

  const top: Scope = { outputs: { ...opts.inputs } as Outputs, iteration: 0, key: '', claimed: new Set(), signal: opts.signal }
  const s = await seq(r.blocks, top)
  const state: EndState = s === 'ok' || s === 'exit' ? 'done' : s === 'retry' || s === 'cancelled' ? 'failed' : s
  emit({ type: 'end', state, usd })
  return { state, outputs: top.outputs, usd }
}

/** The events that say which map item they happened in. */
const ITEMED = new Set<RunEvent['type']>(['step', 'attempt', 'verdict', 'exit', 'route', 'join', 'call'])
