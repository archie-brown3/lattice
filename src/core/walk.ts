import type { Block, Loop, Routine, Step } from './model.ts'

/** Children of a block, in order. */
export function children(b: Block): Block[] {
  if (b.kind === 'loop') return b.body
  if (b.kind === 'parallel') return b.branches.flat()
  if (b.kind === 'branch') return [...Object.values(b.cases).flat(), ...(b.else ?? [])]
  if (b.kind === 'map') return b.body
  return []
}

/** Every block in document order, with the loops it sits inside. */
export function* walk(blocks: Block[], parents: Loop[] = []): Generator<{ block: Block; parents: Loop[] }> {
  for (const block of blocks) {
    yield { block, parents }
    yield* walk(children(block), block.kind === 'loop' ? [...parents, block] : parents)
  }
}

export const steps = (r: Routine): Step[] => [...walk(r.blocks)].map((w) => w.block).filter((b): b is Step => b.kind === 'step')
export const find = (r: Routine, id: string): Block | undefined => [...walk(r.blocks)].find((w) => w.block.id === id)?.block
