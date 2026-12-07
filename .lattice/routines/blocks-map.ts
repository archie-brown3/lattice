import type { Routine } from '../../src/core/model.ts'
import { check } from '../../src/core/conditions.ts'

// Phase 6 acceptance 1: map, join best, branch. Run it with: npm run graph -- run .lattice/routines/blocks-map.ts --yes
// Cost ceiling: 4 agent steps x $0.10 = $0.40.
const budget = { usd: 0.10, turns: 4, minutes: 2 }
const routine: Routine = {
  name: 'blocks-map',
  trigger: { kind: 'manual' },
  blocks: [
    {
      kind: 'step', id: 'plan', out: ['topics'],
      run: { kind: 'agent', role: 'example', model: 'haiku', effort: 'low', readonly: true, budget,
        prompt: 'Report status "done" with outputs { "topics": [...] }, where topics is a list of exactly three short topics (one or two words each). Do nothing else.' },
    },
    {
      kind: 'map', id: 'fan', over: 'plan.topics', as: 'topic', max: 3, concurrency: 3,
      join: { best: check('candidate.words', '>', 0) },
      body: [{
        kind: 'step', id: 'write', in: ['topic'], out: ['sentence', 'words'],
        run: { kind: 'agent', role: 'example', model: 'haiku', effort: 'low', readonly: true, budget,
          prompt: 'Write one sentence about the topic. Report status "done" with outputs { "sentence": <the sentence>, "words": <its word count as a number> }. Do nothing else.' },
      }],
    },
    {
      kind: 'branch', id: 'verdict', on: check('fan.ok', '==', 3),
      cases: { pass: [{ kind: 'step', id: 'all-ok', run: { kind: 'command', command: 'echo all three' } }] },
      else: [{ kind: 'step', id: 'some-failed', run: { kind: 'command', command: 'echo some failed' } }],
    },
  ],
}
export default routine
