// Allowlisted log stream discovery and byte-offset tail reader for a run folder.
// Never constructs a file path directly from user input: a stream id must either be discovered by resolveStreams
// or name one of the executor's fixed shapes, checked by resolveOne. Symlinks are never followed.
import { closeSync, constants, lstatSync, openSync, readdirSync, readSync, realpathSync } from 'node:fs'
import path from 'node:path'
import type { LogChunk, LogStream } from '../api-types.ts'
import { formatRunEventLine } from '../core/log-format.ts'
import { readLog } from './run-folder.ts'

const SAFE = /^[A-Za-z0-9][\w.-]*$/
const DIGITS = /^[1-9]\d*$/
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024
/** The plain files an attempt keeps beside its transcript: what the agent was asked, its rules, and what it reported. */
const ATTEMPT_DOCS = [['prompt', 'prompt.md', 'prompt'], ['instructions', 'instructions.md', 'instructions'], ['result', 'result.json', 'result']] as const
const JUDGE_DOCS = [['judge-prompt', 'prompt.md', 'prompt'], ['judge-instructions', 'instructions.md', 'instructions']] as const
const RESERVED_DIRS = new Set(['roles', 'judges', 'commands'])

/** What a stream id resolves to: the file behind it, and its size (`null`: not a readable regular file). */
type Resolved = { file: string; size: number | null }
type ResolvedStream = Resolved & { meta: LogStream }

/** The run folder as the OS sees it, so a path reached through a symlinked parent still compares equal. */
function basePath(runDir: string): string | null {
  try { return realpathSync(runDir) } catch { return null }
}

const inside = (base: string, real: string) => real === base || real.startsWith(base + path.sep)

/** The size of a real regular file inside the run folder. `null`: missing, a symlink, or outside the folder. */
function regularSize(base: string, file: string): number | null {
  try {
    const st = lstatSync(file)
    if (!st.isFile()) return null
    if (!inside(base, realpathSync(file))) return null
    return st.size
  } catch { return null }
}

/** Whether `dir` is a real directory inside the run folder (a symlink to a directory is not). */
function realDir(base: string, dir: string): boolean {
  try {
    return lstatSync(dir).isDirectory() && inside(base, realpathSync(dir))
  } catch { return false }
}

/** A folder's entries, or none: an unreadable folder never fails a listing. */
function entries(dir: string): string[] {
  try { return readdirSync(dir) } catch { return [] }
}

/** `<step>/<n>` keys whose `attempt` event is in the log, so the attempt (and its live streams) has finished. */
function finishedAttempts(runDir: string, runLive: boolean): Set<string> {
  const done = new Set<string>()
  if (!runLive) return done
  for (const { event } of readLog(runDir)) {
    if (event.type === 'attempt') done.add(`${event.step}/${event.attempt.n}`)
    else if (event.type === 'end') return done
  }
  return done
}

/** `agent--<step>--<n>` / `stderr--<step>--<n>`, split from the right so a step id may itself contain `--`. */
function attemptPart(id: string, prefix: string): { step: string; n: number } | null {
  if (!id.startsWith(prefix)) return null
  const rest = id.slice(prefix.length)
  const cut = rest.lastIndexOf('--')
  if (cut <= 0) return null
  const step = rest.slice(0, cut)
  const digits = rest.slice(cut + 2)
  if (!SAFE.test(step) || step.includes('..') || !DIGITS.test(digits)) return null
  return { step, n: Number(digits) }
}

function judgeNumber(id: string, prefix: string): number | null {
  if (!id.startsWith(prefix)) return null
  const digits = id.slice(prefix.length)
  return DIGITS.test(digits) ? Number(digits) : null
}

/** The stem of `cmd--<n>-<slug>`: what `run.commandLog` turned a label into. */
function cmdStem(id: string): string | null {
  if (!id.startsWith('cmd--')) return null
  const stem = id.slice('cmd--'.length)
  if (!stem || !SAFE.test(stem) || stem.includes('..')) return null
  return stem
}

function resolveStreams(runDir: string, runLive: boolean): Map<string, ResolvedStream> {
  const map = new Map<string, ResolvedStream>()
  const base = basePath(runDir)
  const finished = finishedAttempts(runDir, runLive)

  const harnessFile = path.join(runDir, 'harness.log')
  const harnessSize = base ? regularSize(base, harnessFile) : null
  map.set('harness', {
    meta: { id: 'harness', label: 'Outer harness', kind: 'harness', size: harnessSize ?? 0, live: runLive },
    file: harnessFile,
    size: harnessSize,
  })
  if (!base) return map

  for (const entry of entries(runDir).sort()) {
    if (!SAFE.test(entry) || RESERVED_DIRS.has(entry)) continue
    const stepDir = path.join(runDir, entry)
    if (!realDir(base, stepDir)) continue
    for (const num of entries(stepDir).sort((a, b) => Number(a) - Number(b))) {
      if (!/^\d+$/.test(num)) continue
      const attemptDir = path.join(stepDir, num)
      if (!realDir(base, attemptDir)) continue
      const n = Number(num)
      // An attempt the log has no `attempt` event for is still running: its transcript and stderr keep growing.
      const isLive = runLive && !finished.has(`${entry}/${n}`)
      const transcript = path.join(attemptDir, 'transcript.jsonl')
      const transcriptSize = regularSize(base, transcript)
      if (transcriptSize !== null || isLive) {
        const id = `agent--${entry}--${n}`
        map.set(id, {
          meta: { id, label: `${entry} #${n}`, kind: 'agent', step: entry, attempt: n, size: transcriptSize ?? 0, live: isLive },
          file: transcript,
          size: transcriptSize,
        })
      }
      for (const [prefix, file, word] of ATTEMPT_DOCS) {
        const full = path.join(attemptDir, file)
        const size = regularSize(base, full)
        if (size === null) continue
        const id = `${prefix}--${entry}--${n}`
        map.set(id, { meta: { id, label: `${entry} #${n} ${word}`, kind: 'document', step: entry, attempt: n, size, live: false }, file: full, size })
      }
      const stderr = path.join(attemptDir, 'stderr.log')
      const stderrSize = regularSize(base, stderr)
      if (stderrSize !== null) {
        const id = `stderr--${entry}--${n}`
        map.set(id, {
          meta: { id, label: `${entry} #${n} (stderr)`, kind: 'stderr', step: entry, attempt: n, size: stderrSize, live: isLive, error: stderrSize > 0 },
          file: stderr,
          size: stderrSize,
        })
      }
    }
  }

  const cmdDir = path.join(runDir, 'commands')
  for (const f of entries(cmdDir).filter((x) => x.endsWith('.log') && SAFE.test(x)).sort()) {
    const stem = f.slice(0, -4)
    const full = path.join(cmdDir, f)
    const size = regularSize(base, full)
    if (size === null) continue
    const id = `cmd--${stem}`
    map.set(id, { meta: { id, label: stem, kind: 'command', size, live: false }, file: full, size })
  }

  const judgesDir = path.join(runDir, 'judges')
  for (const num of entries(judgesDir).sort((a, b) => Number(a) - Number(b))) {
    if (!/^\d+$/.test(num)) continue
    const jdir = path.join(judgesDir, num)
    if (!realDir(base, jdir)) continue
    const n = Number(num)
    const transcript = path.join(jdir, 'transcript.jsonl')
    const transcriptSize = regularSize(base, transcript)
    if (transcriptSize !== null) {
      const id = `judge--${n}`
      map.set(id, { meta: { id, label: `judge #${n}`, kind: 'judge', attempt: n, size: transcriptSize, live: false }, file: transcript, size: transcriptSize })
    }
    for (const [prefix, file, word] of JUDGE_DOCS) {
      const full = path.join(jdir, file)
      const size = regularSize(base, full)
      if (size === null) continue
      const id = `${prefix}--${n}`
      map.set(id, { meta: { id, label: `judge #${n} ${word}`, kind: 'document', attempt: n, size, live: false }, file: full, size })
    }
    const stderr = path.join(jdir, 'stderr.log')
    const stderrSize = regularSize(base, stderr)
    if (stderrSize !== null) {
      const id = `judge-stderr--${n}`
      map.set(id, { meta: { id, label: `judge #${n} (stderr)`, kind: 'stderr', attempt: n, size: stderrSize, live: false, error: stderrSize > 0 }, file: stderr, size: stderrSize })
    }
  }

  return map
}

/**
 * One stream id resolved without reading the log or walking the run folder: the id names its file shape, and
 * the file must be a real regular file (or, for a live attempt's transcript, not written yet) inside the folder.
 * Null: no such stream, so an unknown or forged id never touches the disk.
 */
function resolveOne(runDir: string, streamId: string): Resolved | null {
  const harness = path.join(runDir, 'harness.log')
  if (streamId === 'harness') {
    const base = basePath(runDir)
    return { file: harness, size: base ? regularSize(base, harness) : null }
  }
  const base = basePath(runDir)
  if (!base) return null

  for (const [prefix, file] of [['agent--', 'transcript.jsonl'], ['stderr--', 'stderr.log']] as const) {
    const part = attemptPart(streamId, prefix)
    if (!part) continue
    const dir = path.join(runDir, part.step, String(part.n))
    if (!realDir(base, dir)) return null
    const full = path.join(dir, file)
    const size = regularSize(base, full)
    // A live attempt's transcript appears once the host starts writing; until then it reads as empty.
    if (size === null && prefix === 'stderr--') return null
    return { file: full, size }
  }

  for (const [prefix, file] of ATTEMPT_DOCS) {
    const part = attemptPart(streamId, `${prefix}--`)
    if (!part) continue
    const dir = path.join(runDir, part.step, String(part.n))
    const full = path.join(dir, file)
    const size = realDir(base, dir) ? regularSize(base, full) : null
    return size === null ? null : { file: full, size }
  }
  for (const [prefix, file] of JUDGE_DOCS) {
    const n = judgeNumber(streamId, `${prefix}--`)
    if (n === null) continue
    const dir = path.join(runDir, 'judges', String(n))
    const full = path.join(dir, file)
    const size = realDir(base, dir) ? regularSize(base, full) : null
    return size === null ? null : { file: full, size }
  }

  const stem = cmdStem(streamId)
  if (stem !== null) {
    const full = path.join(runDir, 'commands', `${stem}.log`)
    const size = regularSize(base, full)
    return size === null ? null : { file: full, size }
  }

  for (const [prefix, file] of [['judge--', 'transcript.jsonl'], ['judge-stderr--', 'stderr.log']] as const) {
    const n = judgeNumber(streamId, prefix)
    if (n === null) continue
    const dir = path.join(runDir, 'judges', String(n))
    const full = path.join(dir, file)
    const size = realDir(base, dir) ? regularSize(base, full) : null
    return size === null ? null : { file: full, size }
  }

  return null
}

/** Every stream a run folder holds, in reading order: the outer harness, then steps, commands and judges. */
export function listLogStreams(runDir: string, runLive: boolean): LogStream[] {
  return [...resolveStreams(runDir, runLive).values()].map((v) => v.meta)
}

/**
 * How many bytes at the end of `buf[start, end)` begin an incomplete UTF-8 sequence: a capped read must not split a
 * character, or its last bytes decode to U+FFFD and the next poll starts mid-character.
 */
function incompleteTail(buf: Buffer, start: number, end: number): number {
  let k = 0
  while (k < end - start && (buf[end - 1 - k]! & 0xc0) === 0x80) k++
  const lead = end - k - 1
  if (lead < start) return 0
  const b = buf[lead]!
  const need = b >= 0xf0 && b <= 0xf7 ? 4 : b >= 0xe0 && b <= 0xef ? 3 : b >= 0xc0 && b <= 0xdf ? 2 : 0
  if (need === 0) return 0 // not a lead byte, so those continuation bytes are not a split character
  return k + 1 < need ? k + 1 : 0
}

/**
 * Reads a stream from `offset` (or its last 256 KB when no offset is given, starting at a whole line).
 * Null: no such stream, so an unknown or forged id never touches the disk.
 * `nextOffset` is always the end of the bytes actually returned, on a whole character.
 */
export function readLogChunk(
  runDir: string,
  streamId: string,
  opts: { offset?: number; maxBytes?: number } = {},
): LogChunk | null {
  const resolved = resolveOne(runDir, streamId)
  if (!resolved) return null
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES

  // Fallback for runs created before harness.log existed: synthesize lines from log.jsonl.
  if (streamId === 'harness' && resolved.size === null) {
    const synth = readLog(runDir).map((l) => formatRunEventLine(l).text).join('\n')
    const buf = Buffer.from(synth ? synth + '\n' : '', 'utf8')
    const start = opts.offset !== undefined ? Math.min(opts.offset, buf.length) : Math.max(0, buf.length - maxBytes)
    const slice = buf.subarray(start)
    return { id: streamId, offset: start, nextOffset: buf.length, size: buf.length, text: slice.toString('utf8'), truncated: opts.offset === undefined && start > 0 }
  }

  const size = resolved.size ?? 0
  if (size === 0) {
    return { id: streamId, offset: 0, nextOffset: 0, size: 0, text: '', truncated: false }
  }

  let start: number
  let truncated = false
  if (opts.offset === undefined) {
    if (size > maxBytes) { start = size - maxBytes; truncated = true }
    else start = 0
  } else {
    start = Math.min(opts.offset, size)
  }

  const toRead = Math.min(size - start, maxBytes)
  if (toRead <= 0) {
    return { id: streamId, offset: start, nextOffset: start, size, text: '', truncated: false }
  }

  const buf = Buffer.allocUnsafe(toRead)
  let bytesRead = 0
  try {
    // O_NOFOLLOW: if the file is swapped for a symlink after the lstat above, the open still refuses it.
    const fd = openSync(resolved.file, constants.O_RDONLY | constants.O_NOFOLLOW)
    try { bytesRead = readSync(fd, buf, 0, toRead, start) } finally { closeSync(fd) }
  } catch {
    return null // the file vanished or turned into a symlink between the check and the open
  }

  // A truncated first chunk starts mid-line, and maybe mid-character: skip to the first newline so the text begins whole.
  let from = 0
  if (truncated) {
    const nl = buf.subarray(0, bytesRead).indexOf(0x0a)
    if (nl >= 0) from = nl + 1
    else while (from < bytesRead && (buf[from]! & 0xc0) === 0x80) from++ // no newline: at least a character boundary
  }
  // A read that stops at the cap (or mid a multi-byte character its writer is still writing) must not split one:
  // the incomplete tail is left for the next poll, and `nextOffset` is the end of the bytes actually returned.
  const returned = bytesRead - incompleteTail(buf, from, bytesRead)
  return { id: streamId, offset: start + from, nextOffset: start + returned, size, text: buf.subarray(from, returned).toString('utf8'), truncated }
}
