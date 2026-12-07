// Editing a routine file: read the .json, apply an edit, refuse it if it adds an error, write it atomically.
// Editable routines are plain JSON (ADR 0002); a .ts routine runs and shows but is never edited here.

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname } from 'node:path'
import { introduced, tryEdit, type Edit } from '../core/edit.ts'
import type { Routine } from '../core/model.ts'
import { validate, type Issue } from '../core/validate.ts'

/** ok: the routine as written (or as it would have been) has no validator error; false when the edit never got as far as a result. */
export type EditOutcome = { written: boolean; ok: boolean; issues: Issue[]; introduced: Issue[]; error?: string }

const refuse = (error: string, issues: Issue[] = [], introduced: Issue[] = []): EditOutcome => ({ written: false, ok: false, issues, introduced, error })

/** The routine in an editable file, or why it can't be edited. */
function read(file: string): { routine: Routine } | { error: string } {
  if (!file.endsWith('.json')) return { error: `${file} is not a .json routine: graph runs and shows it, but edits only .json routines. Start one with graph new <name>.json` }
  if (!existsSync(file)) return { error: `${file} does not exist; start it with graph new ${basename(file)}` }
  let data: unknown
  try { data = JSON.parse(readFileSync(file, 'utf8')) } catch (e) {
    return { error: `${file} is not valid JSON (${(e as Error).message}); fix it by hand or start again with graph new` }
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    return { error: `${file} is not valid JSON for a routine (it must hold one object); fix it by hand or start again with graph new` }
  }
  return { routine: data as Routine }
}

/** Whether edits accept this file: a .json whose text parses to an object. */
export function editable(file: string): boolean {
  return 'routine' in read(file)
}

/** Whole file or nothing: a temp file in the same folder, renamed over the original. */
function write(file: string, routine: Routine): void {
  const tmp = `${file}.lattice-${process.pid}.tmp`
  try {
    writeFileSync(tmp, JSON.stringify(routine, null, 2) + '\n')
    renameSync(tmp, file)
  } catch (e) {
    rmSync(tmp, { force: true })
    throw e
  }
}

/** Reads the .json, edits, validates, writes atomically. Refuses (written: false, file untouched) when the file isn't an editable .json routine,
 *  the edit can't apply, or it introduces an error. force writes past introduced errors, but never past a 'shape' error. */
export function editFile(file: string, e: Edit, o: { force?: boolean } = {}): EditOutcome {
  const loaded = read(file)
  if ('error' in loaded) return refuse(loaded.error)
  let result: ReturnType<typeof tryEdit>
  try { result = tryEdit(loaded.routine, e) } catch (err) { return refuse((err as Error).message) }
  const { routine, issues, introduced } = result
  if (introduced.some((i) => i.rule === 'shape')) {
    return refuse(`the edit adds ${introduced.length} shape error(s) that --force cannot write; fix the block and try again`, issues, introduced)
  }
  if (introduced.length > 0 && !o.force) {
    return refuse(`the edit adds ${introduced.length} error(s); fix them in the same edit, or pass --force`, issues, introduced)
  }
  write(file, routine)
  return { written: true, ok: !issues.some((i) => i.level === 'error'), issues, introduced }
}

/** Canonical version hash of a routine's JSON, so whitespace-only reformats don't look like conflicts. */
export const versionOf = (routine: Routine): string => createHash('sha256').update(JSON.stringify(routine)).digest('hex')

/** Saves a whole routine to an editable .json file, checking base version and introduced errors. */
export function saveFile(
  file: string,
  routine: Routine,
  o: { base: string; undo?: boolean },
): EditOutcome & { conflict?: boolean; version?: string } {
  const loaded = read(file)
  if ('error' in loaded) return refuse(loaded.error)
  const current = versionOf(loaded.routine)
  if (o.base !== current) {
    return { ...refuse('This routine changed while you were editing. It has been reloaded.'), conflict: true, version: current }
  }
  const { issues, introduced: added } = introduced(loaded.routine, routine)
  if (added.some((i) => i.rule === 'shape') || issues.some((i) => i.rule === 'shape')) {
    return refuse('routine has a shape error and cannot be saved', issues, added)
  }
  if (added.length > 0 && !o.undo) {
    return refuse(added[0]!.message, issues, added)
  }
  write(file, routine)
  return { written: true, ok: !issues.some((i) => i.level === 'error'), issues, introduced: added, version: versionOf(routine) }
}

/** Writes { name, trigger: { kind: 'manual' }, blocks: [] }. Refuses when the file exists or doesn't end in .json. name defaults to the basename without .json. */
export function newFile(file: string, name?: string): EditOutcome {
  if (!file.endsWith('.json')) return refuse(`${file} must end in .json: routines you edit are .json files, such as graph new <name>.json`)
  if (existsSync(file)) return refuse(`${file} already exists; edit it with graph add, or pick another name`)
  const routine: Routine = { name: name ?? basename(file, '.json'), trigger: { kind: 'manual' }, blocks: [] }
  mkdirSync(dirname(file), { recursive: true })
  write(file, routine)
  const issues = validate(routine)
  return { written: true, ok: !issues.some((i) => i.level === 'error'), issues, introduced: [] }
}
