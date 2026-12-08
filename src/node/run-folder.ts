import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Routine } from '../core/model.ts'
import type { RunEvent } from '../core/run.ts'

/** One line of `log.jsonl`: the run log's unit, numbered from 0. */
export type LogLine = { seq: number; at: string; event: RunEvent }

export type RunFolder = {
  id: string
  dir: string
  /** `<dir>/harness.log`: what the outer harness saw, streamed live and readable while the run works. */
  harnessLog: string
  /** The only way a line reaches `log.jsonl`. The runner is its sole caller. */
  append: (e: RunEvent) => void
  /** Appends one line to `harness.log`. One writer per line, so a live tail can follow it. */
  appendHarnessLog: (line: string) => void
  /** `<dir>/<step>/<n>/`, created. Throws on a step id that would leave the run folder. */
  attemptDir: (step: string, n: number) => string
  /** A command's own log under `<dir>/commands/`: its stream id and the file behind it. */
  commandLog: (id: string, n: number) => { stream: string; file: string }
}

const SAFE_ID = /^[A-Za-z0-9][\w.-]*$/

/** Creates `<root>/<id>/` with `routine.json`, the snapshot a run is checked against. `root` is `<repo>/.lattice/runs`. */
export function createRun(root: string, routine: Routine): RunFolder {
  mkdirSync(root, { recursive: true })
  let id: string
  let dir: string
  // A non-recursive mkdir is the uniqueness check: two runs in one millisecond retry with new random bytes.
  for (;;) {
    id = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomBytes(2).toString('hex')}`
    dir = path.join(root, id)
    try { mkdirSync(dir); break } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e }
  }
  writeFileSync(path.join(dir, 'routine.json'), JSON.stringify(routine, null, 2))

  const log = path.join(dir, 'log.jsonl')
  const harnessLog = path.join(dir, 'harness.log')
  const commandDir = path.join(dir, 'commands')
  let seq = 0
  return {
    id,
    dir,
    harnessLog,
    append: (event) => {
      const line: LogLine = { seq: seq++, at: new Date().toISOString(), event }
      appendFileSync(log, JSON.stringify(line) + '\n')
    },
    appendHarnessLog: (line) => {
      appendFileSync(harnessLog, line.endsWith('\n') ? line : line + '\n')
    },
    attemptDir: (step, n) => {
      if (!SAFE_ID.test(step) || step.includes('..')) throw new Error(`step id "${step}" is not a safe folder name`)
      const d = path.join(dir, step, String(n))
      mkdirSync(d, { recursive: true })
      return d
    },
    commandLog: (rawId, n) => {
      // Bounded: an unlabelled `tests` check is slugged from its whole command, and a long one would hit ENAMETOOLONG.
      const slug = rawId.replace(/[^A-Za-z0-9_.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'cmd'
      const name = `${n}-${slug}`
      mkdirSync(commandDir, { recursive: true })
      return { stream: `cmd--${name}`, file: path.join(commandDir, `${name}.log`) }
    },
  }
}

/** Reads a run's log in order. A torn line, from a crash mid-write, is skipped. A run with no log yet reads as empty. */
export function readLog(dir: string): LogLine[] {
  const file = path.join(dir, 'log.jsonl')
  if (!existsSync(file)) return []
  const lines: LogLine[] = []
  for (const text of readFileSync(file, 'utf8').split('\n')) {
    if (!text) continue
    try { lines.push(JSON.parse(text) as LogLine) } catch { /* torn line */ }
  }
  return lines
}
