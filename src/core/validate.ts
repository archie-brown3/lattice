import type { Block, Condition, Escalation, Loop, Routine } from './model.ts'
import { leaves, refsOf } from './conditions.ts'
import { walk } from './walk.ts'
import { shapeIssues } from './shape.ts'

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
  const resolves = (ref: string, at: string, inside: Block[] = []) => {
    const id = ref.split('.')[0]
    // A loop's exit may read anything inside its own body, since it is checked after the body runs.
    const ok = before.get(at)?.has(id) || inside.some((b) => [...walk([b])].some((w) => w.block.id === id))
    if (!ok) err(at, 'unknown-ref', `"${ref}" does not name a step that runs before this point`)
  }

  // Typed in full, run in stages: what the runner cannot do yet is an error naming the phase it arrives in.
  const notYet = (at: string, what: string, phase: number) => err(at, 'not-yet', `${what} arrives in phase ${phase}`)
  const target = (at: string, to: Escalation['to']) => {
    if ('step' in to) notYet(at, 'escalating to an agent (with on-call steps)', 4)
    if ('routine' in to) notYet(at, 'escalating to a routine (with call)', 6)
  }
  const noApp = (at: string, c: Condition) => {
    if (leaves(c).some((x) => x.kind === 'judge' && x.inspects.includes('app'))) err(at, 'not-yet', 'a judge that inspects the app arrives when a routine needs it')
  }
  if (r.escalation) target(r.name, r.escalation.to)
  if (r.channels) notYet(r.name, 'message channels', 4)
  for (const { block: b } of walk(r.blocks)) {
    if (b.kind === 'branch' || b.kind === 'map' || b.kind === 'call') notYet(b.id, `a ${b.kind} block`, 6)
    if (b.kind === 'parallel' && b.join && b.join !== 'all') notYet(b.id, "a join other than 'all'", 6)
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
      warn(l.id, 'pin-tests', '`tests` reads files Graph Wizard can\'t see; list them in `pin` so an agent can\'t change the bar')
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

