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
            prompt: 'This step tests escalation. If the Escalation section of your instructions has no answer yet, you must report status "escalate" with escalate.reason "which file should I write?", whatever else you know: do not decide for yourself. Once it is answered, report status "done" with outputs { done: true }.',
          },
        },
      ],
    },
  ],
} satisfies Routine
