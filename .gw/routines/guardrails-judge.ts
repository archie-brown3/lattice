import type { Routine } from '../../src/core/model.ts'
import { judge } from '../../src/core/conditions.ts'

export default {
  name: 'guardrails-judge',
  trigger: { kind: 'manual' },
  blocks: [
    {
      kind: 'step', id: 'work', out: ['file'],
      run: {
        kind: 'agent', role: 'example', model: 'haiku', effort: 'low',
        budget: { usd: 0.1, turns: 4, minutes: 2 },
        prompt: 'Write "The answer is 42." to notes.md and report outputs { file: "notes.md" }.',
      },
    },
    {
      kind: 'gate', id: 'review',
      pass: judge(['notes.md states the answer is 42'], ['files'], ['work'], 0.8, 'notes check'),
      onFail: 'stop',
    },
  ],
} satisfies Routine
