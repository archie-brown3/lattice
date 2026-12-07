import type { Routine } from '../../core/model.ts'

// One agent step and no dollar cap, so its cost ceiling is unbounded and `graph run` asks first.
const routine: Routine = {
  name: 'one-step',
  trigger: { kind: 'manual' },
  blocks: [{ kind: 'step', id: 'work', run: { kind: 'agent', role: 'example', prompt: 'say done' }, out: ['done'] }],
}
export default routine
