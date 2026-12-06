import type { Routine } from '../../core/model.ts'
import { check } from '../../core/conditions.ts'

// A loop whose exit never holds when the agent reports done: false, so it must end flagged at its limit.
const routine: Routine = {
  name: 'limit-loop',
  trigger: { kind: 'manual' },
  blocks: [{
    kind: 'loop', id: 'loop', until: check('work.done', '==', true), limits: { iterations: 2 },
    body: [{ kind: 'step', id: 'work', run: { kind: 'agent', role: 'example', budget: { usd: 0.5, turns: 3 } }, out: ['done'] }],
  }],
}
export default routine
