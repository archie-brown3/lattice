// Pure presentation logic for the Logs tab: how streams are grouped, how raw text becomes lines, how long lines
// clamp and expand, and how text is copied. No React and no DOM at import time, so the logic is tested under Node.
import type { LogStream } from '../api-types.ts'
import { formatTranscriptEntries } from '../core/log-format.ts'

/** The lines the terminal keeps: a long run stays responsive because only the tail is ever rendered. */
const MAX_LINES = 5000
/** One poll's buffer cannot grow past this; anything older is dropped from the top. */
const MAX_CHARS = 4_000_000
/** Any line taller or longer than this starts clamped in the Logs tab and expands in place on click. */
export const CLAMP_LINES = 4
export const CLAMP_CHARS = 320

// The sections of the stream list, in reading order: what ran the run, the agents (and their stderr), the commands
// its checks ran, then the judges. A judge's stderr belongs beside the judge, not among the agent attempts, so it is
// recognised by its id prefix. An empty section is left out rather than shown as a heading with nothing under it.
const judgeStream = (s: LogStream) => s.kind === 'judge' || s.id.startsWith('judge-stderr--')

export function groupStreams(streams: LogStream[]): { title: string; items: LogStream[] }[] {
  return [
    { title: 'Harness', items: streams.filter((s) => s.kind === 'harness') },
    { title: 'Agents', items: streams.filter((s) => (s.kind === 'agent' || s.kind === 'stderr') && !judgeStream(s)) },
    { title: 'Commands', items: streams.filter((s) => s.kind === 'command') },
    { title: 'Judges', items: streams.filter(judgeStream) },
  ].filter((g) => g.items.length > 0)
}

export type LogLine = { kind: string; text: string }

const TROUBLE_RE = /\b(?:error|errors|warn|warning|failed|failure|fatal|exception|traceback|panic|unauthorized|denied)\b/i

const errorLine = (line: LogLine) => line.kind === 'error' || TROUBLE_RE.test(line.text)

/** Whether a line in any stream is too long to show comfortably and should start clamped with a click-to-expand toggle. */
export function isLongLine(text: string): boolean {
  const trimmed = text.replace(/\n+$/, '')
  if (trimmed.length > CLAMP_CHARS) return true
  let breaks = 0
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed.charCodeAt(i) === 10 && ++breaks >= CLAMP_LINES) return true
  }
  return false
}

/** Toggles one line index in an expanded set without mutating the previous set. */
export function toggleExpanded(prev: ReadonlySet<number>, index: number): Set<number> {
  const next = new Set(prev)
  if (next.has(index)) next.delete(index)
  else next.add(index)
  return next
}

/**
 * A stream's raw text as readable lines. Agent and judge transcripts are JSONL, so `formatted` turns each event into
 * full readable entries in native order (with nothing cut) and skips streaming deltas and bookkeeping; commands and
 * stderr are shown verbatim either way. `errorsOnly` keeps the lines that read like trouble.
 */
export function renderLogLines(raw: string, opts: { kind: LogStream['kind']; formatted: boolean; errorsOnly: boolean }): LogLine[] {
  const format = opts.formatted && (opts.kind === 'agent' || opts.kind === 'judge')
  const out: LogLine[] = []
  for (const line of raw.split('\n').slice(-MAX_LINES)) {
    if (!line.trim()) continue
    if (format) {
      for (const rendered of formatTranscriptEntries(line)) {
        if (!opts.errorsOnly || errorLine(rendered)) out.push(rendered)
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
