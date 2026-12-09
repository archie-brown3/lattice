// Pure presentation logic for the Logs tab: how streams are grouped, how raw text becomes lines, how long lines
// clamp and expand, and how text is copied. No React and no DOM at import time, so the logic is tested under Node.
import type { LogStream } from '../api-types.ts'
import { formatTranscriptEntries } from '../core/log-format.ts'
import type { Round } from '../demo.ts'

/** The lines the terminal keeps: a long run stays responsive because only the tail is ever rendered. */
const MAX_LINES = 5000
/** One poll's buffer cannot grow past this; anything older is dropped from the top. */
const MAX_CHARS = 4_000_000

// The stream list is a tree, not a flat list of files. One attempt keeps up to five files (transcript, prompt,
// instructions, result, stderr); they are the tabs of a single row, so a long loop lists attempts, not files. Attempts
// sit under the loop iteration they ran in, taken from the run log; steps outside any loop and judges get their own
// sections, and commands and the outer harness stay single streams.
export type LogTab = 'transcript' | 'prompt' | 'instructions' | 'result' | 'stderr'
export type LogFile = { tab: LogTab; id: string; size: number }
/** `idle`: nothing says how it ended (a run stopped mid-attempt, or a judge). */
export type UnitState = 'running' | 'failed' | 'done' | 'idle'
export type LogUnit = { key: string; label: string; step?: string; n: number; judge: boolean; files: LogFile[]; state: UnitState }
export type LogTree = {
  harness?: LogStream
  rounds: { round: Round; units: LogUnit[] }[]
  /** Attempts that ran outside any loop iteration. */
  steps: LogUnit[]
  commands: LogStream[]
  judges: LogUnit[]
}

export const TAB_LABEL: Record<LogTab, string> = { transcript: 'Transcript', prompt: 'Prompt', instructions: 'Instructions', result: 'Result', stderr: 'Stderr' }
const TAB_ORDER: LogTab[] = ['transcript', 'prompt', 'instructions', 'result', 'stderr']
/** The id prefix a file stream carries: `agent--<step>--<n>`, `judge-stderr--<n>`, and so on. */
const PREFIX_TAB: Record<string, LogTab> = {
  agent: 'transcript', prompt: 'prompt', instructions: 'instructions', result: 'result', stderr: 'stderr',
  judge: 'transcript', 'judge-prompt': 'prompt', 'judge-instructions': 'instructions', 'judge-stderr': 'stderr',
}

const unitStream = (s: LogStream) => s.kind === 'agent' || s.kind === 'stderr' || s.kind === 'document' || s.kind === 'judge'

/** The tab an attempt or judge file belongs to, from its id. */
export const tabOf = (id: string): LogTab | undefined => PREFIX_TAB[id.split('--')[0]!]

export function buildTree(streams: LogStream[], rounds: Round[], ended: (step: string, n: number) => string | undefined): LogTree {
  const units = new Map<string, LogUnit>()
  for (const s of streams) {
    const tab = unitStream(s) ? tabOf(s.id) : undefined
    if (!tab || s.attempt === undefined) continue
    const judge = s.kind === 'judge' || s.id.startsWith('judge-')
    const key = judge ? `judge#${s.attempt}` : `${s.step}#${s.attempt}`
    const unit = units.get(key) ?? { key, label: judge ? `judge ${s.attempt}` : s.step!, ...(judge ? {} : { step: s.step! }), n: s.attempt, judge, files: [], state: 'idle' as UnitState }
    unit.files.push({ tab, id: s.id, size: s.size })
    if (s.live && tab !== 'stderr') unit.state = 'running'
    units.set(key, unit)
  }
  for (const u of units.values()) {
    u.files.sort((a, b) => TAB_ORDER.indexOf(a.tab) - TAB_ORDER.indexOf(b.tab))
    if (u.state === 'running' || u.judge) continue
    const e = ended(u.step!, u.n)
    u.state = e === undefined ? 'idle' : e === 'success' ? 'done' : 'failed'
  }
  const claimed = new Set<string>()
  const placed = rounds.map((round) => ({
    round,
    units: round.attempts.flatMap((a) => {
      const u = units.get(`${a.step}#${a.n}`)
      if (!u) return []
      claimed.add(u.key)
      return [u]
    }),
  }))
  const all = [...units.values()]
  return {
    ...(streams.find((s) => s.kind === 'harness') ? { harness: streams.find((s) => s.kind === 'harness')! } : {}),
    rounds: placed,
    steps: all.filter((u) => !u.judge && !claimed.has(u.key)),
    commands: streams.filter((s) => s.kind === 'command'),
    judges: all.filter((u) => u.judge),
  }
}

/** What a loop's check said, in a few words: a numeric or text check reads "<ref> is <value>, needs <rule>"; keep the value. */
export function checkText(check: { pass: boolean; detail: string }): string {
  const m = /^\S+ is (.+?), needs .+$/s.exec(check.detail)
  const value = m?.[1]?.replace(/^"(.*)"$/s, '$1')
  return value || check.detail
}

/** A step's result file in plain words: the summary, then each output as "name: value". Anything else stays as it is. */
export function readableResult(body: string): string {
  try {
    const r = JSON.parse(body) as { summary?: unknown; outputs?: Record<string, unknown>; escalate?: { reason?: unknown } }
    if (!r || typeof r !== 'object' || Array.isArray(r) || !('status' in r)) return body
    const out: string[] = []
    if (typeof r.summary === 'string' && r.summary) out.push(r.summary)
    const entries = Object.entries(r.outputs ?? {})
    if (entries.length) out.push('', ...entries.map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`))
    if (typeof r.escalate?.reason === 'string' && r.escalate.reason) out.push('', `escalated: ${r.escalate.reason}`)
    return out.join('\n')
  } catch { return body }
}

export type LogLine = { kind: string; text: string }

const TROUBLE_RE = /\b(?:error|errors|warn|warning|failed|failure|fatal|exception|traceback|panic|unauthorized|denied)\b/i

const errorLine = (line: LogLine) => line.kind === 'error' || TROUBLE_RE.test(line.text)

/**
 * A stream's raw text as readable lines. Agent and judge transcripts are JSONL, so `formatted` turns each event into
 * full readable entries in native order (with nothing cut) and skips streaming deltas and bookkeeping; commands and
 * stderr are shown verbatim either way. `errorsOnly` keeps the lines that read like trouble.
 */
export function renderLogLines(raw: string, opts: { kind: LogStream['kind']; formatted: boolean; errorsOnly: boolean }): LogLine[] {
  // A document (prompt, instructions, result) is one folded row, not a row per line.
  if (opts.kind === 'document') {
    const body = readableResult(raw.trimEnd())
    return body && (!opts.errorsOnly || errorLine({ kind: 'raw', text: body })) ? [{ kind: 'raw', text: body }] : []
  }
  const format = opts.formatted && (opts.kind === 'agent' || opts.kind === 'judge')
  const out: LogLine[] = []
  const calls = new Map<string, number>() // callId -> index of that call's row in `out`
  for (const line of raw.split('\n').slice(-MAX_LINES)) {
    if (!line.trim()) continue
    if (format) {
      for (const rendered of formatTranscriptEntries(line)) {
        // A result joins its call's row (input, then output), so each call is one expandable row.
        const at = rendered.callId !== undefined && rendered.kind !== 'tool' ? calls.get(rendered.callId) : undefined
        if (at !== undefined) {
          const call = out[at]!
          out[at] = { kind: rendered.kind === 'error' ? 'error' : call.kind, text: `${call.text}\n→ ${rendered.text}` }
          continue
        }
        if (opts.errorsOnly && !errorLine(rendered)) continue
        if (rendered.callId !== undefined && rendered.kind === 'tool') calls.set(rendered.callId, out.length)
        out.push({ kind: rendered.kind, text: rendered.text })
      }
    } else if (!opts.errorsOnly || errorLine({ kind: 'raw', text: line })) {
      out.push({ kind: 'raw', text: line })
    }
  }
  return out.length > MAX_LINES ? out.slice(-MAX_LINES) : out
}

/** Keeps a growing buffer under the cap, starting again on a whole line so the top is not half a word. */
export function capBuffer(text: string): string {
  if (text.length <= MAX_CHARS) return text
  const cut = text.slice(-MAX_CHARS)
  const nl = cut.indexOf('\n')
  return nl === -1 ? cut : cut.slice(nl + 1)
}

export type LogBuffer = { id?: string; text: string }

/**
 * Joins one read into a stream's buffer. A read from the top (`from` undefined: the server sent the whole tail) replaces
 * what was there, so a poller that restarts — on a live flip, say — never doubles the text. An incremental read appends.
 * A read for another stream starts again rather than mixing the two.
 */
export function mergeChunk(buffer: LogBuffer, stream: string, read: { from?: number; text: string }): LogBuffer {
  const base = buffer.id === stream ? buffer.text : ''
  return { id: stream, text: capBuffer(read.from === undefined ? read.text : base + read.text) }
}

/**
 * Copies text, returning whether it worked. The Clipboard API refuses plain-http origins (a Lattice server opened at
 * `http://<machine>:port`), so a hidden textarea and the old execCommand path cover that case.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch { /* not available, or refused: fall through to the textarea */ }
  // The fallback selects a hidden textarea, which moves focus there: put the keyboard back where it was.
  const focused = document.activeElement instanceof HTMLElement ? document.activeElement : undefined
  try {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.top = '-1000px'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    const ok = document.execCommand('copy')
    area.remove()
    focused?.focus()
    return ok
  } catch {
    focused?.focus()
    return false
  }
}

/** "42s", "3m 05s", "1h 02m": how long an attempt took. */
export function durationText(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  return m < 60 ? `${m}m ${String(s % 60).padStart(2, '0')}s` : `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`
}

/** What an attempt row says beside its name: time taken (elapsed while it runs) and what it cost. Empty when the log has no times. */
export function timingText(t: { start?: number; end?: number; usd?: number } | undefined, running: boolean, now: number): string {
  if (!t) return ''
  const time = t.start === undefined ? '' : running ? durationText(now - t.start) : t.end === undefined ? '' : durationText(t.end - t.start)
  const cost = !running && t.usd ? (t.usd < 0.01 ? '<$0.01' : `$${t.usd.toFixed(2)}`) : ''
  return [time, cost].filter(Boolean).join(' · ')
}
