import type { Routine } from '../../src/core/model.ts'

// The callee of blocks-call: it takes the topic as an input and reports one line about it.
const routine: Routine = {
  name: 'blocks-child',
  trigger: { kind: 'manual' },
  inputs: ['topic'],
  blocks: [{
    kind: 'step', id: 'write', in: ['topic'], out: ['line'],
    run: { kind: 'agent', role: 'example', model: 'haiku', effort: 'low', readonly: true, budget: { usd: 0.10, turns: 4, minutes: 2 },
      prompt: 'Write one short line about the topic. Report status "done" with outputs { "line": <the line> }. Do nothing else.' },
  }],
}
export default routine
