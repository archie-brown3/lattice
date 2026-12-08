// Client-side edit hook: runs pure `tryEdit` first, then PUTs through the base version, with one-level Undo.
import { useCallback, useState } from 'react'
import type { RoutineDetail } from '../api-types.ts'
import { tryEdit, type Edit, type Place } from '../core/edit.ts'
import type { Routine } from '../core/model.ts'
import { makeBlock, type PaletteKind } from './blocks.ts'
import { forEnv } from './client.ts'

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
  clearError: () => void
}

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
  const [prev, setPrev] = useState<{ version: string; routine: Routine }>()
  const activePrev = prev && detail?.version === prev.version ? prev : undefined

  const commit = useCallback(async (next: Routine, opts: { undo?: boolean } = {}): Promise<boolean> => {
    if (!detail?.routine || !detail.version || !detail.editable) return false
    const before = detail.routine
    setSaving(true)
    setError(undefined)
    try {
      const saved = await forEnv(env).saveRoutine(project, file, { base: detail.version, routine: next, undo: opts.undo })
      onDetail(saved)
      setPrev(opts.undo || !saved.version ? undefined : { version: saved.version, routine: before })
      return true
    } catch (e) {
      const msg = (e as Error).message
      setError(msg)
      if (/changed while you were editing|prompt bar/i.test(msg)) onReload()
      return false
    } finally {
      setSaving(false)
    }
  }, [detail, env, file, onDetail, onReload, project])

  const runEdit = useCallback(async (e: Edit): Promise<boolean> => {
    if (!detail?.routine) return false
    let res: ReturnType<typeof tryEdit>
    try { res = tryEdit(detail.routine, e) } catch (err) { setError((err as Error).message); return false }
    if (res.introduced.length > 0) { setError(res.introduced[0]!.message); return false }
    return commit(res.routine)
  }, [commit, detail])

  const addBlock = useCallback(async (kind: PaletteKind, at: Place = {}): Promise<string | undefined> => {
    if (!detail?.routine) return undefined
    const role = detail.roles?.[0] ?? 'builder'
    const block = makeBlock(kind, detail.routine, role)
    const ok = await runEdit({ op: 'add', block, at })
    return ok ? block.id : undefined
  }, [detail, runEdit])

  const setField = useCallback((target: string, path: string, value: unknown) =>
    runEdit({ op: 'set', target, path, value }), [runEdit])

  const removeBlock = useCallback((id: string) => runEdit({ op: 'rm', id }), [runEdit])

  const undo = useCallback(async () => {
    if (!activePrev) return
    await commit(activePrev.routine, { undo: true })
  }, [activePrev, commit])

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
    clearError: () => setError(undefined),
  }
}
