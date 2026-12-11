import type { Block, Condition, Loop, MapBlock, Routine, Verdict } from './core/model.ts'
import type { Live } from './demo.ts'
import { leaves } from './core/conditions.ts'
import { find } from './core/walk.ts'

// Turns a routine (a tree of blocks) into what the canvas draws. Order inside a
// block is the edge, so edges are derived, never stored. Each loop gets an exit
// node as its last child: the conditions it is judged against. A parallel and a
// map end in a join node, the rule that settles their candidates. A branch fans
// out into its cases and they merge again: it has no frame.

export type GraphNode = { id: string; parent?: string; kind: 'trigger' | 'block' | 'exit' | 'join'; block?: Block; loop?: Loop }
export type GraphEdge = { source: string; target: string; label?: string }
export type Graph = { loops: Loop[]; maps: MapBlock[]; nodes: GraphNode[]; edges: GraphEdge[]; order: string[]; parentOf: Record<string, string | undefined> }

/** Money is always dollars and cents: "$0.40", never "$0.4". */
export const money = (usd: number) => `$${usd.toFixed(2)}`

/** A loop's header: where it is, and how it ended once its exit held or gave out. */
export function roundLabel(n: number | undefined, of: number, outcome?: string): string {
  if (!n) return `up to ${of} rounds`
  const word = outcome === 'done' ? 'Done' : outcome === 'limit' ? 'Hit limit' : undefined
  return `${word ? word + ' · ' : ''}round ${n} of ${of}`
}

/** What a loop's "N pinned" means. The count includes the run's snapshot, which no glob names. */
export const pinHelp = (globs?: string[]) => ({
  text: "Files the agent can't change without stopping the loop",
  globs: globs ?? [],
  always: "Always: the run's copy of the routine and its roles",
})

/** The condition a block is judged by, if it has one. */
export const conditionOf = (b: Block): Condition | undefined =>
  b.kind === 'gate' ? b.pass : b.kind === 'loop' ? b.until : b.kind === 'branch' ? (typeof b.on === 'string' ? undefined : b.on)
  : (b.kind === 'parallel' || b.kind === 'map') && typeof b.join === 'object' ? b.join.best : undefined

/** The model judges' verdicts inside a verdict: itself, or the judges of an `all` or `any`. */
const judged = (v: Verdict): Verdict[] => (v.children ? v.children.flatMap(judged) : v.authority === 'llm' ? [v] : [])

/** "inspected files"; "inspects files" when the judge had nothing to look at, from what it is set to inspect. */
export function inspected(v: Verdict, c?: Condition): string | undefined {
  const seen = v.inspects ?? judged(v).flatMap((j) => j.inspects ?? [])
  if (seen.length) return `inspected ${[...new Set(seen)].join(', ')}`
  const set = c && judged(v).length ? leaves(c).flatMap((l) => (l.kind === 'judge' ? l.inspects : [])) : []
  return set.length ? `inspects ${[...new Set(set)].join(', ')}` : undefined
}

/** What a canvas node says about a judge's verdict. Nothing for a verdict no judge had a part in. */
export function judgeText(v?: Verdict, c?: Condition): string | undefined {
  const judges = v ? judged(v) : []
  const seen = v && judges.length ? inspected(v, c) : undefined
  return seen ? `Judge ${judges.every((j) => j.pass) ? 'passed' : 'failed'} · ${seen}` : undefined
}

/** Why a block failed or hit a limit, in the log's words without the runner's "Error: step x attempt 1:". */
export function failureReason(live: Live, id: string): string | undefined {
  const state = live.states[id]
  if (state !== 'failed' && state !== 'limit') return undefined
  return live.exits[id]?.reason.replace(/^(\w*Error: )?(step \S+ attempt \d+: )?/, '')
}

/** The block id that owns a canvas node: `<loop>:exit` -> `<loop>`, `<id>:join` -> `<id>`, else the id itself if it's a block. */
export const blockIdForNode = (r: Routine, id?: string): string | undefined => {
  if (!id) return undefined
  const base = id.replace(/:(exit|join)$/, '')
  return find(r, base) ? base : undefined
}

/** The block a key press on a focused canvas node opens: Enter or Space, as a click would. */
export const keyOpens = (r: Routine, key: string, id?: string) => ((key === 'Enter' || key === ' ') ? blockIdForNode(r, id) : undefined)

/**
 * The way a node is entered and left: the routine flows down; a frame's steps run across; a frame inside a frame
 * flows down again.
 */
export function flow(g: Graph, id: string): 'DOWN' | 'RIGHT' {
  let depth = 0
  for (let p = g.parentOf[id]; p !== undefined; p = g.parentOf[p]) depth++
  return depth % 2 === 0 ? 'DOWN' : 'RIGHT'
}

export const exitId = (loopId: string) => `${loopId}:exit`
export const joinId = (id: string) => `${id}:join`

/** Where a call node's child run opens: inside the project and environment on screen when the page is in one, else by run id. */
export function callHref(search: string, run: string): string {
  const q = new URLSearchParams(search)
  const project = q.get('project')
  const env = q.get('env')
  // The child runs on the same server as its parent: without the env the shell would look for it on this machine.
  const keep = env && env !== 'local' ? `env=${encodeURIComponent(env)}&` : ''
  return project ? `?${keep}project=${encodeURIComponent(project)}&view=runs&run=${encodeURIComponent(run)}` : `?${keep}run=${encodeURIComponent(run)}`
}

export function toGraph(r: Routine): Graph {
  const loops: Loop[] = []
  const maps: MapBlock[] = []
  const nodes: GraphNode[] = [{ id: 'trigger', kind: 'trigger' }]
  const edges: GraphEdge[] = []
  const order: string[] = ['trigger']
  const parentOf: Record<string, string | undefined> = {}

  const edge = (source: string, target: string, label?: string) => {
    if (!edges.some((e) => e.source === source && e.target === target)) edges.push({ source, target, label })
  }
  // The label on an edge is what the target reads from the source, if anything.
  const label = (source: string, target?: Block) => {
    const id = source.replace(/:join$/, '')
    const ref = target?.kind === 'step' ? target.in?.find((r) => r.split('.')[0] === id) : undefined
    return ref?.split('.').slice(1).join('.') || undefined
  }
  const node = (id: string, n: Omit<GraphNode, 'id'>) => { order.push(id); nodes.push({ id, ...n }) }

  /** Lays the blocks out after the `entry` ids and returns the ids the next block follows. `first` labels the edges into the first block. */
  const seq = (blocks: Block[], parent: string | undefined, entry: string[] = [], first?: string): string[] => {
    let prev = entry
    blocks.forEach((b, i) => {
      parentOf[b.id] = parent
      for (const p of prev) edge(p, b.id, i === 0 && first ? first : label(p, b))
      prev = block(b, parent)
    })
    return prev
  }

  /** Draws one block and returns its tails. */
  const block = (b: Block, parent: string | undefined): string[] => {
    switch (b.kind) {
      case 'loop': {
        loops.push(b)
        order.push(b.id)
        const tails = seq(b.body, b.id)
        const exit = exitId(b.id)
        parentOf[exit] = b.id
        node(exit, { parent: b.id, kind: 'exit', loop: b })
        for (const t of tails) edge(t, exit)
        return [b.id]
      }
      case 'map': {
        maps.push(b)
        order.push(b.id)
        const tails = seq(b.body, b.id)
        parentOf[joinId(b.id)] = b.id
        node(joinId(b.id), { parent: b.id, kind: 'join', block: b })
        for (const t of tails) edge(t, joinId(b.id))
        return [b.id]
      }
      case 'parallel': {
        node(b.id, { parent, kind: 'block', block: b })
        parentOf[joinId(b.id)] = parent
        node(joinId(b.id), { parent, kind: 'join', block: b })
        for (const br of b.branches) for (const t of seq(br, parent, [b.id])) edge(t, joinId(b.id))
        if (b.branches.some((br) => br.length === 0)) edge(b.id, joinId(b.id))
        return [joinId(b.id)]
      }
      case 'branch': {
        node(b.id, { parent, kind: 'block', block: b })
        const tails = new Set<string>()
        const cases = Object.entries(b.cases)
        for (const [key, blocks] of b.else ? [...cases, ['else', b.else] as const] : cases) for (const t of seq(blocks, parent, [b.id], key)) tails.add(t)
        // Nothing to do on a path (an empty case, no else, or a condition without its pass or fail case): the branch itself carries on.
        const skips = b.else ? false : typeof b.on === 'string' || !(Object.hasOwn(b.cases, 'pass') && Object.hasOwn(b.cases, 'fail'))
        if (skips) tails.add(b.id)
        return [...tails]
      }
      default:
        node(b.id, { parent, kind: 'block', block: b })
        return [b.id]
    }
  }
  seq(r.blocks, undefined, ['trigger'])
  return { loops, maps, nodes, edges, order, parentOf }
}
