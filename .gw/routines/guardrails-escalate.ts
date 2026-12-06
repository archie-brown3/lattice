import type { Routine } from '../../src/core/model.ts'
import { iterations } from '../../src/core/conditions.ts'

export default {
  name: 'guardrails-escalate',
  trigger: { kind: 'manual' },
  escalation: { to: { person: 'owner' } },
  blocks: [
    {
      kind: 'loop', id: 'loop', until: iterations(2), limits: { iterations: 2, usd: 0.3 },
      body: [
        {
          kind: 'step', id: 'work', out: ['done'],
          run: {
            kind: 'agent', role: 'builder', model: 'haiku', effort: 'low',
            budget: { usd: 0.1, turns: 4, minutes: 2 },
            prompt: 'If your escalation has not been answered yet, report status "escalate" with escalate.reason "which file should I write?". Once answered, report status "done" with outputs { done: true }.',
          },
        },
      ],
    },
  ],
} satisfies Routine
