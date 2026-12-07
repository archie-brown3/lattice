import type { Routine } from '../../core/model.ts'

// blocks-cycle-a calls blocks-cycle-b, which calls blocks-cycle-a: graph validate must refuse it.
const routine: Routine = {
  name: 'blocks-cycle-b',
  trigger: { kind: 'manual' },
  blocks: [{ kind: 'call', id: 'to-a', routine: 'src/node/fixtures/blocks-cycle-a.ts' }],
}
export default routine
