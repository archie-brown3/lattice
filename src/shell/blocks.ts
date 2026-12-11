// Valid-by-construction building-block templates for the Design palette.
import type { Block, Routine } from '../core/model.ts'
import { walk } from '../core/walk.ts'

export type PaletteKind = 'agent' | 'command' | 'human' | 'gate' | 'loop' | 'branch' | 'parallel'

export type PaletteItem = {
  kind: PaletteKind
  group: 'work' | 'control'
  label: string
  desc: string
}

export const PALETTE_ITEMS: PaletteItem[] = [
  { kind: 'agent', group: 'work', label: 'Agent', desc: 'AI does a task' },
  { kind: 'command', group: 'work', label: 'Command', desc: 'Run a shell script' },
  { kind: 'human', group: 'work', label: 'Person', desc: 'Ask a human' },
  { kind: 'gate', group: 'control', label: 'Checkpoint', desc: 'Approve or verify' },
  { kind: 'loop', group: 'control', label: 'Loop', desc: 'Repeat until done' },
  { kind: 'branch', group: 'control', label: 'Branch', desc: 'Route by outcome' },
  { kind: 'parallel', group: 'control', label: 'Parallel', desc: 'Run side by side' },
]

/** Picks the first unused safe block id in `routine` starting from `base`. */
export function nextId(routine: Routine, base: string, extra: Set<string> = new Set()): string {
  const used = new Set<string>(extra)
  for (const { block } of walk(routine.blocks)) used.add(block.id)
  if (!used.has(base)) return base
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}`
    if (!used.has(candidate)) return candidate
  }
}

/**
 * The palette kind a drag carries, or nothing. Text dropped from anywhere else is not a block, so it is ignored rather
 * than built: `makeBlock` would otherwise be handed something no case knows.
 */
export function asPaletteKind(raw: string | null | undefined): PaletteKind | undefined {
  const kind = raw?.trim()
  return PALETTE_ITEMS.find((item) => item.kind === kind)?.kind
}

/** Builds a valid block ready to insert into any routine or loop. */
export function makeBlock(kind: PaletteKind, routine: Routine, defaultRole = 'builder'): Block {
  const role = defaultRole || 'builder'
  switch (kind) {
    case 'agent': {
      const id = nextId(routine, 'step')
      return {
        kind: 'step', id, title: 'Agent task', out: ['done'],
        run: {
          kind: 'agent', role, model: 'haiku', effort: 'low',
          budget: { usd: 0.1, turns: 6, minutes: 3 },
          prompt: 'Describe what this agent should do, then report outputs { done: true }.',
        },
      }
    }
    case 'command': {
      const id = nextId(routine, 'cmd')
      return { kind: 'step', id, title: 'Run command', run: { kind: 'command', command: 'echo ok' } }
    }
    case 'human': {
      const id = nextId(routine, 'ask')
      return { kind: 'step', id, title: 'Ask a person', out: ['approved'], run: { kind: 'human', who: 'you', ask: 'Does this look right?' } }
    }
    case 'gate': {
      const id = nextId(routine, 'signoff')
      return { kind: 'gate', id, title: 'Approval checkpoint', pass: { kind: 'approval', who: 'you' }, onFail: 'stop' }
    }
    case 'loop': {
      const id = nextId(routine, 'loop')
      const workId = nextId(routine, 'work', new Set([id]))
      return {
        kind: 'loop', id, title: 'Repeat until done',
        until: { kind: 'tests', command: 'npm test', label: 'tests pass' },
        pin: ['tests/**'],
        limits: { iterations: 3, usd: 0.4 },
        body: [
          {
            kind: 'step', id: workId, title: 'Do the work', out: ['done'],
            run: {
              kind: 'agent', role, model: 'haiku', effort: 'low',
              budget: { usd: 0.1, turns: 6, minutes: 3 },
              prompt: 'Complete the task so the exit check passes, then report outputs { done: true }.',
            },
          },
        ],
      }
    }
    case 'branch': {
      const id = nextId(routine, 'route')
      const passId = nextId(routine, 'on-pass', new Set([id]))
      const failId = nextId(routine, 'on-fail', new Set([id, passId]))
      return {
        kind: 'branch', id, title: 'Route by check',
        on: { kind: 'tests', command: 'true', label: 'check passes' },
        cases: {
          pass: [{ kind: 'step', id: passId, title: 'When it passes', run: { kind: 'command', command: 'echo pass' } }],
          fail: [{ kind: 'step', id: failId, title: 'When it fails', run: { kind: 'command', command: 'echo fail' } }],
        },
      }
    }
    case 'parallel': {
      const id = nextId(routine, 'parallel')
      const aId = nextId(routine, 'option-a', new Set([id]))
      const bId = nextId(routine, 'option-b', new Set([id, aId]))
      return {
        kind: 'parallel', id, title: 'Run in parallel', join: 'all',
        branches: [
          [{ kind: 'step', id: aId, title: 'Branch A', out: ['done'], run: { kind: 'agent', role, model: 'haiku', readonly: true, budget: { usd: 0.1, turns: 6, minutes: 3 }, prompt: 'Explore option A.' } }],
          [{ kind: 'step', id: bId, title: 'Branch B', out: ['done'], run: { kind: 'agent', role, model: 'haiku', readonly: true, budget: { usd: 0.1, turns: 6, minutes: 3 }, prompt: 'Explore option B.' } }],
        ],
      }
    }
  }
}

/** The blocks whose name or description holds `query`, in menu order. */
export function matchingBlocks(query: string): PaletteItem[] {
  const q = query.toLowerCase()
  return PALETTE_ITEMS.filter((i) => i.label.toLowerCase().includes(q) || i.desc.toLowerCase().includes(q))
}
