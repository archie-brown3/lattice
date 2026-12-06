import { useEffect, useReducer } from 'react'
import { fresh, reduce, type Action, type Live } from './demo.ts'
import type { Routine } from './core/model.ts'
import type { RunEvent } from './core/run.ts'

// The canvas on a real run: it only reads the run's files (.gw/runs/<id>/) and
// turns the run log into the same actions the demo drives the canvas with.

/** One line of log.jsonl. Same shape as `LogLine` in node/run-folder.ts, restated here so the canvas bundle never imports the I/O shell. */
export type LogLine = { seq: number; at: string; event: RunEvent }

/** The run folder as the dev server serves it: the legacy `?run=` route. */
export const legacyBase = (runId: string) => `/.gw/runs/${encodeURIComponent(runId)}/`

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

/** Log lines after `after`, as the demo's actions. The run's own `end` line finishes it. */
export function toActions(lines: LogLine[], after: number): Action[] {
  return lines.filter((l) => l.seq > after).map((l) => l.event)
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
