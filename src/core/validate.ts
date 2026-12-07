import type { Block, Condition, Escalation, Join, Loop, MapBlock, Parallel, Routine } from './model.ts'
import { leaves, refsOf } from './conditions.ts'
import { walk } from './walk.ts'
import { shapeIssues } from './shape.ts'
import { callKey } from './ceiling.ts'

export type Issue = { level: 'error' | 'warning'; at: string; rule: string; message: string }

/**
 * One validator for every editor: the canvas, the CLI and agents get the same
 * errors in the same words. Errors block saving; warnings are the factory
 * principles speaking, and can be accepted.
 */
export function validate(r: Routine): Issue[] {
  // Data from outside the type system is checked first: a shape error stops here, so the rules below never see a malformed block.
  const shape = shapeIssues(r)
  if (shape.some((i) => i.level === 'error')) return shape
  const issues: Issue[] = [...shape]
  const err = (at: string, rule: string, message: string) => issues.push({ level: 'error', at, rule, message })
  const warn = (at: string, rule: string, message: string) => issues.push({ level: 'warning', at, rule, message })

  // Ids are unique, and a reference may only point at a step that runs earlier.
  const seen = new Set<string>()
  const before = new Map<string, Set<string>>()
  // Ids name folders in a run, so they may never climb out of it.
  const safe = (id: string) => /^[A-Za-z0-9][\w.-]*$/.test(id) && !id.includes('..')
  for (const { block } of walk(r.blocks)) {
    if (!safe(block.id)) err(block.id, 'id-format', `"${block.id}" must be letters, digits, '.', '_' or '-', start with a letter or digit, and hold no '..'`)
    if (seen.has(block.id)) err(block.id, 'unique-id', `"${block.id}" is used twice`)
    before.set(block.id, new Set(seen))
    seen.add(block.id)
  }
  /** Writers share one working tree, so two at once can collide. */
  const WRITERS = 'writers share one working tree and can collide; make all but one readonly, or set concurrency 1'
  const writes = (list: Block[]) => [...walk(list)].some((w) => w.block.kind === 'step' && w.block.run.kind === 'agent' && !w.block.run.readonly)

  // Where each block sits: the regions it is inside (a map body, a branch case) and the item names a map binds there.
  const where = new Map<string, { regions: string[]; names: string[] }>()
  const place = (list: Block[], regions: string[], names: string[]) => {
    for (const b of list) {
      where.set(b.id, { regions, names })
      if (b.kind === 'loop') place(b.body, regions, names)
      else if (b.kind === 'parallel') b.branches.forEach((l) => place(l, regions, names))
      else if (b.kind === 'map') place(b.body, [...regions, `map:${b.id}`], [...names, b.as])
      else if (b.kind === 'branch') {
        for (const [key, l] of Object.entries(b.cases)) place(l, [...regions, `case:${b.id}:${key}`], names)
        if (b.else) place(b.else, [...regions, `case:${b.id}:else`], names)
      }
    }
  }
  place(r.blocks, [], [])
  const inputs = r.inputs ?? []
  const resolves = (ref: string, at: string, inside: Block[] = []) => {
    const id = ref.split('.')[0]
    const from = where.get(at)
    if (inputs.includes(id) || from?.names.includes(id)) return
    // A loop's exit may read anything inside its own body, since it is checked after the body runs.
    const ok = before.get(at)?.has(id) || inside.some((b) => [...walk([b])].some((w) => w.block.id === id))
    if (!ok) return err(at, 'unknown-ref', `"${ref}" does not name a step that runs before this point`)
    // Reading into a region this block is not in: a map body has no single value, a branch case may not have run.
    const missing = where.get(id)?.regions.find((x) => !from?.regions.includes(x))
    if (missing?.startsWith('map:')) err(at, 'map-ref', `${ref} is inside map ${missing.slice(4)}; read ${missing.slice(4)}.results or ${missing.slice(4)}.result instead`)
    else if (missing) {
      const [, branch, ...key] = missing.split(':')
      warn(at, 'branch-ref', `${ref} is set only when case ${key.join(':')} of ${branch} runs`)
    }
  }

  // Typed in full, run in stages: what the runner cannot do yet is an error naming the phase it arrives in.
  const notYet = (at: string, what: string, phase: number) => err(at, 'not-yet', `${what} arrives in phase ${phase}`)
  const target = (at: string, to: Escalation['to']) => {
    if ('step' in to) notYet(at, 'escalating to an agent (with on-call steps)', 4)
    if ('routine' in to) err(at, 'not-yet', 'escalating to a routine arrives when a routine needs it')
  }
  const noApp = (at: string, c: Condition) => {
    if (leaves(c).some((x) => x.kind === 'judge' && x.inspects.includes('app'))) err(at, 'not-yet', 'a judge that inspects the app arrives when a routine needs it')
  }
  if (r.escalation) target(r.name, r.escalation.to)
  if (r.channels) notYet(r.name, 'message channels', 4)
  for (const { block: b } of walk(r.blocks)) {
    if (b.kind === 'branch' && typeof b.on === 'object') noApp(b.id, b.on)
    if ((b.kind === 'parallel' || b.kind === 'map') && typeof b.join === 'object') noApp(b.id, b.join.best)
    if (b.kind === 'gate' && typeof b.onFail === 'object') target(b.id, b.onFail.to)
    if (b.kind === 'gate') noApp(b.id, b.pass)
    if (b.kind === 'loop' && b.until) noApp(b.id, b.until)
    if (b.kind === 'step' && b.run.kind === 'agent' && b.run.workers) notYet(b.id, 'an orchestrator with workers', 4)
  }

  for (const { block } of walk(r.blocks)) {
    // A loop is walked before its body, so a step may read its loop's own feedback.
    if (block.kind === 'step') block.in?.forEach((ref) => resolves(ref, block.id))
    if (block.kind === 'gate') {
      refsOf(block.pass).forEach((ref) => resolves(ref, block.id))
      exitRules(block.pass, block.id, false)
    }
    if (block.kind === 'loop') loopRules(block)
    if (block.kind === 'branch') branchRules(block)
    if (block.kind === 'map') mapRules(block)
    if (block.kind === 'parallel') joinRules(block, block.branches)
    if (block.kind === 'call') callRules(block)
  }
  for (const name of inputs) {
    if (!safe(name) || seen.has(name)) err(r.name, 'input-name', `input "${name}" must be an id (letters, digits, '.', '_' or '-') that no block uses`)
  }

  function branchRules(b: Extract<Block, { kind: 'branch' }>) {
    if (typeof b.on === 'string') resolves(b.on, b.id)
    else refsOf(b.on).forEach((ref) => resolves(ref, b.id))
    const keys = Object.keys(b.cases)
    if (keys.length === 0 && !b.else) err(b.id, 'branch-cases', 'a branch needs at least one case or an else')
    if (typeof b.on === 'object') {
      const odd = keys.filter((k) => k !== 'pass' && k !== 'fail')
      if (odd.length) err(b.id, 'branch-cases', `a branch on a condition has cases pass and fail, not ${odd.map((k) => `"${k}"`).join(', ')}`)
    } else if (!b.else) warn(b.id, 'branch-else', 'a value no case lists fails the run; add else')
  }

  function mapRules(m: MapBlock) {
    resolves(m.over, m.id)
    if (!Number.isInteger(m.max) || m.max < 1) err(m.id, 'map-max', 'a map needs a hard max of at least 1 items')
    const c = m.concurrency
    if (c !== undefined && (!Number.isInteger(c) || c < 1 || (Number.isInteger(m.max) && c > m.max))) {
      err(m.id, 'map-concurrency', `concurrency must be a whole number from 1 to max (${m.max})`)
    }
    if (!safe(m.as) || seen.has(m.as) || inputs.includes(m.as) || m.as === 'candidate') {
      err(m.id, 'map-as', `"${m.as}" must be an id that no block, input or candidate uses`)
    }
    joinRules(m, [m.body])
    if ((c ?? 1) > 1 && writes(m.body)) warn(m.id, 'parallel-writers', WRITERS)
  }

  /** The join of a parallel or a map: a `best` condition reads `candidate`, and each candidate must end in a step with `out`. */
  function joinRules(b: Parallel | MapBlock, candidates: Block[][]) {
    if (b.kind === 'parallel' && candidates.filter(writes).length > 1) warn(b.id, 'parallel-writers', WRITERS)
    const join: Join | undefined = b.join
    if (typeof join !== 'object') return
    for (const leaf of leaves(join.best)) {
      const refs = leaf.kind === 'check' ? [leaf.ref] : leaf.kind === 'judge' ? (leaf.sees ?? []) : []
      for (const ref of refs) {
        if (ref.split('.')[0] === 'candidate') continue
        if (leaf.kind === 'check') err(b.id, 'join-best', `${ref} is not a candidate; a best condition reads candidate.<field>`)
        else resolves(ref, b.id)
      }
    }
    const last = (l: Block[]) => l[l.length - 1]
    if (candidates.some((l) => { const x = last(l); return x?.kind !== 'step' || !x.out?.length })) {
      err(b.id, 'join-best', 'each candidate must end in a step with out, so best has a result to rank')
    }
  }

  function callRules(c: Extract<Block, { kind: 'call' }>) {
    Object.values(c.with ?? {}).forEach((ref) => resolves(ref, c.id))
    if (!c.routine || c.routine.startsWith('/') || /^[A-Za-z]:/.test(c.routine) || callKey(c.routine).startsWith('..')) {
      err(c.id, 'call-routine', `"${c.routine}" must be a path inside the repo, such as .lattice/routines/x.ts`)
    }
  }

  function loopRules(l: Loop) {
    if (!l.until) err(l.id, 'loop-exit', 'a loop needs an `until`: the entity it is judged against')
    if (!Number.isInteger(l.limits?.iterations) || l.limits.iterations < 1) {
      err(l.id, 'loop-limit', 'a loop needs a hard iteration limit of at least 1')
    } else if (l.limits.iterations > 200) {
      warn(l.id, 'loop-limit', `${l.limits.iterations} iterations is a high cap; a stuck loop will spend all of it`)
    }
    if (l.checkAfter && ![...walk(l.body)].some((w) => w.block.id === l.checkAfter)) {
      err(l.id, 'check-after', `checkAfter "${l.checkAfter}" is not a step in this loop`)
    }
    if (!l.until) return
    refsOf(l.until).forEach((ref) => resolves(ref, l.id, l.body))

    const hasAgent = [...walk(l.body)].some((w) => w.block.kind === 'step' && w.block.run.kind === 'agent')
    exitRules(l.until, l.id, hasAgent)

    // Back pressure: an agent loop needs something deterministic the agent can act on before a person looks.
    const gates = [...walk(l.body)].flatMap((w) => (w.block.kind === 'gate' ? [w.block.pass] : []))
    const deterministic = [l.until, ...gates].some((c) => leaves(c).some((x) => x.kind === 'tests' || x.kind === 'check'))
    if (hasAgent && !deterministic) {
      warn(l.id, 'back-pressure', 'this loop has an agent but no test or check it can act on; add one so problems are fixed before review')
    }
    // `tests` reads files we can't see; the author lists them, or an agent could move the bar.
    if (!l.pin?.length && [l.until, ...gates].some((c) => leaves(c).some((x) => x.kind === 'tests'))) {
      warn(l.id, 'pin-tests', '`tests` reads files Lattice can\'t see; list them in `pin` so an agent can\'t change the bar')
    }
    const human = [l.until, ...gates].some((c) => leaves(c).some((x) => x.kind === 'approval'))
      || [...walk(l.body)].some((w) => w.block.kind === 'step' && w.block.run.kind === 'human')
    if (human && !l.backpressure) {
      warn(l.id, 'flow-control', 'a person is inside this loop; set backpressure so it stops while their reviews pile up')
    }
  }

  function exitRules(c: Condition, at: string, hasAgent: boolean) {
    const ls = leaves(c)
    if (ls.every((x) => x.kind === 'judge')) {
      warn(at, 'judge-only', 'an LLM judge is the only exit; pair it with a test, a check or an approval')
    }
    if (hasAgent && ls.every((x) => x.kind === 'iterations')) {
      warn(at, 'count-only', 'this loop stops on a count, not an outcome; its result is never verified')
    }
  }

  return issues
}

