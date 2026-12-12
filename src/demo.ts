import { useEffect, useReducer, useRef, useState } from 'react'
import type { Answer, Routine, RunState, Verdict } from './core/model.ts'
import type { FailureCode, FailureInfo, SystemLevel } from './core/failures.ts'
import { run, type Attempt, type Executor, type RunEvent } from './core/run.ts'

// A scripted world for the demo: two procedures to migrate, CI fails the first
// attempt so the feedback path shows, and the human gate waits for a click.
// The real runner drives everything the canvas shows.

/** One pass of a loop's body: the attempts that ran in it, in order, and what the loop's check said when it ended. */
export type Round = { loop: string; n: number; attempts: { step: string; n: number; ended?: string }[]; check?: { pass: boolean; detail: string }; closed?: boolean }

export type Live = {
  states: Record<string, RunState>
  verdicts: Record<string, Verdict>
  iterations: Record<string, number>
  outputs: Record<string, Record<string, unknown>>
  feedback: Record<string, string>
  exits: Record<string, { state: string; reason: string }>
  log: string[]
  /** The latest attempt of each step, from the run log. */
  attempts: Record<string, Attempt>
  /** Every attempt, keyed `step#n`: when it started and ended (ms, when the log carries times), what it cost and how it ended. */
  timing: Record<string, { start?: number; end?: number; usd?: number; ended?: string; failure?: FailureInfo }>
  /** The attempt each step is working on right now, so a live view can follow its folder. */
  runningAttempts: Record<string, { n: number; dir: string; harness?: string; host?: string; model?: string }>
  /** Every failure the run reported, oldest first. */
  failures: FailureInfo[]
  /** What the outer harness said as it worked, oldest first. */
  system: { level: SystemLevel; message: string; code?: FailureCode; detail?: string; at?: string }[]
  /** The commands checks and command steps ran, one entry per command. */
  commandLogs: { id: string; label: string; stream: string; exitCode?: number }[]
  pins: Record<string, { files: number; missing: string[]; changed: string[] }>
  escalations: Record<string, { reason: string; answer?: Answer | null }>
  /** The case each branch took, or null when none matched; `routeValues` is what it looked for. */
  routes: Record<string, string | null>
  routeValues: Record<string, string>
  /** The latest item each map started. */
  items: Record<string, { index: number; of: number }>
  joins: Record<string, { join: string; ok: number; of: number; winner?: number }>
  /** The child run each call block started. */
  calls: Record<string, string>
  /** Every judge session behind a block's verdicts, in order: its files are in judges/<n>/. */
  judges: Record<string, NonNullable<Verdict['judge']>[]>
  /** Every loop iteration so far, oldest first, so a log view can show which attempts ran in which iteration. */
  rounds: Round[]
  usd: number
  started: number
  finished?: string
}

export const fresh = (): Live => ({
  states: {}, verdicts: {}, iterations: {}, outputs: {}, feedback: {}, exits: {}, log: [], attempts: {}, timing: {}, runningAttempts: {}, failures: [], system: [], commandLogs: [],
  pins: {}, escalations: {}, routes: {}, routeValues: {}, items: {}, joins: {}, calls: {}, judges: {}, rounds: [], usd: 0, started: Date.now(),
})

/** `ts` is when the run log wrote the event (ms), so a log view can time attempts; the demo has none. */
export type Action = (RunEvent | { type: 'log'; line: string } | { type: 'output'; id: string; output: Record<string, unknown>; usd: number } | { type: 'reset' }) & { ts?: number }

/** How an attempt ended, for a log view: a session that exited cleanly but carries a failure (no result file, say) still failed. */
export const endedOf = (a: Attempt): string => (a.failure ? 'error' : a.ended)

/** A loop that has exited takes no more attempts: a step after it belongs to no iteration. */
const closeLoop = (rounds: Round[], loop: string): Round[] => rounds.map((r) => (r.loop === loop && !r.closed ? { ...r, closed: true } : r))

/** An attempt joins the loop iteration still open, if any; a step outside every loop joins none. */
const attachAttempt = (rounds: Round[], step: string, n: number): Round[] => {
  const at = rounds.findLastIndex((r) => !r.closed)
  return at < 0 ? rounds : rounds.map((r, i) => (i === at ? { ...r, attempts: [...r.attempts, { step, n }] } : r))
}

const judgesIn = (v: Verdict): NonNullable<Verdict['judge']>[] => [...(v.judge ? [v.judge] : []), ...(v.children ?? []).flatMap(judgesIn)]

export function reduce(s: Live, a: Action): Live {
  switch (a.type) {
    case 'reset': return fresh()
    case 'start': return s
    case 'step': return { ...s, states: { ...s.states, [a.id]: a.state }, log: a.state === 'running' && a.id === 'actuator' ? [] : s.log }
    case 'iteration': {
      // A new round clears the last round's verdict and outcome; its feedback stays visible until a verdict replaces it.
      const { [a.loop]: _v, ...verdicts } = s.verdicts
      const { [a.loop]: _e, ...exits } = s.exits
      return { ...s, iterations: { ...s.iterations, [a.loop]: a.n }, verdicts, exits, rounds: [...s.rounds, { loop: a.loop, n: a.n, attempts: [] }] }
    }
    case 'verdict': {
      const found = judgesIn(a.verdict).filter((j) => !(s.judges[a.at] ?? []).some((k) => k.n === j.n))
      const last = s.rounds.findLastIndex((r) => r.loop === a.at)
      const checked = last < 0 ? s.rounds : s.rounds.map((r, i) => (i === last ? { ...r, check: { pass: a.verdict.pass, detail: a.verdict.detail } } : r))
      return {
        ...s, rounds: a.verdict.pass && last >= 0 ? closeLoop(checked, a.at) : checked, verdicts: { ...s.verdicts, [a.at]: a.verdict }, feedback: { ...s.feedback, [a.at]: a.verdict.pass ? '' : a.verdict.detail },
        ...(found.length ? { judges: { ...s.judges, [a.at]: [...(s.judges[a.at] ?? []), ...found] } } : {}),
      }
    }
    case 'exit': return {
      ...s, rounds: closeLoop(s.rounds, a.at),
      exits: { ...s.exits, [a.at]: { state: a.state, reason: a.reason } },
      states: { ...s.states, [a.at]: a.state === 'done' ? 'done' : a.state === 'limit' ? 'limit' : a.state === 'waiting' ? 'waiting' : a.state === 'paused' ? 'paused' : 'failed' },
      ...(a.failure ? { failures: [...s.failures, a.failure] } : {}),
    }
    case 'system': return {
      ...s,
      system: [...s.system, {
        level: a.level, message: a.message,
        ...(a.code ? { code: a.code } : {}), ...(a.detail ? { detail: a.detail } : {}), ...(a.at ? { at: a.at } : {}),
      }],
    }
    // One entry per command: the executor may log a command's start and its exit separately.
    case 'command-log': {
      const entry = { id: a.id, label: a.label, stream: a.stream, ...(a.exitCode !== undefined ? { exitCode: a.exitCode } : {}) }
      const seen = s.commandLogs.findIndex((c) => c.id === a.id)
      return { ...s, commandLogs: seen < 0 ? [...s.commandLogs, entry] : s.commandLogs.map((c, i) => (i === seen ? entry : c)) }
    }
    case 'log': return { ...s, log: [...s.log, a.line].slice(-4) }
    case 'output': return { ...s, outputs: { ...s.outputs, [a.id]: a.output }, usd: s.usd + a.usd }
    case 'pinned': return { ...s, pins: { ...s.pins, [a.loop]: { files: a.files.length, missing: a.missing, changed: [] } } }
    case 'pin-changed': {
      const prev = s.pins[a.loop] ?? { files: 0, missing: [], changed: [] }
      return { ...s, pins: { ...s.pins, [a.loop]: { ...prev, changed: a.changed } } }
    }
    case 'escalation': return {
      ...s,
      states: { ...s.states, [a.at]: 'waiting' },
      escalations: { ...s.escalations, [a.at]: { reason: a.reason } },
    }
    case 'answer': {
      const prev = s.escalations[a.at] ?? { reason: '' }
      return { ...s, escalations: { ...s.escalations, [a.at]: { ...prev, answer: a.answer } } }
    }
    // Inside a map body these are the last item's, whichever wrote last.
    case 'route': {
      const { [a.at]: _v, ...values } = s.routeValues
      return { ...s, routes: { ...s.routes, [a.at]: a.case }, routeValues: a.value === undefined ? values : { ...values, [a.at]: a.value } }
    }
    case 'item': return { ...s, items: { ...s.items, [a.map]: { index: a.index, of: a.of } } }
    case 'join': return { ...s, joins: { ...s.joins, [a.at]: { join: a.join, ok: a.ok, of: a.of, ...(a.winner !== undefined ? { winner: a.winner } : {}) } } }
    case 'call': return { ...s, calls: { ...s.calls, [a.at]: a.run } }
    // A step still running when the log ends never finished: it reads cancelled.
    case 'end': return {
      ...s,
      finished: a.state,
      ...(a.usd !== undefined ? { usd: Math.max(s.usd, a.usd) } : {}),
      states: Object.fromEntries(Object.entries(s.states).map(([id, st]) => [id, st === 'running' ? 'cancelled' : st])),
    }
    case 'attempt': {
      // The attempt's files exist now, so it is no longer the one running.
      const { [a.step]: _running, ...runningAttempts } = s.runningAttempts
      const rounds = s.rounds.map((r) => ({ ...r, attempts: r.attempts.map((x) => (x.step === a.step && x.n === a.attempt.n ? { ...x, ended: endedOf(a.attempt) } : x)) }))
      const k = `${a.step}#${a.attempt.n}`
      const timing = { ...s.timing, [k]: { ...s.timing[k], ...(a.ts ? { end: a.ts } : {}), usd: a.attempt.usd, ended: endedOf(a.attempt), ...(a.attempt.failure ? { failure: a.attempt.failure } : {}) } }
      return { ...s, attempts: { ...s.attempts, [a.step]: a.attempt }, timing, runningAttempts, rounds, usd: s.usd + a.attempt.usd }
    }
    case 'attempt-start': return {
      ...s,
      rounds: attachAttempt(s.rounds, a.step, a.n),
      timing: a.ts ? { ...s.timing, [`${a.step}#${a.n}`]: { start: a.ts } } : s.timing,
      runningAttempts: {
        ...s.runningAttempts,
        [a.step]: { n: a.n, dir: a.dir, ...(a.harness ? { harness: a.harness } : {}), ...(a.host ? { host: a.host } : {}), ...(a.model ? { model: a.model } : {}) },
      },
    }
  }
}

const agentLog = [
  'read the procedure and its tests',
  'read golden/effect-rpc.ts',
  'plan: wrap the handler in Effect.gen',
  'edit the handler and its test',
  'run the procedure tests',
  'claims the migration is done',
]

export function useDemoRun(routine: Routine) {
  const [live, dispatch] = useReducer(reduce, undefined, fresh)
  const [paused, setPaused] = useState(false)
  const [generation, setGeneration] = useState(0)
  const approval = useRef<((ok: boolean) => void) | null>(null)
  const [waitingOn, setWaitingOn] = useState<string | null>(null)
  const pausedRef = useRef(paused)
  useEffect(() => { pausedRef.current = paused }, [paused])

  useEffect(() => {
    let cancelled = false
    // Waits ms of unpaused time, so Pause freezes the run mid-step.
    const sleep = async (ms: number) => {
      for (let t = 0; t < ms; ) {
        if (cancelled) throw new Error('cancelled')
        await new Promise((r) => setTimeout(r, 100))
        if (!pausedRef.current) t += 100
      }
    }
    let left = 2
    let ciRuns = 0
    let gate: string | null = null
    const exec: Executor = {
      command: async () => { await sleep(1200); ciRuns++; return { code: ciRuns === 1 ? 1 : 0, output: '' } },
      // The judge runs only once CI passes (cheapest check first), so a pass here finishes the item.
      judge: async () => { await sleep(1500); left--; return { score: 0.91, reason: 'matches the golden pattern', citations: [{ source: 'file', path: 'golden/effect-rpc.ts', quote: 'Effect.gen' }] } },
      // The demo pins nothing and nobody is asked: a scripted world has no one to answer.
      pin: async () => ({}),
      escalate: async () => ({ decision: 'continue', by: 'demo' }),
      approve: () => new Promise<boolean>((resolve) => {
        setWaitingOn(gate)
        dispatch({ type: 'step', id: gate ?? '', state: 'waiting' })
        approval.current = (ok) => { setWaitingOn(null); resolve(ok) }
      }),
      step: async (s) => {
        let output: Record<string, unknown> = {}
        let usd = 0
        if (s.run.kind === 'agent') {
          for (const line of agentLog) { await sleep(700); dispatch({ type: 'log', line }) }
          output = { diff: left === 2 ? '+42 −31 in 2 files' : '+18 −11 in 1 file' }
          usd = 0.42
        } else {
          await sleep(1100)
          if (s.id === 'sensor') output = { count: left }
          if (s.id === 'controller') output = { item: left === 2 ? 'users.getProfile' : 'billing.getInvoice' }
          if (s.id === 'publisher') output = { pr: '#212' }
        }
        dispatch({ type: 'output', id: s.id, output, usd })
        return { output, usd }
      },
    }
    dispatch({ type: 'reset' })
    run(routine, exec, (e) => {
      if (cancelled) return
      if (e.type === 'step' && e.state === 'running') gate = e.id
      dispatch(e)
    }).catch(() => {})
    return () => { cancelled = true; approval.current?.(false) }
  }, [routine, generation])

  return {
    live, paused, waitingOn,
    togglePause: () => setPaused((p) => !p),
    approve: () => approval.current?.(true),
    restart: () => { setPaused(false); setGeneration((g) => g + 1) },
  }
}
