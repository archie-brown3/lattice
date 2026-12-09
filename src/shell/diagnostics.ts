// What the Inspector says about a block in a run, as data: its attempts, their numbers and its record across runs.
import type { BlockRun } from '../api-types.ts'
import type { FailureInfo } from '../core/failures.ts'
import type { RunState } from '../core/model.ts'
import type { Live } from '../demo.ts'
import { durationText } from './logs-view.ts'

export type AttemptRow = { n: number; iteration?: number; state: 'running' | 'done' | 'failed' | 'stopped'; ms?: number; usd?: number; failure?: FailureInfo }

/** A step's attempts, oldest first. `running` says the run is still going: without it, an unfinished attempt stopped. */
export function attemptRows(live: Live, step: string, running: boolean, now: number): AttemptRow[] {
  const numbers = new Set<number>()
  for (const key of Object.keys(live.timing)) if (key.startsWith(`${step}#`)) numbers.add(Number(key.slice(step.length + 1)))
  const current = live.runningAttempts[step]?.n
  if (current !== undefined) numbers.add(current)
  return [...numbers].sort((a, b) => a - b).map((n) => {
    const t = live.timing[`${step}#${n}`] ?? {}
    const iteration = live.rounds.find((r) => r.attempts.some((a) => a.step === step && a.n === n))?.n
    // A session someone stopped carries a failure in the log, but it is not the block's.
    const cancelled = t.failure?.code === 'harness-cancelled'
    const state = cancelled ? 'stopped' : t.ended === undefined ? (running && current === n ? 'running' : 'stopped') : t.ended === 'success' ? 'done' : 'failed'
    const until = state === 'running' ? now : t.end
    return {
      n, state,
      ...(iteration !== undefined ? { iteration } : {}),
      ...(t.start !== undefined && until !== undefined ? { ms: Math.max(0, until - t.start) } : {}),
      ...(t.usd !== undefined ? { usd: t.usd } : {}),
      ...(t.failure && !cancelled ? { failure: t.failure } : {}),
    }
  })
}

/** `usual` is the mean time of the finished attempts, to say whether one was short or is running long. */
export function attemptStats(rows: AttemptRow[]) {
  const done = rows.filter((r) => r.state === 'done')
  const timed = done.filter((r) => r.ms !== undefined)
  return {
    attempts: rows.length, finished: done.length,
    usd: rows.reduce((sum, r) => sum + (r.usd ?? 0), 0),
    ms: rows.reduce((sum, r) => sum + (r.ms ?? 0), 0),
    ...(timed.length ? { usual: timed.reduce((sum, r) => sum + r.ms!, 0) / timed.length } : {}),
  }
}

export const STATE_WORD: Record<RunState, string> = { idle: 'Not started', running: 'Running', waiting: 'Waiting on you', claimed: 'Claimed, not verified', verified: 'Verified', done: 'Done', limit: 'Hit its limit', failed: 'Failed', paused: 'Paused', cancelled: 'Cancelled' }

export function stateLine(rows: AttemptRow[], state: RunState): string {
  const last = rows.at(-1)
  if (state === 'running' && last?.state === 'running') {
    const { usual } = attemptStats(rows)
    return [`Running · attempt ${last.n}`, last.ms === undefined ? '' : `${durationText(last.ms)} so far${usual === undefined ? '' : `, usually ${durationText(usual)}`}`].filter(Boolean).join(' · ')
  }
  const failed = rows.findLast((r) => r.state === 'failed')
  if (state === 'failed' && failed) return `Failed on attempt ${failed.n} of ${rows.length}`
  return STATE_WORD[state]
}

const SHOWN_ALL = 6
const SHOWN_LATEST = 3

/** The rows listed, newest first: all of a short run, else the latest few and every earlier failure. */
export function shownRows<T extends { n: number; state: string }>(rows: T[]): T[] {
  const kept = rows.length <= SHOWN_ALL ? rows : rows.filter((r, i) => i >= rows.length - SHOWN_LATEST || r.state === 'failed')
  return [...kept].reverse()
}

const PASSED = new Set<RunState>(['done', 'verified', 'claimed'])
const ENDED = new Set<RunState>([...PASSED, 'failed', 'limit'])

/** A block's record. Only runs marked real count: a dry run says nothing, and an unmarked one may have been dry. */
export function historyOf(all: BlockRun[]) {
  const runs = all.filter((r) => r.dry === false && r.state !== 'idle')
  return {
    runs,
    finished: runs.filter((r) => PASSED.has(r.state)).length,
    ended: runs.filter((r) => ENDED.has(r.state)).length,
    dry: all.filter((r) => r.dry === true).length,
    unmarked: all.filter((r) => r.dry === undefined).length,
  }
}

const words = (v: unknown): string =>
  Array.isArray(v) ? v.map(words).join(', ')
  : v && typeof v === 'object' ? Object.entries(v).map(([k, x]) => `${k}: ${words(x)}`).join(', ')
  : String(v)

/** A step's result.json as words: its summary, then each output as a name and a value. */
export function resultWords(result: unknown): { summary?: string; outputs: [string, string][] } | undefined {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return undefined
  const r = result as { summary?: unknown; outputs?: unknown }
  return {
    ...(typeof r.summary === 'string' && r.summary ? { summary: r.summary } : {}),
    outputs: r.outputs && typeof r.outputs === 'object' ? Object.entries(r.outputs).map(([k, v]) => [k, words(v)]) : [],
  }
}

const TOOL_SUBJECT = ['command', 'path', 'file_path', 'pattern', 'url', 'description']

/** A transcript entry as one short line: a tool call is its name and what it is working on. */
export function nowText(entry: { kind: string; text: string }): string {
  const call = entry.kind === 'tool' ? /^tool (\S+) ?([\s\S]*)$/.exec(entry.text.split('\n→ ')[0]!) : null
  if (!call) return entry.text.replace(/\s+/g, ' ').trim()
  let subject: unknown
  try {
    const args = JSON.parse(call[2]!) as Record<string, unknown>
    subject = TOOL_SUBJECT.map((k) => args[k]).find((v) => typeof v === 'string')
  } catch { /* not an argument object: the name alone says enough */ }
  return typeof subject === 'string' ? `${call[1]}: ${subject.replace(/^cd \S+ && /, '').replace(/\s+/g, ' ')}` : call[1]!
}

/** A poll can end mid-line: the whole lines so far, and the unfinished tail to put before the next chunk. */
export function wholeLines(carry: string, chunk: string): { text: string; rest: string } {
  const all = carry + chunk
  const end = all.lastIndexOf('\n') + 1
  return { text: all.slice(0, end), rest: all.slice(end) }
}
