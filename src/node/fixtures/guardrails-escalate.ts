import type { Routine } from '../../core/model.ts'

export default {
  name: 'guardrails-escalate',
  trigger: { kind: 'manual' },
  escalation: { to: { person: 'owner' } },
  blocks: [
    { kind: 'step', id: 'work', out: ['done'], run: { kind: 'agent', role: 'example', prompt: 'escalate', budget: { usd: 0.1 } } },
  ],
} satisfies Routine
