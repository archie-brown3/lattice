// Loading routine files and the routines they call. A routine is `.json` or `.ts` (ADR 0002); a call's path is
// relative to the project folder. `graph`, the app's `readRoutine` and `graph run` all load callees through here.
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Routine } from '../core/model.ts'
import { validate, type Issue } from '../core/validate.ts'
import { walk } from '../core/walk.ts'

export async function loadRoutine(file: string): Promise<Routine> {
  const full = path.resolve(file)
  if (full.endsWith('.json')) {
    const parsed = JSON.parse(readFileSync(full, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${file} must contain a JSON Routine object`)
    return parsed as Routine
  }
  const mod = await import(pathToFileURL(full).href)
  if (!mod.default || typeof mod.default !== 'object') throw new Error(`${file} has no default export: export default a Routine`)
  return mod.default
}

/**
 * Every routine reachable from `r` by `call`, keyed by `path.normalize(call.routine)` (what the executor and `ceiling` look up),
 * and what is wrong with them. `repo` is the project folder; `self` is `r`'s own call path, so a cycle back to it names it.
 * A missing, cyclic, mismatched or invalid callee is an Issue at the call's id, never a throw.
 */
export async function loadCalls(r: Routine, repo: string, self?: string): Promise<{ calls: Record<string, Routine>; issues: Issue[] }> {
  const calls: Record<string, Routine> = {}
  const issues: Issue[] = []
  const bad = (at: string, rule: string, message: string) => issues.push({ level: 'error', at, rule, message })
  const sound = (x: Routine) => !validate(x).some((i) => i.rule === 'shape')

  async function visit(x: Routine, stack: string[]) {
    if (!sound(x)) return // `validate` reports the shape; the blocks cannot be walked
    for (const { block: b } of walk(x.blocks)) {
      if (b.kind !== 'call' || !b.routine) continue
      const key = path.normalize(b.routine)
      const chain = [...stack, key]
      if (stack.includes(key)) { bad(b.id, 'call-cycle', `calls form a cycle: ${chain.join(' → ')}`); continue }

      let callee = calls[key]
      const first = callee === undefined
      if (first) {
        const rel = path.relative(repo, path.resolve(repo, b.routine))
        if (rel.startsWith('..') || path.isAbsolute(rel)) { bad(b.id, 'call-missing', `${b.routine} is outside the project`); continue }
        try { callee = await loadRoutine(path.resolve(repo, b.routine)) } catch (e) { bad(b.id, 'call-missing', `cannot load ${b.routine}: ${(e as Error).message}`); continue }
        calls[key] = callee
        for (const i of validate(callee)) if (i.level === 'error') bad(b.id, 'call-invalid', `${key}: ${i.rule} at ${i.at}: ${i.message}`)
      }
      const given = Object.keys(b.with ?? {})
      const takes = callee.inputs ?? []
      for (const k of given) if (!takes.includes(k)) bad(b.id, 'call-inputs', `${key} does not take "${k}"; its inputs are ${takes.length ? takes.join(', ') : 'none'}`)
      for (const k of takes) if (!given.includes(k)) bad(b.id, 'call-inputs', `${key} needs input "${k}", which this call does not pass in with`)
      if (first) await visit(callee, chain)
    }
  }
  await visit(r, self ? [path.normalize(self)] : [])
  return { calls, issues }
}
