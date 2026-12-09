// Client-side edit hook: runs pure `tryEdit` first, then PUTs through a queue, with one-level Undo.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { RoutineDetail } from '../api-types.ts'
import { tryEdit, type Edit, type Place } from '../core/edit.ts'
import type { Routine } from '../core/model.ts'
import { asPaletteKind, makeBlock, type PaletteKind } from './blocks.ts'
import { forEnv } from './client.ts'
import { createCommits, type Base, type Built } from './commit.ts'

export type Editor = {
  editable: boolean
  roles: string[]
  saving: boolean
  error?: string
  canUndo: boolean
  addBlock: (kind: PaletteKind, at?: Place) => Promise<string | undefined>
  setField: (target: string, path: string, value: unknown) => Promise<boolean>
  removeBlock: (id: string) => Promise<boolean>
  undo: () => Promise<void>
  /** Puts a snapshot back over the file, as Undo does. */
  revert: (before: Routine) => Promise<boolean>
  /** Resolves once every save already asked for has landed. */
  settled: () => Promise<void>
  clearError: () => void
}

/** A conflict the server reports means someone else wrote the file: reload, and say so in the bar. */
const isOutsideChange = (message: string) => /changed while you were editing|prompt bar/i.test(message)

export function useEditor(
  project: string,
  file: string,
  detail: RoutineDetail | undefined,
  onDetail: (next: RoutineDetail) => void,
  onReload: () => void,
  env?: string,
): Editor {
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()
  const [prev, setPrev] = useState<Base>()
  // Undo is offered only while the file is still what the last edit left: a reload or the prompt bar ends it.
  const activePrev = prev && detail?.version === prev.version ? prev : undefined
  const pending = useRef(0)
  // The parent's newest answer, read when a job runs rather than when the click was made.
  const latest = useRef(detail)

  const commits = useMemo(
    () => createCommits((version, routine, o) => forEnv(env).saveRoutine(project, file, { base: version, routine, undo: o.undo })),
    [env, file, project],
  )

  // The queue's base follows the newest confirmed version: a save, a reload, or the prompt bar rewriting the file.
  useEffect(() => {
    latest.current = detail
    commits.setBase(detail?.editable && detail.version && detail.routine ? { version: detail.version, routine: detail.routine } : undefined)
  }, [commits, detail])

  /** Queues one save, keeping the bar busy until the queue is empty. */
  const apply = useCallback(async <T>(build: (routine: Routine, base: Base) => Built<T>, opts: { undo?: boolean } = {}) => {
    pending.current += 1
    setSaving(true)
    setError(undefined)
    try {
      const res = await commits.apply(build, opts)
      if (res.detail) onDetail(res.detail)
      if (res.ok && res.after && !opts.undo) setPrev({ version: res.after.version, routine: res.before!.routine })
      if (res.ok && opts.undo) setPrev(undefined)
      if (!res.ok && res.error) {
        setError(res.error)
        if (isOutsideChange(res.error)) onReload()
      }
      return res
    } finally {
      pending.current -= 1
      if (pending.current === 0) setSaving(false)
    }
  }, [commits, onDetail, onReload])

  const runEdit = useCallback((e: Edit) => apply((routine) => {
    let res: ReturnType<typeof tryEdit>
    try { res = tryEdit(routine, e) } catch (err) { return { error: (err as Error).message } }
    if (res.introduced.length > 0) return { error: res.introduced[0]!.message }
    return { routine: res.routine }
  }), [apply])

  const addBlock = useCallback(async (kind: PaletteKind, at: Place = {}): Promise<string | undefined> => {
    // Every drop lands here, and a drop carries whatever was dragged: text from elsewhere is not a block, so nothing is added.
    const wanted = asPaletteKind(kind)
    if (!wanted) return undefined
    let made: string | undefined
    // The id has to come from the routine the save will start from, so the block is built inside the job.
    const res = await apply((routine) => {
      const block = makeBlock(wanted, routine, latest.current?.roles?.[0] ?? 'builder')
      made = block.id
      const edit = tryEdit(routine, { op: 'add', block, at })
      if (edit.introduced.length > 0) return { error: edit.introduced[0]!.message }
      return { routine: edit.routine }
    })
    return res.ok ? made : undefined
  }, [apply])

  const setField = useCallback((target: string, path: string, value: unknown) =>
    runEdit({ op: 'set', target, path, value }).then((res) => res.ok), [runEdit])

  const removeBlock = useCallback((id: string) => runEdit({ op: 'rm', id }).then((res) => res.ok), [runEdit])

  const undo = useCallback(async () => {
    if (!activePrev) return
    await apply(() => ({ routine: activePrev.routine }), { undo: true })
  }, [activePrev, apply])

  const revert = useCallback((before: Routine) => apply(() => ({ routine: before }), { undo: true }).then((res) => res.ok), [apply])
  const settled = useCallback(() => commits.settled(), [commits])

  return {
    editable: Boolean(detail?.editable && detail?.routine && detail?.version),
    roles: detail?.roles ?? ['builder', 'writer', 'judge'],
    saving,
    error,
    canUndo: Boolean(activePrev),
    addBlock,
    setField,
    removeBlock,
    undo,
    revert,
    settled,
    clearError: () => setError(undefined),
  }
}
