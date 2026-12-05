import type { Block, Loop, Routine } from './core/model.ts'

// Turns a routine (a tree of blocks) into what the canvas draws. Order inside a
// block is the edge, so edges are derived, never stored. Each loop gets an exit
// node as its last child: the conditions it is judged against.

export type GraphNode = { id: string; parent?: string; kind: 'trigger' | 'block' | 'exit'; block?: Block; loop?: Loop }
export type GraphEdge = { source: string; target: string; label?: string }
export type Graph = { loops: Loop[]; nodes: GraphNode[]; edges: GraphEdge[]; order: string[]; parentOf: Record<string, string | undefined> }

export const exitId = (loopId: string) => `${loopId}:exit`

export function toGraph(r: Routine): Graph {
  const loops: Loop[] = []
  const nodes: GraphNode[] = [{ id: 'trigger', kind: 'trigger' }]
  const edges: GraphEdge[] = []
  const order: string[] = ['trigger']
  const parentOf: Record<string, string | undefined> = {}

  // The label on an edge is what the target reads from the source, if anything.
  const label = (source: string, target?: Block) => {
    const ref = target?.kind === 'step' ? target.in?.find((r) => r.split('.')[0] === source) : undefined
    return ref?.split('.').slice(1).join('.') || undefined
  }

  const seq = (blocks: Block[], parent: string | undefined, entry?: string) => {
    let prev = entry
    for (const b of blocks) {
      order.push(b.id)
      parentOf[b.id] = parent
      if (b.kind === 'loop') {
        loops.push(b)
        seq(b.body, b.id)
        const exit = exitId(b.id)
        order.push(exit)
        parentOf[exit] = b.id
        nodes.push({ id: exit, parent: b.id, kind: 'exit', loop: b })
        const last = b.body.at(-1)
        if (last) edges.push({ source: last.id, target: exit })
      } else {
        nodes.push({ id: b.id, parent, kind: 'block', block: b })
      }
      if (prev) edges.push({ source: prev, target: b.id, label: label(prev, b) })
      prev = b.id
    }
  }
  seq(r.blocks, undefined, 'trigger')
  return { loops, nodes, edges, order, parentOf }
}
