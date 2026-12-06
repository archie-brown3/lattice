import type { Routine } from '../../core/model.ts'

// One step, then a call to blocks-child: its ceiling is $0.10 + the callee's $0.20.
// The call path is relative to the project folder, so tests run it from a folder holding src/node/fixtures/.
const routine: Routine = {
  name: 'blocks-parent',
  trigger: { kind: 'manual' },
  blocks: [
    { kind: 'step', id: 'pick', out: ['topic'], run: { kind: 'agent', role: 'example', budget: { usd: 0.1, turns: 3 } } },
    { kind: 'call', id: 'c', routine: 'src/node/fixtures/blocks-child.ts', with: { topic: 'pick.topic' } },
  ],
}
export default routine
