// Pure presentation logic for the Logs tab: how streams are grouped, how raw text becomes lines, and how text is
// copied. No React and no DOM at import time, so the first two are tested under Node.
import type { LogStream } from '../api-types.ts'
import { formatTranscriptLine } from '../core/log-format.ts'

/** The lines the terminal keeps: a long run stays responsive because only the tail is ever rendered. */
const MAX_LINES = 5000
/** One poll's buffer cannot grow past this; anything older is dropped from the top. */
const MAX_CHARS = 1_000_000

// The sections of the stream list, in reading order: what ran the run, the agents (and their stderr), the commands
// its checks ran, then the judges. An empty section is left out rather than shown as a heading with nothing under it.
const SECTIONS: { title: string; kinds: LogStream['kind'][] }[] = [
  { title: 'Harness', kinds: ['harness'] },
  { title: 'Agents', kinds: ['agent', 'stderr'] },
  { title: 'Commands', kinds: ['command'] },
  { title: 'Judges', kinds: ['judge'] },
]

export function groupStreams(streams: LogStream[]): { title: string; items: LogStream[] }[] {
  return SECTIONS
    .map(({ title, kinds }) => ({ title, items: streams.filter((s) => kinds.includes(s.kind)) }))
    .filter((g) => g.items.length > 0)
}

export type LogLine = { kind: string; text: string }

const TROUBLE_RE = /\b(?:error|errors|warn|warning|failed|failure|fatal|exception|traceback|panic|unauthorized|denied)\b/i

const errorLine = (line: LogLine) => line.kind === 'error' || TROUBLE_RE.test(line.text)

/**
 * A stream's raw text as readable lines. Agent and judge transcripts are JSONL, so `formatted` turns each event into
 * a line, and `null` drops the ones that say nothing (streaming deltas, turn bookkeeping); commands and stderr are
 * shown verbatim either way. `errorsOnly` keeps the lines that read like trouble.
 */
export function renderLogLines(raw: string, opts: { kind: LogStream['kind']; formatted: boolean; errorsOnly: boolean }): LogLine[] {
  const format = opts.formatted && (opts.kind === 'agent' || opts.kind === 'judge')
  const out: LogLine[] = []
  for (const line of raw.split('\n').slice(-MAX_LINES)) {
    if (!line.trim()) continue
    if (format) {
      const rendered = formatTranscriptLine(line)
      if (!rendered) continue
      if (!opts.errorsOnly || errorLine(rendered)) out.push(rendered)
    } else if (!opts.errorsOnly || errorLine({ kind: 'raw', text: line })) {
      out.push({ kind: 'raw', text: line })
    }
  }
  return out
}

/** Keeps a growing buffer under the cap, starting again on a whole line so the top is not half a word. */
export function capBuffer(text: string): string {
  if (text.length <= MAX_CHARS) return text
  const cut = text.slice(-MAX_CHARS)
  const nl = cut.indexOf('\n')
  return nl === -1 ? cut : cut.slice(nl + 1)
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
    return ok
  } catch {
    return false
  }
}
