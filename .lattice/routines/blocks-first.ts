import type { Routine } from '../../src/core/model.ts'

// Phase 6 acceptance 2: join first cancels the loser. Run it with: npm run graph -- run .lattice/routines/blocks-first.ts --yes
// `slow` sleeps 20 s; `fast` wins after 10 s, while slow's session is mid-sleep, so the run ends in about 10 s and slow's session is killed.
const routine: Routine = {
  name: 'blocks-first',
  trigger: { kind: 'manual' },
  blocks: [{
    kind: 'parallel', id: 'race', join: 'first',
    branches: [
      [{
        kind: 'step', id: 'slow', out: ['done'],
        run: { kind: 'agent', role: 'example', model: 'haiku', effort: 'low', budget: { usd: 0.10, turns: 4, minutes: 2 },
          prompt: 'Run `sleep 20` with Bash, then report status "done" with outputs { "done": true }.' },
      }],
      [{ kind: 'step', id: 'fast', run: { kind: 'command', command: 'sleep 10; echo fast' } }],
    ],
  }],
}
export default routine
