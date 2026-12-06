import type { Routine } from '../../core/model.ts'

// The callee of blocks-parent: it declares the input its caller must pass.
const routine: Routine = {
  name: 'blocks-child',
  trigger: { kind: 'manual' },
  inputs: ['topic'],
  blocks: [{ kind: 'step', id: 'work', in: ['topic'], out: ['line'], run: { kind: 'agent', role: 'example', budget: { usd: 0.2, turns: 3 } } }],
}
export default routine
