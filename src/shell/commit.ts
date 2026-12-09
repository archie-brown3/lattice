// The editor's write path: one PUT at a time, each starting from the version the one before it saved.
import type { RoutineDetail } from '../api-types.ts'
import type { Routine } from '../core/model.ts'

export type Base = { version: string; routine: Routine }
export type Save = (base: string, routine: Routine, opts: { undo?: boolean }) => Promise<RoutineDetail>
/** What building an edit produced: the routine to save, or why it cannot be. `value` is handed back to the caller. */
export type Built<T> = { routine?: Routine; error?: string; value?: T }
export type Applied<T> = { ok: boolean; error?: string; value?: T; before?: Base; after?: Base; detail?: RoutineDetail }

/** Runs jobs one after another in the order they were asked for; a failed job does not stall the ones behind it. */
export function createQueue() {
  let tail: Promise<unknown> = Promise.resolve()
  return <T>(job: () => Promise<T>): Promise<T> => {
    const run = tail.then(job, job)
    tail = run.then(() => undefined, () => undefined)
    return run
  }
}

/**
 * The editor's write side. Two quick edits — a field saved on blur, then Remove — used to race: each PUT carried the
 * version from the render that asked for it, so the second was refused as an outside change and its edit was lost.
 * Here every job starts from the newest base, the one the previous save returned, so both land in order.
 */
export function createCommits(save: Save) {
  const queue = createQueue()
  let base: Base | undefined
  return {
    /** The newest version the server has confirmed, or undefined while the routine cannot be edited. */
    setBase(next: Base | undefined) { base = next },
    current: () => base,
    settled: () => queue(async () => {}),
    /** Queues one save. `build` sees the newest routine, so it can name a block or judge what the edit would introduce. */
    apply<T>(build: (routine: Routine, base: Base) => Built<T>, opts: { undo?: boolean } = {}): Promise<Applied<T>> {
      return queue(async () => {
        const before = base
        if (!before) return { ok: false }
        const built = build(before.routine, before)
        if (!built.routine || built.error) return { ok: false, error: built.error ?? 'That edit produced nothing to save.', value: built.value, before }
        try {
          const saved = await save(before.version, built.routine, opts)
          base = saved.version ? { version: saved.version, routine: saved.routine ?? built.routine } : undefined
          return { ok: true, value: built.value, before, after: base, detail: saved }
        } catch (e) {
          return { ok: false, error: (e as Error).message, value: built.value, before }
        }
      })
    },
  }
}
