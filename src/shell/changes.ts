// What one edit of a routine did, block by block: the prompt bar's "Changed: …" line and the canvas marks.
import type { Block, Routine } from '../core/model.ts'

export type Mark = { id: string; title: string }
/** `settings` is a change to the routine outside its blocks: its name, trigger, global layer, channels and the like. */
export type Changes = { added: Mark[]; changed: Mark[]; removed: Mark[]; settings: boolean }

type Placed = { block: Block; where: string }

/** The lists a block holds its children in, each under a name that tells them apart. */
function lists(b: Block): [string, Block[]][] {
  if (b.kind === 'loop' || b.kind === 'map') return [['body', b.body]]
  if (b.kind === 'parallel') return b.branches.map((list, i) => [`branch ${i}`, list])
  if (b.kind === 'branch') return [...Object.entries(b.cases).map(([k, list]): [string, Block[]] => [`case ${k}`, list]), ...(b.else ? [['else', b.else] as [string, Block[]]] : [])]
  return []
}

/** Every block by id, with the list it sits in. Lists are keyed by owner and name. */
function place(blocks: Block[], where = '', into = new Map<string, Placed>()) {
  for (const block of blocks) {
    into.set(block.id, { block, where })
    for (const [name, list] of lists(block)) place(list, `${block.id}/${name}`, into)
  }
  return into
}

/** A block without its children, which are compared on their own; how many branches and which cases it has stay. */
const own = (b: Block) => ({ ...b, body: undefined, else: undefined, branches: undefined, cases: undefined, slots: lists(b).map(([name]) => name) })

/** Equal as data: key order and keys set to undefined do not count. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false
  const x = a as Record<string, unknown>
  const y = b as Record<string, unknown>
  return Object.keys({ ...x, ...y }).every((k) => same(x[k], y[k]))
}

/** The longest run of ids both orders share, in order: whatever is outside it is what moved. */
function unmoved(a: string[], b: string[]): Set<string> {
  const best: string[][][] = Array.from({ length: a.length + 1 }, () => Array.from({ length: b.length + 1 }, () => []))
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      const [down, right] = [best[i + 1]![j]!, best[i]![j + 1]!]
      best[i]![j] = a[i] === b[j] ? [a[i]!, ...best[i + 1]![j + 1]!] : down.length >= right.length ? down : right
    }
  }
  return new Set(best[0]![0])
}

export function changes(before: Routine, after: Routine): Changes {
  const was = place(before.blocks)
  const is = place(after.blocks)
  const mark = ({ block }: Placed): Mark => ({ id: block.id, title: block.title ?? block.id })

  // The blocks that stayed in the same list, and which of those kept their order there.
  const stayed = (id: string) => was.get(id)?.where === is.get(id)?.where
  const lanes = new Set([...is.values()].map((p) => p.where))
  const kept = new Set([...lanes].flatMap((lane) => {
    const order = (m: Map<string, Placed>) => [...m].filter(([id, p]) => p.where === lane && was.has(id) && is.has(id) && stayed(id)).map(([id]) => id)
    return [...unmoved(order(was), order(is))]
  }))

  return {
    added: [...is].filter(([id]) => !was.has(id)).map(([, p]) => mark(p)),
    changed: [...is].filter(([id, p]) => was.has(id) && (!kept.has(id) || !same(own(was.get(id)!.block), own(p.block)))).map(([, p]) => mark(p)),
    removed: [...was].filter(([id]) => !is.has(id)).map(([, p]) => mark(p)),
    settings: !same({ ...before, blocks: undefined }, { ...after, blocks: undefined }),
  }
}

/** "Changed: added review · changed fix · removed old", or '' when nothing did. */
export function changedLine(c: Changes): string {
  const parts = [
    ...c.added.map((m) => `added ${m.title}`),
    ...c.changed.map((m) => `changed ${m.title}`),
    ...c.removed.map((m) => `removed ${m.title}`),
    ...(c.settings ? ['routine settings'] : []),
  ]
  return parts.length > 0 ? `Changed: ${parts.join(' · ')}` : ''
}
