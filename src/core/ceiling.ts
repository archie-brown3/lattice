import { leaves } from './conditions.ts'
import type { Block, Condition, Routine } from './model.ts'

/** How `calls` is keyed: a call's routine path, normalised the way `path.normalize` does on posix (src/core is pure, so no node:path). */
export function callKey(p: string): string {
  const out: string[] = []
  for (const part of p.split('/')) {
    if (part === '' || part === '.') continue
    if (part === '..' && out.length && out[out.length - 1] !== '..') out.pop()
    else out.push(part)
  }
  return out.join('/') || '.'
}

/**
 * The worst-case spend of a run (CONTEXT.md, Cost ceiling), computed before it starts as the sum of every cap.
 * `usd` is null when some agent step has no dollar budget: nothing bounds it, and `unbounded` names those steps.
 */
export function ceiling(r: Routine, judgeUsd: number, calls: Record<string, Routine> = {}, stack: string[] = []): { usd: number | null; unbounded: string[] } {
  const unbounded: string[] = []
  const judges = (c: Condition) => leaves(c).filter((l) => l.kind === 'judge').length * judgeUsd
  /** The judges a `best` join runs per candidate. */
  const best = (join: unknown) => (typeof join === 'object' && join !== null ? judges((join as { best: Condition }).best) : 0)

  const sum = (blocks: Block[]): number => blocks.reduce((total, b) => total + cost(b), 0)
  const cost = (b: Block): number => {
    switch (b.kind) {
      case 'step':
        if (b.run.kind !== 'agent') return 0
        if (b.run.budget?.usd === undefined) { unbounded.push(b.id); return 0 }
        return b.run.budget.usd
      case 'gate': return judges(b.pass)
      case 'parallel': return b.branches.reduce((total, branch) => total + sum(branch), 0) + b.branches.length * best(b.join)
      case 'loop': {
        const perIteration = sum(b.body) + judges(b.until)
        const all = b.limits.iterations * perIteration
        // Limits are checked between iterations, so a usd limit can be overshot by one whole iteration.
        return b.limits.usd === undefined ? all : Math.min(all, b.limits.usd + perIteration)
      }
      // The worst case of a branch is its dearest case. first and any do not lower a join's: a cancelled loser has already spent.
      case 'branch': return (typeof b.on === 'string' ? 0 : judges(b.on)) + Math.max(0, sum(b.else ?? []), ...Object.values(b.cases).map(sum))
      case 'map': return b.max * (sum(b.body) + best(b.join))
      case 'call': {
        const key = callKey(b.routine)
        const callee = calls[key]
        // ponytail: a missing callee, or one already on the call stack (a cycle), is unbounded; `graph validate` reports cycles and misses first.
        if (!callee || stack.includes(key)) { unbounded.push(b.id); return 0 }
        const sub = ceiling(callee, judgeUsd, calls, [...stack, key])
        unbounded.push(...sub.unbounded.map((id) => `${b.id}>${id}`))
        return sub.usd ?? 0
      }
    }
  }

  const usd = sum(r.blocks)
  return { usd: unbounded.length ? null : Math.round(usd * 1e6) / 1e6, unbounded }
}
