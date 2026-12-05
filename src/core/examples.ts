import type { Routine } from './model.ts'
import { all, check, judge, tests } from './conditions.ts'
import { softwareFactory } from './factory.ts'

/** Kyle Mistele's migration loop: a sensor finds work, a controller picks it, an agent acts, checks close it. */
export const effectMigration: Routine = {
  name: 'effect-migration',
  trigger: { kind: 'cron', schedule: '0 9 * * 1-5' },
  blocks: [
    {
      kind: 'loop', id: 'loop-main', title: 'Migration loop',
      until: check('sensor.count', '==', 0, 'no procedures left'),
      checkAfter: 'sensor',
      limits: { iterations: 50, minutes: 45, usd: 5 },
      backpressure: { maxOpen: 1 },
      body: [
        { kind: 'step', id: 'sensor', title: 'Find unmigrated procedures', run: { kind: 'command', command: 'ast-grep scan -r rules/rpc-not-effect.yml --json' }, out: ['count', 'violations'] },
        { kind: 'step', id: 'controller', title: 'Pick the smallest', run: { kind: 'command', command: 'pick-smallest' }, in: ['sensor.violations'], out: ['item'] },
        {
          kind: 'loop', id: 'loop-review', title: 'Fix until checks pass',
          until: all(
            tests('pnpm test && pnpm lint', 'CI passes'),
            judge(['follows golden/effect-rpc.ts', 'no behaviour change'], ['actuator.diff'], 0.8, 'checker approves the diff'),
          ),
          limits: { iterations: 5 },
          body: [
            { kind: 'step', id: 'actuator', title: 'Migrate one procedure', run: { kind: 'agent', runner: 'claude-code', skill: 'effect-migration', context: 'carry', budget: { usd: 1.5, turns: 40 } }, in: ['controller.item', 'loop-review.feedback'], out: ['diff'] },
          ],
        },
      ],
    },
    { kind: 'gate', id: 'human', title: 'Review the pull request', pass: { kind: 'approval', who: '@archie', label: 'you approve the PR' }, onFail: 'fail' },
    { kind: 'step', id: 'publisher', title: 'Open the pull request', run: { kind: 'command', command: 'open-pr --label loop:effect-migration' }, in: ['actuator.diff'] },
  ],
}

/** The factory template filled in for feature work from a tracker. */
export const featureFactory: Routine = softwareFactory({
  name: 'feature-factory',
  intake: { kind: 'event', source: 'linear', filter: 'label:agent' },
  queue: 'linear-next --label agent',
  plan: 'full',
  builder: { kind: 'agent', runner: 'claude-code', skill: 'implement' },
  checks: ['pnpm typecheck', 'pnpm test', 'pnpm lint'],
  reviewCriteria: ['matches the approved spec', 'no new abstractions without a second caller'],
  reviewer: 'codex',
  approver: '@archie',
  ship: 'gh pr merge --squash',
  lessons: 'LESSONS.md',
})
