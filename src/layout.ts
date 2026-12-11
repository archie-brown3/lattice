import ELK, { type ElkNode, type ElkExtendedEdge } from 'elkjs/lib/elk.bundled.js'
import { flow, type Graph } from './graph.ts'

const elk = new ELK()
export const LOOP_HEADER = 76
/** A map's header is only a title and its item count. */
export const MAP_HEADER = 48

const container = (g: Graph, id: string) => g.parentOf[id] ?? 'root'

/** Loops and maps are frames that hold their blocks; everything else is a card. */
const framed = (g: Graph, id: string) => g.loops.some((l) => l.id === id) || g.maps.some((m) => m.id === id)

const chain = (g: Graph, id: string) => { const c = [id]; while (c[0] !== 'root') c.unshift(container(g, c[0])); return c }

/** The way a container lays out its children. */
const direction = (g: Graph, id: string) => (id === 'root' ? 'DOWN' : flow(g, id) === 'DOWN' ? 'RIGHT' : 'DOWN')

/** The deepest container holding both ends, and the children of it that contain them. */
function common(g: Graph, s: string, t: string) {
  const a = chain(g, s), b = chain(g, t)
  let i = 0
  while (a[i + 1] !== undefined && a[i + 1] === b[i + 1]) i++
  return { box: a[i], from: a[i + 1], to: b[i + 1] }
}

/** The container an edge lives in decides which sides it leaves and enters by. */
export const edgeAxis = (g: Graph, s: string, t: string) => direction(g, common(g, s, t).box)

/** Lays the graph out from measured node sizes; each frame (loop or map) grows exactly as much as its contents need. */
export async function layout(g: Graph, sizes: Record<string, { width: number; height: number }>) {
  const local: Record<string, ElkExtendedEdge[]> = {}
  for (const { source, target } of g.edges) {
    const { box, from, to } = common(g, source, target)
    ;(local[box] ??= []).push({ id: `${source}-${target}`, sources: [from], targets: [to] })
  }
  // A case's name sits on its edge: in a frame, where the edge runs across, the gap has to be wide enough for it.
  const across = (id: string) => Math.max(72, ...g.edges.map((e) => (e.label && common(g, e.source, e.target).box === id ? e.label.length * 7 + 28 : 0)))
  const opts = (id: string, padded: boolean) => ({
    'elk.algorithm': 'layered',
    'elk.direction': direction(g, id),
    'elk.layered.spacing.nodeNodeBetweenLayers': direction(g, id) === 'RIGHT' ? String(across(id)) : '48',
    'elk.spacing.nodeNode': '24',
    'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
    // Pull each node toward its sources, so the first blocks of a branch's cases line up in one row.
    'elk.layered.layering.strategy': 'LONGEST_PATH_SOURCE',
    'elk.alignment': 'CENTER',
    ...(padded ? { 'elk.padding': `[top=${g.maps.some((m) => m.id === id) ? MAP_HEADER : LOOP_HEADER},left=20,bottom=20,right=20]` } : {}),
  })
  const build = (id: string): ElkNode[] => g.order.filter((n) => container(g, n) === id).map((n) =>
    framed(g, n)
      ? { id: n, layoutOptions: opts(n, true), children: build(n), edges: local[n] ?? [] }
      : { id: n, ...sizes[n] })

  const graph = await elk.layout({ id: 'root', layoutOptions: opts('root', false), children: build('root'), edges: local.root ?? [] })
  const out: Record<string, { x: number; y: number; width: number; height: number }> = {}
  const walk = (n: ElkNode) => n.children?.forEach((c) => {
    out[c.id] = { x: c.x ?? 0, y: c.y ?? 0, width: c.width ?? 0, height: c.height ?? 0 }
    walk(c)
  })
  walk(graph)
  return out
}
