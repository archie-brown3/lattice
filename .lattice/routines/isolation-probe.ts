import type { Routine } from '../../src/core/model.ts'
import { check } from '../../src/core/conditions.ts'

// A Haiku probe of the isolated setting: does the user's personal ~/.claude/CLAUDE.md reach the session?
// Only that file names `browser_prepare`, and the prompt never does, so a correct answer proves it loaded.
// Run it with: npm run graph -- run .lattice/routines/isolation-probe.ts --yes
const routine: Routine = {
  name: 'isolation-probe',
  trigger: { kind: 'manual' },
  blocks: [{
    kind: 'loop', id: 'loop', until: check('probe.done', '==', true), limits: { iterations: 2, usd: 0.30 },
    body: [{
      kind: 'step', id: 'probe', out: ['done', 'browserTool'],
      run: {
        kind: 'agent', role: 'example', model: 'haiku', effort: 'low',
        budget: { usd: 0.10, turns: 3, minutes: 2 },
        prompt: 'Use no tools except writing the result. From the instructions you were given at startup only (not this prompt), answer: ' +
          'which tool do they say to call first to drive a browser? Put its exact name in outputs.browserTool, or null if your startup instructions never say. ' +
          'Report status "done" with outputs { "done": false, "browserTool": <string or null> }.',
      },
    }],
  }],
}
export default routine
