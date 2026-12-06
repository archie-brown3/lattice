import { leaves } from './conditions.ts'
import type { Block, Condition, Routine } from './model.ts'

/**
 * The worst-case spend of a run (CONTEXT.md, Cost ceiling), computed before it starts as the sum of every cap.
 * `usd` is null when some agent step has no dollar budget: nothing bounds it, and `unbounded` names those steps.
 */
export function ceiling(r: Routine, judgeUsd: number): { usd: number | null; unbounded: string[] } {
  const unbounded: string[] = []
  const judges = (c: Condition) => leaves(c).filter((l) => l.kind === 'judge').length * judgeUsd

  const sum = (blocks: Block[]): number => blocks.reduce((total, b) => total + cost(b), 0)
  const cost = (b: Block): number => {
    switch (b.kind) {
      case 'step':
        if (b.run.kind !== 'agent') return 0
        if (b.run.budget?.usd === undefined) { unbounded.push(b.id); return 0 }
        return b.run.budget.usd
      case 'gate': return judges(b.pass)
      case 'parallel': return b.branches.reduce((total, branch) => total + sum(branch), 0)
      case 'loop': {
        const perIteration = sum(b.body) + judges(b.until)
        const all = b.limits.iterations * perIteration
        // Limits are checked between iterations, so a usd limit can be overshot by one whole iteration.
        return b.limits.usd === undefined ? all : Math.min(all, b.limits.usd + perIteration)
      }
      // Rejected by validate until they run (phase 6).
      case 'branch': case 'map': case 'call': return 0
    }
  }

  const usd = sum(r.blocks)
  return { usd: unbounded.length ? null : Math.round(usd * 1e6) / 1e6, unbounded }
}
