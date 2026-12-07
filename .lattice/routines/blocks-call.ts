import type { Routine } from '../../src/core/model.ts'

// Phase 6 acceptance 3: a call runs blocks-child as a linked child run. Run it with: npm run graph -- run .lattice/routines/blocks-call.ts --yes
const routine: Routine = {
  name: 'blocks-call',
  trigger: { kind: 'manual' },
  blocks: [
    {
      kind: 'step', id: 'pick', out: ['topic'],
      run: { kind: 'agent', role: 'example', model: 'haiku', effort: 'low', readonly: true, budget: { usd: 0.10, turns: 4, minutes: 2 },
        prompt: 'Report status "done" with outputs { "topic": <one short topic, one or two words> }. Do nothing else.' },
    },
    { kind: 'call', id: 'call', routine: '.lattice/routines/blocks-child.ts', with: { topic: 'pick.topic' } },
  ],
}
export default routine
