// Edit operations on a routine: pure, so the CLI and the canvas can share them.
// `apply` changes the data and nothing else. It does not check ids are unique,
// references resolve or the block is well formed: `validate` does that.

import type { Block, Routine } from './model.ts'
import { validate, type Issue } from './validate.ts'

/** Where a new block goes. At most one of in, after and before; none means the end of the routine's blocks. */
export type Place = { in?: string; branch?: number; case?: string; after?: string; before?: string }
/** The routine itself, for `set`. Ids must start with a letter or digit, so this can't clash with one. */
export const ROUTINE = '@routine'
export type Edit =
  | { op: 'add'; block: Block; at?: Place }
  | { op: 'wrap'; ids: string[]; into: Block } // into: a loop or parallel without body/branches
  | { op: 'set'; target: string; path: string; value?: unknown } // value undefined: delete the field
  | { op: 'rm'; id: string }

/** Returns a changed copy; never mutates r. Throws Error with a message that names the next step. */
export function apply(r: Routine, e: Edit): Routine {
  const out = structuredClone(r)
  if (e.op === 'add') add(out, e.block, e.at ?? {})
  else if (e.op === 'wrap') wrap(out, e.ids, e.into)
  else if (e.op === 'set') set(out, e.target, e.path, e.value)
  else if (e.op === 'rm') rm(out, e.id)
  else throw new Error(`unknown edit "${(e as { op: string }).op}"; use add, wrap, set or rm`)
  return out
}

/** Errors present in `after` and not in `before`, matched on rule, at and message. */
export function introduced(before: Routine, after: Routine): { issues: Issue[]; introduced: Issue[] } {
  const key = (i: Issue) => JSON.stringify([i.rule, i.at, i.message])
  const had = new Set(validate(before).filter((i) => i.level === 'error').map(key))
  const issues = validate(after)
  return { issues, introduced: issues.filter((i) => i.level === 'error' && !had.has(key(i))) }
}

/** apply, then validate. introduced: errors present after the edit and not before, matched on rule, at and message. Throws what apply throws. */
export function tryEdit(r: Routine, e: Edit): { routine: Routine; issues: Issue[]; introduced: Issue[] } {
  const routine = apply(r, e)
  return { routine, ...introduced(r, routine) }
}

/** Every list of blocks a block holds: loop and map body, parallel branches, branch cases and else. */
function childLists(b: Block): Block[][] {
  if (b.kind === 'loop' || b.kind === 'map') return [b.body]
  if (b.kind === 'parallel') return b.branches
  if (b.kind === 'branch') return [...Object.values(b.cases), ...(b.else ? [b.else] : [])]
  return []
}

/** Where a block sits: its list, its index, and the block that owns the list (none at the root). */
function locate(r: Routine, id: string): { list: Block[]; index: number; owner?: Block } {
  const search = (list: Block[], owner?: Block): { list: Block[]; index: number; owner?: Block } | undefined => {
    for (const [index, b] of list.entries()) {
      if (b.id === id) return { list, index, owner }
      for (const child of childLists(b)) {
        const hit = search(child, b)
        if (hit) return hit
      }
    }
  }
  const hit = search(r.blocks)
  if (!hit) throw new Error(`no block "${id}"; run graph show <file> to list ids`)
  return hit
}

function checkBlock(block: unknown): asserts block is Block {
  const b = block as Record<string, unknown> | null
  if (typeof b !== 'object' || b === null || Array.isArray(b) || typeof b.kind !== 'string' || typeof b.id !== 'string') {
    throw new Error('the block must be a JSON object with a kind and an id')
  }
}

function add(r: Routine, block: Block, at: Place): void {
  checkBlock(block)
  if ([at.in, at.after, at.before].filter((x) => x !== undefined).length > 1) throw new Error('use one of --in, --after and --before')
  const b = structuredClone(block)
  if (at.in !== undefined) {
    const { list, index } = locate(r, at.in)
    const host = list[index]
    if (host.kind === 'parallel') {
      if (at.case !== undefined) throw new Error(`"${host.id}" is a parallel; --case is only for a branch`)
      const n = at.branch
      if (n === undefined || !Number.isInteger(n) || n < 0 || n > host.branches.length) {
        throw new Error(`"${host.id}" is a parallel: add --branch <0..${host.branches.length}>, where ${host.branches.length} makes a new branch`)
      }
      if (n === host.branches.length) host.branches.push([b])
      else host.branches[n].push(b)
    } else if (host.kind === 'branch') {
      const key = at.case
      if (at.branch !== undefined) throw new Error(`"${host.id}" is a branch; use --case <name>, not --branch`)
      if (key === undefined) throw new Error(`"${host.id}" is a branch: add --case <name>, or --case else for its else list`)
      if (key === 'else') (host.else ??= []).push(b)
      else {
        if (UNSAFE.includes(key)) throw new Error(`"${key}" is not a case name`)
        if (!Object.hasOwn(host.cases, key)) host.cases[key] = []
        host.cases[key].push(b)
      }
    } else if (at.branch !== undefined) throw new Error(`"${host.id}" is a ${host.kind}; --branch is only for a parallel`)
    else if (at.case !== undefined) throw new Error(`"${host.id}" is a ${host.kind}; --case is only for a branch`)
    else if (host.kind === 'loop' || host.kind === 'map') host.body.push(b)
    else throw new Error(`"${host.id}" is a ${host.kind}; only loop, map, parallel and branch hold blocks`)
    return
  }
  if (at.branch !== undefined) throw new Error('--branch requires --in <id>; --branch is only for a parallel')
  if (at.case !== undefined) throw new Error('--case requires --in <id>; --case is only for a branch')
  const sibling = at.after ?? at.before
  if (sibling === undefined) r.blocks.push(b)
  else {
    const { list, index } = locate(r, sibling)
    list.splice(at.after !== undefined ? index + 1 : index, 0, b)
  }
}

function wrap(r: Routine, ids: string[], into: Block): void {
  checkBlock(into)
  if (into.kind !== 'loop' && into.kind !== 'parallel') throw new Error('only a loop or a parallel can wrap blocks')
  if ('body' in (into as object) || 'branches' in (into as object)) throw new Error('leave out body and branches: wrap fills them with the blocks it wraps')
  const hits = [...new Set(ids)].map((id) => ({ id, ...locate(r, id) }))
  if (hits.length === 0) throw new Error('name at least one block to wrap: graph wrap <file> <id,id,...> <block-json>')
  const { list } = hits[0]
  const apart = (a: string, b: string) => new Error(`"${a}" and "${b}" are not side by side in the same list; wrap only neighbours`)
  const other = hits.find((h) => h.list !== list)
  if (other) throw apart(hits[0].id, other.id)
  const sorted = hits.sort((a, b) => a.index - b.index)
  for (let i = 1; i < sorted.length; i++) if (sorted[i].index !== sorted[i - 1].index + 1) throw apart(sorted[i - 1].id, sorted[i].id)
  const blocks = list.splice(sorted[0].index, sorted.length)
  const w = structuredClone(into)
  if (w.kind === 'loop') w.body = blocks
  else if (w.kind === 'parallel') w.branches = blocks.map((b) => [b])
  list.splice(sorted[0].index, 0, w)
}

/** The first path segment of these is structure, which only add, wrap and rm change. */
const STRUCTURE = ['kind', 'body', 'branches', 'cases', 'else']
/** Never walked: reaching these would write to Object.prototype. */
const UNSAFE = ['__proto__', 'constructor', 'prototype']

function set(r: Routine, target: string, path: string, value: unknown): void {
  const keys = path.split('.')
  if (keys.some((k) => k === '' || UNSAFE.includes(k))) throw new Error(`"${path}" is not a path; give dotted field names such as run.budget.usd`)
  if ((target === ROUTINE ? ['blocks'] : STRUCTURE).includes(keys[0])) throw new Error(`"${path}" changes structure; use graph add, wrap or rm`)
  const found = target === ROUTINE ? undefined : locate(r, target)
  let cur: Record<string, unknown> | unknown[] = found ? found.list[found.index] : r
  const next = (o: Record<string, unknown> | unknown[], key: string): unknown => {
    if (Array.isArray(o)) {
      if (!/^\d+$/.test(key)) throw new Error(`"${key}" in "${path}" is not an index of a list; use a number`)
      if (value !== undefined && Number(key) > o.length) {
        throw new Error(`"${key}" in "${path}" is past the end of the list (length ${o.length})`)
      }
    }
    return Object.hasOwn(o, key) ? (o as Record<string, unknown>)[key] : undefined
  }
  for (const key of keys.slice(0, -1)) {
    let child = next(cur, key)
    if (child === undefined) {
      if (value === undefined) return // nothing to delete
      child = Array.isArray(cur) ? (cur[Number(key)] = {}) : (cur[key] = {})
    }
    if (typeof child !== 'object' || child === null) throw new Error(`"${key}" in "${path}" is not an object`)
    cur = child as Record<string, unknown> | unknown[]
  }
  const last = keys[keys.length - 1]
  next(cur, last) // refuses a non-index or out-of-bounds key on a list
  if (value !== undefined) {
    if (Array.isArray(cur)) cur[Number(last)] = structuredClone(value)
    else cur[last] = structuredClone(value)
  } else if (Array.isArray(cur)) cur.splice(Number(last), 1)
  else delete cur[last]
}

function rm(r: Routine, id: string): void {
  const { list, index, owner } = locate(r, id)
  list.splice(index, 1)
  if (list.length === 0 && owner?.kind === 'parallel') owner.branches.splice(owner.branches.indexOf(list), 1)
}
