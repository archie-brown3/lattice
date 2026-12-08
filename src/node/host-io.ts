// What every inner-harness host shares once its child is spawned: the harness's stderr on disk as it arrives,
// a capped tail for the failure, and chunk-decoded forwarding for a live view. Hosts differ in their flags,
// their event stream and their framing, not in this.
import type { ChildProcess } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { StringDecoder } from 'node:string_decoder'
import { finished } from 'node:stream/promises'

/** A chatty harness must not flood the run log, so the reported tail is capped; the file keeps everything. */
export const MAX_STDERR = 32_768

export type OutputStream = 'stdout' | 'stderr'
export type OutputSpec = { stderrFile?: string; onOutput?: (stream: OutputStream, chunk: string) => void }
/** What `settle` writes: the two outcome fields this captures. */
export type OutcomeTail = { exitCode?: number | null; stderr?: string }

export type Captured = {
  /** Stops the log and waits for it to flush. Safe to call more than once (both kill paths call it). */
  close: () => Promise<void>
  /** Records how the process ended: its exit code, and the trimmed stderr tail it printed, if any. */
  settle: (outcome: OutcomeTail, code: number | null) => void
}

const capped = (cur: string, chunk: string, max = MAX_STDERR) => {
  const next = cur + chunk
  return next.length > max ? next.slice(-max) : next
}

/**
 * Follows a session's output. stderr goes live to `stderrFile` and to `onOutput`, keeping a capped tail.
 * stdout is decoded by a decoder of our own, so the transcript pipe it also feeds stays untouched.
 * A pipe read can split a multi-byte character, so both decoders carry a partial character to the next chunk.
 */
export function captureStderr(child: ChildProcess, spec: OutputSpec): Captured {
  const file = spec.stderrFile ? createWriteStream(spec.stderrFile) : undefined
  // A log that cannot be written must never end the session; the tail still reaches the failure.
  file?.on('error', () => {})
  let stderr = ''
  let closed: Promise<void> | undefined

  // setEncoding makes Node's own decoder carry a character split across reads.
  child.stderr?.setEncoding('utf8')
  child.stderr?.on('data', (text: string) => {
    stderr = capped(stderr, text)
    file?.write(text)
    spec.onOutput?.('stderr', text)
  })

  // stdout is piped to the transcript as bytes, so decode it separately for the live view.
  const stdout = new StringDecoder('utf8')
  child.stdout?.on('data', (chunk: Buffer) => {
    const text = stdout.write(chunk)
    if (text) spec.onOutput?.('stdout', text)
  })
  child.stdout?.on('end', () => {
    const rest = stdout.end()
    if (rest) spec.onOutput?.('stdout', rest)
  })

  return {
    close: () => (closed ??= (async () => {
      if (!file) return
      file.end()
      await finished(file).catch(() => {})
    })()),
    settle: (outcome, code) => {
      outcome.exitCode = code
      const tail = stderr.trim()
      if (tail) outcome.stderr = tail
    },
  }
}
