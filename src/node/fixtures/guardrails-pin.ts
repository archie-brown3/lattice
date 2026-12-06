import type { Routine } from '../../core/model.ts'
import { iterations } from '../../core/conditions.ts'

export default {
  name: 'guardrails-pin',
  trigger: { kind: 'manual' },
  escalation: { to: { person: 'owner' } },
  blocks: [
    {
      kind: 'loop', id: 'loop', until: iterations(1), limits: { iterations: 2 }, pin: ['pinned/**'],
      body: [{ kind: 'step', id: 'work', out: ['done'], run: { kind: 'agent', role: 'example', prompt: 'edit', budget: { usd: 0.1 } } }],
    },
  ],
} satisfies Routine
