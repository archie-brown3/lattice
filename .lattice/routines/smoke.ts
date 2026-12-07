import type { Routine } from '../../src/core/model.ts'
import { check } from '../../src/core/conditions.ts'

// The phase 1 acceptance run: a real Haiku session that reports done: false, so the loop must stop at its limit.
// Run it with: npm run graph -- run .lattice/routines/smoke.ts --yes
const routine: Routine = {
  name: 'smoke',
  trigger: { kind: 'manual' },
  blocks: [{
    kind: 'loop', id: 'loop', until: check('work.done', '==', true), limits: { iterations: 2, usd: 0.30 },
    body: [{
      kind: 'step', id: 'work', out: ['done'],
      run: {
        kind: 'agent', role: 'example', model: 'haiku', effort: 'low',
        budget: { usd: 0.10, turns: 3, minutes: 2 },
        prompt: 'Do nothing else. Report status "done" with outputs { "done": false }, so the loop must stop at its limit.',
      },
    }],
  }],
}
export default routine
