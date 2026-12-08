// Allowlisted log stream discovery and byte-offset tail reader for a run folder.
// Never constructs a file path directly from user input: streamId must exist in resolveStreams(runDir).
import { closeSync, existsSync, openSync, readdirSync, readSync, statSync } from 'node:fs'
import path from 'node:path'
import type { LogChunk, LogStream } from '../api-types.ts'
import { formatRunEventLine } from '../core/log-format.ts'
import { readLog } from './run-folder.ts'

const SAFE = /^[A-Za-z0-9][\w.-]*$/
const DEFAULT_MAX_BYTES = 256 * 1024
const RESERVED_DIRS = new Set(['roles', 'judges', 'commands'])

type Resolved = { meta: LogStream; file: string }

function fileSize(file: string): number {
  try { return statSync(file).size } catch { return 0 }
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

function resolveStreams(runDir: string, runLive: boolean): Map<string, Resolved> {
  const map = new Map<string, Resolved>()
  const finished = finishedAttempts(runDir, runLive)

  const harnessFile = path.join(runDir, 'harness.log')
  map.set('harness', {
    meta: { id: 'harness', label: 'Outer harness', kind: 'harness', size: fileSize(harnessFile), live: runLive },
    file: harnessFile,
  })

  if (!existsSync(runDir)) return map
  for (const entry of readdirSync(runDir).sort()) {
    if (!SAFE.test(entry) || RESERVED_DIRS.has(entry)) continue
    const stepDir = path.join(runDir, entry)
    if (!statSync(stepDir).isDirectory()) continue
    for (const num of readdirSync(stepDir).sort((a, b) => Number(a) - Number(b))) {
      if (!/^\d+$/.test(num)) continue
      const attemptDir = path.join(stepDir, num)
      if (!statSync(attemptDir).isDirectory()) continue
      const n = Number(num)
      // An attempt the log has no `attempt` event for is still running: its transcript and stderr keep growing.
      const isLive = runLive && !finished.has(`${entry}/${n}`)
      const transcript = path.join(attemptDir, 'transcript.jsonl')
      if (existsSync(transcript) || isLive) {
        const id = `agent--${entry}--${n}`
        map.set(id, {
          meta: { id, label: `${entry} #${n}`, kind: 'agent', step: entry, attempt: n, size: fileSize(transcript), live: isLive },
          file: transcript,
        })
      }
      const stderr = path.join(attemptDir, 'stderr.log')
      if (existsSync(stderr)) {
        const size = fileSize(stderr)
        const id = `stderr--${entry}--${n}`
        map.set(id, {
          meta: { id, label: `${entry} #${n} (stderr)`, kind: 'stderr', step: entry, attempt: n, size, live: isLive, error: size > 0 },
          file: stderr,
        })
      }
    }
  }

  const cmdDir = path.join(runDir, 'commands')
  if (existsSync(cmdDir)) {
    for (const f of readdirSync(cmdDir).filter((x) => x.endsWith('.log') && SAFE.test(x)).sort()) {
      const stem = f.slice(0, -4)
      const id = `cmd--${stem}`
      const full = path.join(cmdDir, f)
      map.set(id, {
        meta: { id, label: stem, kind: 'command', size: fileSize(full), live: false },
        file: full,
      })
    }
  }

  const judgesDir = path.join(runDir, 'judges')
  if (existsSync(judgesDir)) {
    for (const num of readdirSync(judgesDir).sort((a, b) => Number(a) - Number(b))) {
      if (!/^\d+$/.test(num)) continue
      const jdir = path.join(judgesDir, num)
      const n = Number(num)
      const transcript = path.join(jdir, 'transcript.jsonl')
      if (existsSync(transcript)) {
        const id = `judge--${n}`
        map.set(id, { meta: { id, label: `judge #${n}`, kind: 'judge', attempt: n, size: fileSize(transcript), live: false }, file: transcript })
      }
      const stderr = path.join(jdir, 'stderr.log')
      if (existsSync(stderr)) {
        const size = fileSize(stderr)
        const id = `judge-stderr--${n}`
        map.set(id, { meta: { id, label: `judge #${n} (stderr)`, kind: 'stderr', attempt: n, size, live: false, error: size > 0 }, file: stderr })
      }
    }
  }

  return map
}

/** Every stream a run folder holds, in reading order: the outer harness, then steps, commands and judges. */
export function listLogStreams(runDir: string, runLive: boolean): LogStream[] {
  return [...resolveStreams(runDir, runLive).values()].map((v) => v.meta)
}

/**
 * Reads a stream from `offset` (or its last 256 KB when no offset is given, starting at a whole line).
 * Null: no such stream, so an unknown or forged id never touches the disk.
 */
export function readLogChunk(
  runDir: string,
  streamId: string,
  opts: { offset?: number; maxBytes?: number } = {},
): LogChunk | null {
  const resolved = resolveStreams(runDir, true).get(streamId)
  if (!resolved) return null
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES

  // Fallback for runs created before harness.log existed: synthesize lines from log.jsonl.
  if (streamId === 'harness' && !existsSync(resolved.file)) {
    const synth = readLog(runDir).map((l) => formatRunEventLine(l).text).join('\n')
    const buf = Buffer.from(synth ? synth + '\n' : '', 'utf8')
    const start = opts.offset !== undefined ? Math.min(opts.offset, buf.length) : Math.max(0, buf.length - maxBytes)
    const slice = buf.subarray(start)
    return { id: streamId, offset: start, nextOffset: buf.length, size: buf.length, text: slice.toString('utf8'), truncated: opts.offset === undefined && start > 0 }
  }

  if (!existsSync(resolved.file)) {
    return { id: streamId, offset: 0, nextOffset: 0, size: 0, text: '', truncated: false }
  }

  const size = fileSize(resolved.file)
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
  const fd = openSync(resolved.file, 'r')
  let bytesRead = 0
  try { bytesRead = readSync(fd, buf, 0, toRead, start) } finally { closeSync(fd) }

  let text = buf.subarray(0, bytesRead).toString('utf8')
  let effectiveStart = start
  // A truncated first chunk starts mid-line, and maybe mid-character: skip to the first newline so the text begins whole.
  if (truncated) {
    const nl = text.indexOf('\n')
    if (nl >= 0) {
      effectiveStart += Buffer.byteLength(text.slice(0, nl + 1), 'utf8')
      text = text.slice(nl + 1)
    }
  }
  return { id: streamId, offset: effectiveStart, nextOffset: start + bytesRead, size, text, truncated }
}
