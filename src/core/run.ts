import type { Answer, Block, Branch, Call, Escalation, Gate, Join, Loop, MapBlock, Parallel, Result, Routine, RunState, Step, Verdict } from './model.ts'
import { describe, evaluate, resolve, type Effects, type EvalContext } from './conditions.ts'
import type { FailureCode, FailureInfo, SystemLevel } from './failures.ts'

/** One try at a step, as the executor reports it: its session, spend, the folder its files are in and, when it failed, why. */
export type Attempt = { n: number; session?: string; usd: number; dir: string; ended: string; status?: Result['status']; error?: string; failure?: FailureInfo; stderrPath?: string }

/** Everything a run may do to the outside world, injected so the runner stays pure and testable. */
export type Outputs = EvalContext['outputs']
/** What a join publishes at its block's id. A candidate's result is the output of its last step. */
export type JoinOutput = { results: (Record<string, unknown> | null)[]; ok: number; winner?: number; result?: Record<string, unknown> }
/** What a called routine's child run hands back. */
export type CallOutcome = { run: string; state: RunResult['state']; outputs: Outputs; usd: number }

export type Executor = Omit<Effects, 'command'> & {
  /** `meta` names the gate or loop asking and carries the run's emit hook, so a command can file its own events and log. */
  command: (c: string, signal?: AbortSignal, meta?: { at?: string; label?: string; emit?: (e: RunEvent) => void }) => Promise<{ code: number; output: string; logStream?: string }>
  /** `key` is '' at the top level, else the map items the step sits in, e.g. 'fan[2]/'. `signal` aborts when a `first` join has its winner. A long step reports its own progress through `emit`. */
  step: (step: Step, ctx: { iteration: number; outputs: Outputs; key?: string; signal?: AbortSignal; emit?: (e: RunEvent) => void }) => Promise<{ output?: Record<string, unknown>; usd?: number; attempt?: Attempt; escalate?: { reason: string; to?: Escalation['to'] } }>
  /** Runs another routine as a child run. Absent: a call block fails. `started` reports the child run's id as soon as it exists. */
  call?: (c: Call, ctx: { inputs: Record<string, unknown>; signal?: AbortSignal; started: (run: string) => void }) => Promise<CallOutcome>
  /** Fingerprints of everything pinned for this loop: path → sha256 ('absent' for a pattern that matches nothing). Called at loop start and before every exit. */
  pin: (l: Loop) => Promise<Record<string, string>>
  /** Asks the target. `key` is the map item asking (absent at the top level). undefined: no one answered. */
  escalate: (e: { at: string; key?: string; reason: string; to: Escalation['to'] }) => Promise<Answer | undefined>
  /** Outputs awaiting human review, for backpressure. */
  open?: () => number
  now?: () => number
}

export type RunEvent =
  /** First line of a run's log. `dry`: an agent binary was swapped for another, so the run must not count in a block's history. */
  | { type: 'start'; dry: boolean }
  | { type: 'iteration'; loop: string; n: number; item?: string }
  | { type: 'step'; id: string; state: RunState; item?: string }
  /** Emitted before a step's attempt starts, so a live view can follow its folder while it works. */
  | { type: 'attempt-start'; step: string; n: number; dir: string; harness?: string; host?: 'herdr' | 'headless'; model?: string; item?: string }
  | { type: 'attempt'; step: string; attempt: Attempt; item?: string }
  /** A plain-language message for the run's log: what the outer harness did or noticed. */
  | { type: 'system'; level: SystemLevel; message: string; code?: FailureCode; detail?: string; at?: string; item?: string }
  /** The command a check or command step ran, and where its output was written. */
  | { type: 'command-log'; id: string; label: string; stream: string; exitCode?: number; item?: string }
  | { type: 'verdict'; at: string; verdict: Verdict; item?: string }
  | { type: 'exit'; at: string; state: EndState; reason: string; failure?: FailureInfo; item?: string }
  /** Which case a branch took: its key, 'else', or null when none matched. */
  | { type: 'route'; at: string; case: string | null; value?: string; item?: string }
  | { type: 'item'; map: string; index: number; of: number; item?: string }
  | { type: 'join'; at: string; join: 'all' | 'any' | 'first' | 'best'; ok: number; of: number; winner?: number; item?: string }
  | { type: 'call'; at: string; run: string; item?: string }
  /** What a loop pinned when it started; `missing` are patterns that matched nothing, so a typo doesn't silently pin nothing. */
  | { type: 'pinned'; loop: string; files: string[]; missing: string[]; item?: string }
  | { type: 'pin-changed'; loop: string; changed: string[]; item?: string }
  | { type: 'escalation'; at: string; reason: string; to: Escalation['to']; item?: string }
  /** null: no one answered. */
  | { type: 'answer'; at: string; answer: Answer | null; item?: string }
  /** The run log's last line, whatever the outcome. */
  | { type: 'end'; state: EndState; usd?: number } // usd: the run's whole spend, judges included

export type EndState = 'done' | 'limit' | 'failed' | 'waiting' | 'paused'
type Signal = 'ok' | 'retry' | 'exit' | 'limit' | 'failed' | 'waiting' | 'paused' | 'cancelled'
/** Spend of one scope and everything under it; `up` is the enclosing scope's, so a loop's usd limit counts only its own. */
type Tally = { n: number; up?: Tally }
/** Work an agent claimed and nothing has verified yet, by key + id, with the map item it ran in. */
type Claims = Map<string, { id: string; key: string }>
/**
 * Where a block runs: what it can read, which map item it is in, what stops it and what it spent.
 * Map items and parallel branches each get their own claims and tally. `why.retry` is the last gate that asked for a retry, for a candidate to report when nothing loops it.
 */
type Scope = { outputs: Outputs; iteration: number; key: string; claimed: Claims; tally: Tally; why: { retry?: { at: string; detail: string } }; signal?: AbortSignal }
const spend = (sc: Scope, n: number) => { for (let t: Tally | undefined = sc.tally; t; t = t.up) t.n += n }
const usdOf = (e: unknown) => (typeof (e as { usd?: unknown })?.usd === 'number' ? (e as { usd: number }).usd : 0)
/** What a thrown step failure carried, when the executor attached it. */
const failureOf = (e: unknown): FailureInfo | undefined => (e as { failure?: FailureInfo })?.failure
const attemptOf = (e: unknown): Attempt | undefined => (e as { attempt?: Attempt })?.attempt
/** How a container block shows once its work ends. A retry is the enclosing loop going round again, so it shows nothing. */
const AFTER: Partial<Record<Signal, RunState>> = { ok: 'done', limit: 'limit', waiting: 'waiting', paused: 'paused', failed: 'failed', cancelled: 'cancelled' }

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
  /** What a scope's conditions may call: its signal reaches the executor, and the judge's spend, thrown or not, goes in its tally. */
  const effectsFor = (sc: Scope, at?: { id: string; title?: string }): Effects => ({
    ...exec,
    approve: (who) => exec.approve(who, at),
    command: (c, _signal, meta) => exec.command(c, sc.signal, { ...meta, ...(at ? { at: at.id } : {}), ...(at?.title ? { label: at.title } : {}), emit: (e) => out(sc, e) }),
    judge: async (c, seen) => {
      try { const j = await exec.judge(c, seen, sc.signal); spend(sc, j.usd ?? 0); return j } catch (e) { spend(sc, usdOf(e)); throw e }
    },
  })
  /** Set once an escalation has ended the run, so nothing asks about the same run twice. */
  // ponytail: run-wide, so one candidate's unanswered escalation does not stop a sibling asking too; abort siblings when a candidate ends the run (Task F).
  let ended = false

  /** Emits an event, tagged with the map item it happened in. */
  const out = (sc: Scope, e: RunEvent) => emit(sc.key && ITEMED.has(e.type) ? { ...e, item: sc.key } as RunEvent : e)

  const record = (sc: Scope, at: string, v: Verdict) => {
    out(sc, { type: 'verdict', at, verdict: v })
    if (v.pass && (v.authority === 'deterministic' || v.authority === 'human')) {
      for (const c of sc.claimed.values()) emit({ type: 'step', id: c.id, state: 'verified', ...(c.key ? { item: c.key } : {}) })
      sc.claimed.clear()
    }
    return v
  }
  /** undefined: the scope was cancelled while the condition ran, so nothing is recorded. */
  const verdict = async (at: string, c: Parameters<typeof evaluate>[0], sc: Scope, title?: string) => {
    const v = await evaluate(c, { iteration: sc.iteration, outputs: sc.outputs, effects: effectsFor(sc, { id: at, ...(title ? { title } : {}) }) })
    return sc.signal?.aborted ? undefined : record(sc, at, v)
  }

  /**
   * Hands a decision to a person. An answer of continue returns the answer; anything else ends the run
   * (the exit is emitted here) and returns the state it ended in. No target and no answer both take the fallback.
   */
  async function escalate(sc: Scope, at: string, reason: string, to: Escalation['to'] | undefined, fallback?: Escalation['fallback']): Promise<Answer | 'paused' | 'failed' | 'cancelled'> {
    if (sc.signal?.aborted) return 'cancelled'
    const target = to ?? r.escalation?.to
    let answer: Answer | undefined
    if (target) {
      out(sc, { type: 'escalation', at, reason, to: target })
      answer = await exec.escalate({ at, ...(sc.key ? { key: sc.key } : {}), reason, to: target })
      out(sc, { type: 'answer', at, answer: answer ?? null })
    }
    if (sc.signal?.aborted) return 'cancelled'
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

  /** A block made of other blocks shows running while it works and the state of its outcome after. */
  async function container(id: string, sc: Scope, work: () => Promise<Signal>): Promise<Signal> {
    out(sc, { type: 'step', id, state: 'running' })
    const s = await work()
    if (AFTER[s]) out(sc, { type: 'step', id, state: AFTER[s] })
    return s
  }

  async function step(s: Step, sc: Scope): Promise<Signal> {
    out(sc, { type: 'step', id: s.id, state: s.run.kind === 'human' ? 'waiting' : 'running' })
    try {
      const res = await exec.step(s, { iteration: sc.iteration, outputs: sc.outputs, key: sc.key, signal: sc.signal, emit: (e) => out(sc, e) })
      if (res.attempt) out(sc, { type: 'attempt', step: s.id, attempt: res.attempt })
      spend(sc, res.usd ?? 0)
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
      spend(sc, usdOf(e))
      const failedAttempt = attemptOf(e)
      if (failedAttempt) out(sc, { type: 'attempt', step: s.id, attempt: failedAttempt })
      if (sc.signal?.aborted) { out(sc, { type: 'step', id: s.id, state: 'cancelled' }); return 'cancelled' }
      const failure = failureOf(e)
      const reason = failure?.summary ?? String(e)
      out(sc, { type: 'step', id: s.id, state: 'failed' })
      out(sc, { type: 'system', level: 'error', at: s.id, message: reason, ...(failure ? { code: failure.code, detail: failure.rawError } : {}) })
      out(sc, { type: 'exit', at: s.id, state: 'failed', reason, ...(failure ? { failure } : {}) })
      return 'failed'
    }
    // Agents only ever claim; something else verifies.
    if (s.run.kind === 'agent' && !s.run.readonly) { sc.claimed.set(sc.key + s.id, { id: s.id, key: sc.key }); out(sc, { type: 'step', id: s.id, state: 'claimed' }) }
    else out(sc, { type: 'step', id: s.id, state: 'done' })
    return 'ok'
  }

  async function gate(g: Gate, sc: Scope): Promise<Signal> {
    out(sc, { type: 'step', id: g.id, state: 'running' })
    const v = await verdict(g.id, g.pass, sc, g.title)
    if (!v) { out(sc, { type: 'step', id: g.id, state: 'cancelled' }); return 'cancelled' }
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
    sc.why.retry = { at: g.id, detail: v.detail }
    return 'retry'
  }

  async function loop(l: Loop, sc: Scope): Promise<Signal> {
    const started = now()
    const usdAtStart = sc.tally.n
    let result: Signal = 'limit'
    let baseline = await exec.pin(l)
    const present = Object.keys(baseline).filter((k) => baseline[k] !== 'absent')
    out(sc, { type: 'pinned', loop: l.id, files: present, missing: Object.keys(baseline).filter((k) => baseline[k] === 'absent') })
    /** What moved since the baseline: changed, added or removed keys. */
    const compare = async () => {
      const now = await exec.pin(l)
      if (sc.signal?.aborted) return { now, changed: [] }
      const changed = [...new Set([...Object.keys(baseline), ...Object.keys(now)])].filter((k) => baseline[k] !== now[k]).sort()
      if (changed.length) out(sc, { type: 'pin-changed', loop: l.id, changed })
      return { now, changed }
    }
    /** Escalates a pin change. undefined: the person accepted it, so it becomes the new baseline. */
    const settle = async (p: { now: Record<string, string>; changed: string[] }): Promise<Signal | undefined> => {
      const a = await escalate(sc, l.id, `pinned files changed: ${p.changed.join(', ')}`, r.escalation?.to ?? { person: 'owner' })
      if (typeof a === 'string') return a
      baseline = p.now
    }
    const guardExit = async () => { const p = await compare(); return sc.signal?.aborted ? 'cancelled' : p.changed.length ? settle(p) : undefined }
    let reason = `hit its limit of ${l.limits.iterations} iterations without ${describe(l.until)}`
    for (let i = 1; i <= l.limits.iterations; i++) {
      if (l.limits.minutes !== undefined && now() - started >= l.limits.minutes * 60_000) { reason = `hit its ${l.limits.minutes}-minute limit`; break }
      if (l.limits.usd !== undefined && sc.tally.n - usdAtStart >= l.limits.usd) { reason = `hit its $${l.limits.usd} spending limit`; break }
      if (l.backpressure && (exec.open?.() ?? 0) >= l.backpressure.maxOpen) {
        out(sc, { type: 'exit', at: l.id, state: 'waiting', reason: `${l.backpressure.maxOpen} output(s) already await review` })
        return 'waiting'
      }
      // The body shares this scope's outputs and claims; only the iteration is its own.
      const inner: Scope = { ...sc, iteration: i }
      out(sc, { type: 'iteration', loop: l.id, n: i })
      /** 'exit' when the exit holds; a signal when an escalation ended the run; undefined when it failed and the loop goes on. */
      const exitHolds = async (): Promise<Signal | undefined> => {
        let v = await evaluate(l.until, { iteration: i, outputs: sc.outputs, effects: effectsFor(sc, { id: l.id, ...(l.title ? { title: l.title } : {}) }) })
        if (sc.signal?.aborted) return 'cancelled'
        let moved: Awaited<ReturnType<typeof compare>> | undefined
        if (v.pass) {
          const p = await compare()
          if (sc.signal?.aborted) return 'cancelled'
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
    const v = typeof b.on === 'string' ? undefined : await verdict(b.id, b.on, sc, b.title)
    if (typeof b.on !== 'string' && !v) return 'cancelled'
    const key = typeof b.on === 'string' ? (value === undefined ? undefined : String(value)) : v?.pass ? 'pass' : 'fail'
    const matched = key !== undefined && Object.hasOwn(b.cases, key)
    const blocks = matched ? b.cases[key] : b.else
    out(sc, { type: 'route', at: b.id, case: matched ? key : blocks ? 'else' : null, value: key })
    if (blocks) return seq(blocks, sc)
    // A value no case lists is a mistake worth stopping for; a missing pass or fail case is the if-then idiom.
    if (typeof b.on !== 'string') return 'ok'
    out(sc, { type: 'exit', at: b.id, state: 'failed', reason: `no case for ${JSON.stringify(value)} at ${b.on}, and no else` })
    return 'failed'
  }

  /** Runs n candidates, `concurrency` at a time. Under `first`, the winner aborts the rest; candidates that never started read as cancelled. A candidate that throws fails and aborts the rest. */
  async function pool(n: number, concurrency: number, rule: Join, runOne: (i: number, signal: AbortSignal) => Promise<Signal>, fail: (i: number, e: unknown) => void, parent?: AbortSignal) {
    const ctrl = new AbortController()
    const signal = parent ? AbortSignal.any([parent, ctrl.signal]) : ctrl.signal
    const results: Signal[] = Array(n).fill('cancelled')
    let next = 0
    let winner: number | undefined
    const worker = async () => {
      while (next < n && !signal.aborted) {
        const i = next++
        try { results[i] = await runOne(i, signal) } catch (e) { results[i] = 'failed'; fail(i, e); ctrl.abort() }
        if (rule === 'first' && results[i] === 'ok' && winner === undefined) { winner = i; ctrl.abort() }
      }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, n) }, worker))
    return { results, winner }
  }

  /** Decides a join from its candidates' signals and what each produced (null when it did not end ok). */
  async function join(at: string, sc: Scope, rule: Join, signals: Signal[], produced: (Record<string, unknown> | null)[], winner?: number): Promise<Signal> {
    const ok = signals.flatMap((s, i) => (s === 'ok' ? [i] : []))
    const firstBad = signals.find((s) => s !== 'ok') ?? 'failed'
    let sig: Signal
    let reason: string | undefined
    // Whoever needs a person stops the join, whatever the rule; but a `first` winner outranks its cancelled losers.
    const needsPerson = signals.find((s) => s === 'waiting' || s === 'paused')
    if (rule === 'first' && winner !== undefined) sig = 'ok'
    else if (needsPerson) sig = needsPerson
    else if (rule === 'all') sig = ok.length === signals.length ? 'ok' : firstBad
    else if (rule === 'any') sig = ok.length ? 'ok' : firstBad
    else if (rule === 'first') sig = winner !== undefined ? 'ok' : firstBad
    else {
      let top: { i: number; score: number } | undefined
      for (const i of ok) {
        // Ranking is not a gate: it logs its verdict but verifies nothing.
        const v = await evaluate(rule.best, { iteration: sc.iteration, outputs: { ...sc.outputs, candidate: produced[i] ?? {} }, effects: effectsFor(sc) })
        out(sc, { type: 'verdict', at, verdict: v })
        const score = v.score ?? 0
        if (v.pass && (!top || score > top.score)) top = { i, score }
      }
      winner = top?.i
      sig = top ? 'ok' : ok.length || signals.some((s) => s === 'failed' || s === 'limit') ? 'failed' : firstBad
      if (!top) reason = `no candidate passed ${describe(rule.best)}`
    }
    // 'cancelled' leaves a join only when the whole run was cancelled from outside.
    if (sig === 'cancelled' && !sc.signal?.aborted) sig = 'failed'
    // Every other failure already logged its exit; a join with no candidate that ran (an empty list, no workers) would fail without a word.
    if (sig === 'failed' && !reason && signals.every((s) => s === 'cancelled')) reason = `no candidate succeeded (${typeof rule === 'string' ? rule : 'best'} of ${signals.length})`
    const result: JoinOutput = { results: produced, ok: ok.length, ...(winner !== undefined ? { winner, result: produced[winner] ?? undefined } : {}) }
    sc.outputs[at] = result
    out(sc, { type: 'join', at, join: typeof rule === 'string' ? rule : 'best', ok: ok.length, of: signals.length, ...(winner !== undefined ? { winner } : {}) })
    if (reason) out(sc, { type: 'exit', at, state: 'failed', reason })
    return sig
  }

  async function parallel(p: Parallel, sc: Scope): Promise<Signal> {
    const rule = p.join ?? 'all'
    // Branches share the scope's outputs (ids in fixed branches are unique) but each has its own claims and tally.
    const branches = p.branches.map((): Scope => ({ ...sc, claimed: new Map(), tally: { n: 0, up: sc.tally }, why: {} }))
    const { results, winner } = await pool(p.branches.length, p.branches.length, rule, (i, signal) => candidate(p.branches[i], { ...branches[i], signal }, branches[i].claimed, sc), (_, e) => out(sc, { type: 'exit', at: p.id, state: 'failed', reason: String(e) }), sc.signal)
    const produced = p.branches.map((br, i) => (results[i] === 'ok' ? sc.outputs[br.at(-1)?.id ?? ''] ?? null : null))
    return join(p.id, sc, rule, results, produced, winner)
  }

  /**
   * Runs one candidate's blocks. With no loop round it, a retry is a failure, reported with the gate's detail.
   * A candidate that ends ok hands its unverified claims to the enclosing scope, where a later gate can verify them.
   */
  async function candidate(blocks: Block[], sc: Scope, claimed: Claims, parent: Scope): Promise<Signal> {
    let s = await seq(blocks, sc)
    if (s === 'retry') {
      out(sc, { type: 'exit', at: sc.why.retry?.at ?? '', state: 'failed', reason: sc.why.retry?.detail ?? 'a gate asked for a retry outside a loop' })
      s = 'failed'
    }
    if (s === 'ok') for (const [k, c] of claimed) parent.claimed.set(k, c)
    return s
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
    const keyOf = (i: number) => `${sc.key}${m.id}[${i}]/`
    const produced: (Record<string, unknown> | null)[] = list.map(() => null)
    const { results, winner } = await pool(list.length, m.concurrency ?? 1, rule, async (i, signal) => {
      const item: Scope = { outputs: { ...sc.outputs, [m.as]: list[i] as Outputs[string] }, iteration: sc.iteration, key: keyOf(i), claimed: new Map(), tally: { n: 0, up: sc.tally }, why: {}, signal }
      out(sc, { type: 'item', map: m.id, index: i, of: list.length })
      const s = await candidate(m.body, item, item.claimed, sc)
      if (s === 'ok') produced[i] = item.outputs[m.body.at(-1)?.id ?? ''] ?? null
      return s
    }, (i, e) => out({ ...sc, key: keyOf(i) }, { type: 'exit', at: m.id, state: 'failed', reason: String(e) }), sc.signal)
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
      spend(sc, res.usd)
      if (sc.signal?.aborted) return 'cancelled'
      sc.outputs[c.id] = res.outputs
      if (res.state === 'done') return 'ok'
      out(sc, { type: 'exit', at: c.id, state: res.state, reason: `called run ${res.run} ended ${res.state}` })
      return res.state
    } catch (e) {
      spend(sc, usdOf(e))
      if (sc.signal?.aborted) return 'cancelled'
      out(sc, { type: 'exit', at: c.id, state: 'failed', reason: String(e) })
      return 'failed'
    }
  }

  const top: Scope = { outputs: { ...opts.inputs } as Outputs, iteration: 0, key: '', claimed: new Map(), tally: { n: 0 }, why: {}, signal: opts.signal }
  let s: Signal
  try { s = await seq(r.blocks, top) } catch (e) {
    // The runner is the log's one writer, so whatever threw, the log still ends.
    emit({ type: 'exit', at: 'run', state: 'failed', reason: String(e) })
    s = 'failed'
  }
  const state: EndState = s === 'ok' || s === 'exit' ? 'done' : s === 'retry' || s === 'cancelled' ? 'failed' : s
  emit({ type: 'end', state, usd: top.tally.n })
  return { state, outputs: top.outputs, usd: top.tally.n }
}

/** The events that say which map item they happened in. */
const ITEMED = new Set<RunEvent['type']>(['step', 'attempt', 'attempt-start', 'system', 'command-log', 'verdict', 'exit', 'route', 'join', 'call', 'escalation', 'answer', 'iteration', 'pinned', 'pin-changed', 'item'])
