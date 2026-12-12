import { HARNESSES } from './model.ts'
import type { Issue } from './validate.ts'

/** The known keys per kind. Later phases that add a stored field add it here, or `graph show` warns `unknown-field`. */
export const FIELDS: Record<string, string[]> = {
  routine: ['name', 'inputs', 'trigger', 'global', 'channels', 'escalation', 'blocks'],
  step: ['id', 'title', 'kind', 'run', 'in', 'out'],
  loop: ['id', 'title', 'kind', 'body', 'until', 'checkAfter', 'limits', 'onLimit', 'pin', 'backpressure'],
  gate: ['id', 'title', 'kind', 'pass', 'onFail'],
  parallel: ['id', 'title', 'kind', 'branches', 'join'],
  branch: ['id', 'title', 'kind', 'on', 'cases', 'else'],
  map: ['id', 'title', 'kind', 'over', 'as', 'body', 'max', 'concurrency', 'join'],
  call: ['id', 'title', 'kind', 'routine', 'with'],
  'run.agent': ['kind', 'role', 'prompt', 'harness', 'host', 'model', 'effort', 'context', 'session', 'budget', 'settings', 'readonly', 'workers'],
  'run.command': ['kind', 'command'],
  'run.human': ['kind', 'who', 'ask'],
  'condition.tests': ['kind', 'command', 'label'],
  'condition.check': ['kind', 'ref', 'op', 'value', 'label'],
  'condition.judge': ['kind', 'criteria', 'inspects', 'sees', 'threshold', 'role', 'model', 'label'],
  'condition.iterations': ['kind', 'n', 'label'],
  'condition.approval': ['kind', 'who', 'label'],
  'condition.all': ['kind', 'of', 'label'],
  'condition.any': ['kind', 'of', 'label'],
}

const TRIGGERS = ['manual', 'cron', 'event']
const BLOCKS = ['step', 'loop', 'gate', 'parallel', 'branch', 'map', 'call']
const RUNS = ['agent', 'command', 'human']
const CONDITIONS = ['tests', 'check', 'judge', 'iterations', 'approval', 'all', 'any']
const OPS = ['==', '!=', '<', '<=', '>', '>=']

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const isStr = (v: unknown): v is string => typeof v === 'string'
const isStrs = (v: unknown) => Array.isArray(v) && v.every(isStr)
const isArrs = (v: unknown) => Array.isArray(v) && v.every(Array.isArray)

/**
 * Structural problems in routine data that came from outside the type system (JSON from an agent, a hand edit).
 * Errors use rule 'shape'; unknown keys are warnings with rule 'unknown-field'. Never throws.
 *
 * Only what `validate` would crash on is required; scalar ranges stay with the existing rules.
 */
export function shapeIssues(r: unknown): Issue[] {
  const issues: Issue[] = []
  const add = (level: Issue['level'], rule: string, at: string, message: string): false => (issues.push({ level, at, rule, message }), false)

  /** Warns about every key of `o` that `FIELDS[kind]` does not list. */
  function unknownKeys(o: Record<string, unknown>, kind: string, at: string, who: string) {
    for (const k of Object.keys(o)) {
      if (o[k] !== undefined && !FIELDS[kind].includes(k)) add('warning', 'unknown-field', at, `${who}: unknown field "${k}"; known fields are ${FIELDS[kind].join(', ')}`)
    }
  }

  function condition(c: unknown, at: string, who: string, path: string) {
    const bad = (field: string, want: string) => add('error', 'shape', at, `${who}: ${path}.${field} must be ${want}`)
    if (!isObj(c)) return add('error', 'shape', at, `${who}: ${path} must be a condition object`)
    if (!isStr(c.kind) || !CONDITIONS.includes(c.kind)) return bad('kind', `one of ${CONDITIONS.join(', ')}`)
    const need = (field: string, ok: boolean, want: string) => ok || bad(field, want)
    switch (c.kind) {
      case 'tests': need('command', isStr(c.command), 'a string'); break
      case 'check':
        need('ref', isStr(c.ref), 'a string')
        need('op', OPS.includes(c.op as string), `one of ${OPS.join(', ')}`)
        need('value', ['number', 'string', 'boolean'].includes(typeof c.value), 'a number, string or boolean')
        break
      case 'judge':
        need('criteria', isStrs(c.criteria), 'an array of strings')
        need('inspects', isStrs(c.inspects), 'an array of strings')
        need('sees', c.sees === undefined || isStrs(c.sees), 'an array of strings')
        break
      case 'iterations': need('n', typeof c.n === 'number', 'a number'); break
      case 'approval': need('who', isStr(c.who), 'a string'); break
      default:
        if (!need('of', Array.isArray(c.of), 'an array of conditions')) return
        ;(c.of as unknown[]).forEach((x, i) => condition(x, at, who, `${path}.of.${i}`))
    }
    unknownKeys(c, `condition.${c.kind}`, at, who)
  }

  /** A join is 'all', 'any', 'first' or { best: condition }. */
  function join(j: unknown, at: string, who: string) {
    if (j === undefined || (isStr(j) && ['all', 'any', 'first'].includes(j))) return
    if (isObj(j) && 'best' in j) return condition(j.best, at, who, 'join.best')
    add('error', 'shape', at, `${who}: join must be 'all', 'any', 'first' or { best: condition }`)
  }

  function blocks(list: unknown, from: string, parent: string) {
    if (!Array.isArray(list)) return add('error', 'shape', parent, `${parent}: ${from} must be an array of blocks`)
    list.forEach((b, i) => block(b, `${from}.${i}`))
  }

  function block(b: unknown, path: string) {
    const id = isObj(b) && isStr(b.id) && b.id !== '' ? b.id : undefined
    const at = id ?? path
    if (!isObj(b)) return add('error', 'shape', at, `${path} must be a block object`)
    const kind = isStr(b.kind) ? b.kind : ''
    const who = `${BLOCKS.includes(kind) ? kind : 'block'} "${at}"`
    const bad = (field: string, want: string) => add('error', 'shape', at, `${who}: ${field} must be ${want}`)
    if (!BLOCKS.includes(kind)) return bad('kind', `one of ${BLOCKS.join(', ')}`)
    if (!id) bad('id', 'a non-empty string')
    const need = (field: string, ok: boolean, want: string) => ok || bad(field, want)

    switch (b.kind) {
      case 'step': run(b.run, at, who); need('in', b.in === undefined || isStrs(b.in), 'an array of strings'); need('out', b.out === undefined || isStrs(b.out), 'an array of strings'); break
      case 'loop':
        if (need('body', Array.isArray(b.body), 'an array of blocks')) blocks(b.body, `${path}.body`, at)
        if (b.until !== undefined) condition(b.until, at, who, 'until')
        need('limits', b.limits === undefined || isObj(b.limits), 'an object')
        break
      case 'gate': condition(b.pass, at, who, 'pass'); break
      case 'parallel':
        if (need('branches', isArrs(b.branches), 'an array of arrays of blocks')) (b.branches as unknown[][]).forEach((l, i) => blocks(l, `${path}.branches.${i}`, at))
        join(b.join, at, who)
        break
      case 'branch':
        if (isObj(b.on)) condition(b.on, at, who, 'on')
        else need('on', isStr(b.on), 'a condition or a string')
        if (need('cases', isObj(b.cases) && Object.values(b.cases).every(Array.isArray), 'an object of arrays of blocks')) {
          for (const [k, l] of Object.entries(b.cases as object)) blocks(l, `${path}.cases.${k}`, at)
        }
        if (need('else', b.else === undefined || Array.isArray(b.else), 'an array of blocks') && b.else) blocks(b.else, `${path}.else`, at)
        break
      case 'map':
        need('over', isStr(b.over), 'a string')
        need('as', isStr(b.as), 'a string')
        if (need('body', Array.isArray(b.body), 'an array of blocks')) blocks(b.body, `${path}.body`, at)
        join(b.join, at, who)
        break
      default:
        need('routine', isStr(b.routine), 'a string')
        need('with', b.with === undefined || (isObj(b.with) && Object.values(b.with).every(isStr)), 'an object of strings')
    }
    unknownKeys(b, kind, at, who)
  }

  function run(x: unknown, at: string, who: string) {
    const bad = (field: string, want: string) => add('error', 'shape', at, `${who}: run.${field} must be ${want}`)
    if (!isObj(x)) return add('error', 'shape', at, `${who}: run must be an object`)
    if (!isStr(x.kind) || !RUNS.includes(x.kind)) return bad('kind', `one of ${RUNS.join(', ')}`)
    const need = (field: string) => isStr(x[field]) || bad(field, 'a string')
    if (x.kind === 'agent') {
      need('role')
      if (x.host !== undefined && x.host !== 'headless' && x.host !== 'herdr') bad('host', 'headless or herdr')
      if (x.harness !== undefined && (!isStr(x.harness) || !(HARNESSES as readonly string[]).includes(x.harness))) {
        bad('harness', `one of ${HARNESSES.join(', ')}`)
      }
    } else if (x.kind === 'command') need('command')
    else { need('who'); need('ask') }
    unknownKeys(x, `run.${x.kind}`, at, who)
  }

  if (!isObj(r)) return [{ level: 'error', at: 'routine', rule: 'shape', message: 'routine must be an object' }]
  const at = isStr(r.name) && r.name ? r.name : 'routine'
  const bad = (field: string, want: string) => add('error', 'shape', at, `routine: ${field} must be ${want}`)
  if (!isStr(r.name) || !r.name) bad('name', 'a non-empty string')
  if (!isObj(r.trigger) || !TRIGGERS.includes(r.trigger.kind as string)) bad('trigger.kind', `one of ${TRIGGERS.join(', ')}`)
  if (r.inputs !== undefined && !isStrs(r.inputs)) bad('inputs', 'an array of strings')
  if (Array.isArray(r.blocks)) blocks(r.blocks, 'blocks', at)
  else bad('blocks', 'an array of blocks')
  unknownKeys(r, 'routine', at, 'routine')
  return issues
}
