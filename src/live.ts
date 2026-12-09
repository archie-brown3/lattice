import { useEffect, useReducer } from 'react'
import { fresh, reduce, type Action, type Live } from './demo.ts'
import type { RunSummary } from './api-types.ts'
import type { FailureInfo } from './core/failures.ts'
import type { Routine, RunState } from './core/model.ts'
import type { RunEvent } from './core/run.ts'

// The canvas on a real run: it only reads the run's files (.lattice/runs/<id>/) and
// turns the run log into the same actions the demo drives the canvas with.

/** One line of log.jsonl. Same shape as `LogLine` in node/run-folder.ts, restated here so the canvas bundle never imports the I/O shell. */
export type LogLine = { seq: number; at: string; event: RunEvent }

/** The run folder as the dev server serves it: the legacy `?run=` route. */
export const legacyBase = (runId: string) => `/.lattice/runs/${encodeURIComponent(runId)}/`

/** The complete lines of a log. A torn last line (the runner mid-write) and anything that isn't a log line are skipped. */
export function parseLog(text: string): LogLine[] {
  const lines: LogLine[] = []
  for (const raw of text.split('\n')) {
    try {
      const l = JSON.parse(raw)
      if (typeof l?.seq === 'number' && l.event) lines.push(l)
    } catch { /* torn or not JSON */ }
  }
  return lines
}

/** Log lines after `after`, as the demo's actions. Attempt events carry the time the log wrote them, for timing. The run's own `end` line finishes it. */
export function toActions(lines: LogLine[], after: number): Action[] {
  return lines.filter((l) => l.seq > after).map((l) => (l.event.type === 'attempt-start' || l.event.type === 'attempt' ? { ...l.event, ts: Date.parse(l.at) } : l.event))
}

/** `base` is a run's URL prefix, ending in a slash. */
export async function fetchRoutine(base: string): Promise<Routine> {
  const res = await fetch(`${base}routine.json`, { cache: 'no-store' })
  const text = await res.text()
  try { return JSON.parse(text) as Routine } catch { throw new Error(`no run at ${base}`) }
}

/** Polls the run's log every 500 ms and hands each new action over, once. Returns stop. */
export function follow(base: string, onAction: (a: Action) => void): () => void {
  let after = -1
  let stopped = false
  const poll = async () => {
    try {
      const res = await fetch(`${base}log.jsonl`, { cache: 'no-store' })
      const lines = parseLog(await res.text())
      if (stopped) return
      for (const a of toActions(lines, after)) onAction(a)
      for (const l of lines) if (l.seq > after) after = l.seq
    } catch { /* the runner has not written yet; try again */ }
  }
  void poll()
  const timer = setInterval(poll, 500)
  return () => { stopped = true; clearInterval(timer) }
}

/** The canvas's state for a run, from its log. */
export function useRunLog(base: string): Live {
  const [live, dispatch] = useReducer(reduce, undefined, fresh)
  useEffect(() => follow(base, dispatch), [base])
  return live
}

export const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`

/** Marks a running block as waiting when an open question sits at it; finished blocks keep their state. */
export function markWaiting(live: Live, at?: string | null): Live {
  if (!at || live.states[at] !== 'running') return live
  return { ...live, states: { ...live.states, [at]: 'waiting' } }
}

/**
 * The failure the error banner may show: only a run that ended failed. A block may exit failed inside a run that
 * still ends done (a join another candidate won, a gate that retried), and a Stop ends the log failed without being
 * an error, so neither shows a banner. While the run is still going there is no end line yet; a summary that already
 * says failed covers a run opened cold. The failed-exit fallback is for runs older than the failure taxonomy.
 */
export function runFailure(live: Live, summary?: RunSummary): FailureInfo | undefined {
  const endedFailed = live.finished ? live.finished === 'failed' : summary?.status === 'failed'
  if (!endedFailed) return undefined
  const stopped = (reason: string) => /^stopped (?:from the app|by )|^escalation unanswered/.test(reason)
  if (summary?.status === 'stopped' || Object.values(live.exits).some((e) => stopped(e.reason))) return undefined
  const reported = live.failures.at(-1) ?? summary?.failure
  if (reported) return reported
  const failed = Object.entries(live.exits).find(([, e]) => e.state === 'failed' && !stopped(e.reason))
  if (!failed) return undefined
  const [at, exit] = failed
  return {
    code: 'runner-crash',
    source: 'outer-harness',
    at,
    summary: `Step "${at}" did not finish`,
    rawError: exit.reason,
    hint: 'Open the logs to see what the step reported before it stopped.',
  }
}

/** The header's status words and state, shared by the app shell's toolbar and the legacy header. */
export function runStatus(
  live: Live,
  source: { runId?: string; paused?: boolean; waitingOn?: string | null },
  elapsedSeconds: number,
): { text: string; state: RunState } {
  const stoppedByUser = live.finished === 'stopped' || (live.finished === 'failed' && Object.values(live.exits).some((e) => e.reason === 'stopped from the app'))
  if (stoppedByUser) return { text: 'Stopped', state: 'idle' }
  const text = live.finished
    ? (live.finished === 'done' ? (source.runId ? 'Run finished' : 'Run finished, all items migrated') : live.finished === 'paused' ? 'Paused' : `Run stopped: ${live.finished}`)
    : source.waitingOn ? 'Waiting on your review'
    : `${source.paused ? 'Paused' : 'Running'}, ${clock(elapsedSeconds)}`
  const state: RunState = live.finished === 'done' ? 'done' : live.finished === 'paused' ? 'paused' : live.finished ? 'failed' : source.waitingOn ? 'waiting' : source.paused ? 'idle' : 'running'
  return { text, state }
}
