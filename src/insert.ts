import type { Block, Routine } from './core/model.ts'
import type { Place } from './core/edit.ts'
import { exitId, flow, joinId, type Graph } from './graph.ts'

// Where the canvas offers to add a block: the "+" points. Positions are the
// centre of each button, in canvas coordinates.

export type Rect = { x: number; y: number; width: number; height: number }
export type InsertPoint = { id: string; place: Place; x: number; y: number; label: string }

const cx = (r: Rect) => r.x + r.width / 2
const cy = (r: Rect) => r.y + r.height / 2
const name = (b: Block) => b.title ?? b.id

/** The lists of blocks a block holds, and whether they are a branch's cases. */
function lists(b: Block): { list: Block[]; frame?: boolean; cases?: boolean }[] {
  if (b.kind === 'loop' || b.kind === 'map') return [{ list: b.body, frame: true }]
  if (b.kind === 'parallel') return b.branches.map((list) => ({ list }))
  if (b.kind === 'branch') return [...Object.values(b.cases), ...(b.else ? [b.else] : [])].map((list) => ({ list, cases: true }))
  return []
}

/** `rects` holds the absolute position and size of each node by id. A node without one yet gets no point. */
export function insertPoints(routine: Routine, graph: Graph, rects: Record<string, Rect>): InsertPoint[] {
  const out: InsertPoint[] = []

  /** The far edges of everything a block draws: a parallel ends at its join, a branch at its longest case. */
  const far = (b: Block): { right: number; bottom: number } => {
    const own = [rects[b.id], b.kind === 'parallel' ? rects[joinId(b.id)] : undefined].filter((r) => r !== undefined)
    // A frame already holds its body; a parallel's and a branch's blocks are its siblings on the canvas.
    const inner = b.kind === 'parallel' || b.kind === 'branch' ? lists(b).flatMap((l) => l.list.map(far)) : []
    return {
      right: Math.max(...own.map((r) => r.x + r.width), ...inner.map((e) => e.right)),
      bottom: Math.max(...own.map((r) => r.y + r.height), ...inner.map((e) => e.bottom)),
    }
  }

  const down = (id: string) => flow(graph, id) === 'DOWN'

  /** A point `gap` past the end of `z`, along its list's flow. */
  const after = (z: Block, gap: number) => {
    const r = rects[z.id]
    if (!r) return
    const at = down(z.id) ? { x: cx(r), y: far(z).bottom + gap } : { x: far(z).right + gap, y: cy(r) }
    out.push({ id: `after:${z.id}`, place: { after: z.id }, ...at, label: `Add a block after ${name(z)}` })
  }

  const walk = (list: Block[], frame: boolean) => {
    list.forEach((b, i) => {
      const r = rects[b.id]
      if (r) {
        const previous = list[i - 1]
        // The point after a case sits just past it, so the one before the next block moves out of its way.
        const crowded = previous?.kind === 'branch' && lists(previous).some((l) => l.list.length > 0)
        const gap = crowded ? 14 : down(b.id) ? 24 : frame && i === 0 ? 10 : 36
        const at = down(b.id) ? { x: cx(r), y: r.y - gap } : { x: r.x - gap, y: cy(r) }
        out.push({ id: `before:${b.id}`, place: { before: b.id }, ...at, label: `Add a block before ${name(b)}` })
      }
      for (const inner of lists(b)) {
        walk(inner.list, !!inner.frame)
        const z = inner.list.at(-1)
        if (inner.cases) { if (z) after(z, 12) }
        else if (z) after(z, down(z.id) ? 24 : 36)
        else if (inner.frame) {
          const end = rects[b.kind === 'loop' ? exitId(b.id) : joinId(b.id)]
          if (end) out.push({ id: `in:${b.id}`, place: { in: b.id }, x: end.x - 10, y: cy(end), label: `Add a block to ${name(b)}` })
        }
      }
    })
  }
  walk(routine.blocks, false)

  const top = graph.order.filter((id) => graph.parentOf[id] === undefined).flatMap((id) => rects[id] ?? [])
  const z = routine.blocks.at(-1)
  const anchor = rects[z?.id ?? 'trigger']
  if (anchor) {
    const x = cx(anchor)
    let y = Math.max(...top.map((r) => r.y + r.height)) + 24
    // A branch that ends the routine: a case's point can sit right above this one.
    for (const p of out) if (Math.abs(p.x - x) < 20 && p.y < y && y - p.y < 22) y = p.y + 22
    out.push(z
      ? { id: `after:${z.id}`, place: { after: z.id }, x, y, label: `Add a block after ${name(z)}` }
      : { id: 'end', place: {}, x, y, label: `Add a block to ${routine.name}` })
  }
  return out
}

/** The keys of a branch's empty cases (`else` included): they have no canvas point, so their chip carries the "+". */
export const emptyCases = (b: Block): string[] => b.kind !== 'branch' ? []
  : [...Object.entries(b.cases), ...(b.else ? [['else', b.else] as const] : [])].flatMap(([key, list]) => (list.length ? [] : [key]))

/** The "+" that stands for `place` (a loop's or map's end, after a block, or the end): where "/" opens the menu. */
export function pointFor(routine: Routine, points: InsertPoint[], place: Place): InsertPoint | undefined {
  const at = (id: string) => points.find((p) => p.id === id)
  const find = (list: Block[], id: string): { list: Block[]; i: number } | undefined => {
    for (const [i, b] of list.entries()) {
      if (b.id === id) return { list, i }
      for (const inner of lists(b)) {
        const found = find(inner.list, id)
        if (found) return found
      }
    }
  }
  let found: InsertPoint | undefined
  if (place.in) {
    const host = find(routine.blocks, place.in)
    const b = host?.list[host.i]
    const z = b && lists(b)[0]?.list.at(-1)
    found = at(z ? `after:${z.id}` : `in:${place.in}`)
  } else if (place.after) {
    const here = find(routine.blocks, place.after)
    // A block that is not last has no point after it; the one before its neighbour inserts in the same place.
    found = at(`after:${place.after}`) ?? at(`before:${here?.list[here.i + 1]?.id}`)
  }
  return found ?? points.at(-1)
}
