import type { AgentRun, Block, Condition, Routine, Trigger } from './model.ts'
import { all, approval, check, judge, tests } from './conditions.ts'

/**
 * The software factory, as the AI Engineer talks describe it: "a standardized
 * pipeline from intake through build, checks, review, rollout and production
 * feedback, with agents in the implementation step" (Horthy, Lloyd). Each
 * principle below is enforced by the template's shape or by `validate`.
 */
export const principles = [
  { id: 'forward-pressure', text: 'Work starts itself: a trigger or a queue feeds the factory, not a person prompting.' },
  { id: 'plan-by-pain', text: 'Plan as deeply as a wrong decision would hurt; send small tasks straight to the builder.' },
  { id: 'claimed-not-done', text: "An agent's work is claimed until a test, a check or a person verifies it. The maker never grades itself." },
  { id: 'back-pressure', text: 'Checks the agent can act on run before any person looks: deterministic first, then a separate reviewer.' },
  { id: 'hard-limits', text: 'Every loop has an exit it is judged against and a hard limit; hitting the limit is flagged, never a silent finish.' },
  { id: 'judgment-where-it-matters', text: 'People review where their judgment changes the result, and the factory stops starting work while reviews pile up.' },
  { id: 'compound', text: 'Failures become rules and test cases, loaded into every later run.' },
] as const

export type FactoryOptions = {
  name: string
  intake: Trigger
  /** Command that pulls the next work item and reports how many remain: { item, remaining }. */
  queue: string
  /** none: build straight away. light: the builder writes a plan first. full: a person approves the plan. */
  plan?: 'none' | 'light' | 'full'
  builder: AgentRun
  /** Deterministic checks the builder must pass: tests, types, lint. */
  checks: string[]
  /** Criteria for a separate, read-only reviewer in fresh context. */
  reviewCriteria?: string[]
  reviewer?: string
  approver: string
  ship: string
  /** File that failures are written to and every build reads. */
  lessons?: string
  maxRounds?: number
  maxItems?: number
  maxOpen?: number
}

export function softwareFactory(o: FactoryOptions): Routine {
  const plan: Block[] = o.plan === 'none' || !o.plan ? [] : [
    { kind: 'step', id: 'plan', title: 'Plan the change', run: { kind: 'agent', runner: o.builder.runner, skill: 'plan', readonly: true, context: 'fresh' }, in: ['intake.item'], out: ['spec'] },
    ...(o.plan === 'full' ? [{ kind: 'gate' as const, id: 'plan-review', title: 'Approve the plan', pass: approval(o.approver, 'plan approved'), onFail: 'fail' as const }] : []),
  ]

  const exit: Condition[] = o.checks.map((c) => tests(c))
  if (o.reviewCriteria?.length) exit.push(judge(o.reviewCriteria, ['build.diff'], 0.8, 'reviewer approves the diff'))

  return {
    name: o.name,
    trigger: o.intake,
    blocks: [{
      kind: 'loop', id: 'intake-loop', title: 'Work the queue',
      until: check('intake.remaining', '==', 0, 'queue is empty'),
      checkAfter: 'intake',
      limits: { iterations: o.maxItems ?? 20 },
      backpressure: { maxOpen: o.maxOpen ?? 1 },
      body: [
        { kind: 'step', id: 'intake', title: 'Take the next item', run: { kind: 'command', command: o.queue }, out: ['item', 'remaining'] },
        ...plan,
        {
          kind: 'loop', id: 'build-loop', title: 'Build until checks pass',
          until: all(...exit),
          limits: { iterations: o.maxRounds ?? 5 },
          body: [
            { kind: 'step', id: 'build', title: 'Build the change', run: { ...o.builder, context: o.builder.context ?? 'carry' }, in: ['intake.item', ...(plan.length ? ['plan.spec'] : []), 'build-loop.feedback'], out: ['diff'] },
          ],
        },
        { kind: 'gate', id: 'review', title: 'Review the change', pass: approval(o.approver, 'change approved'), onFail: 'retry' },
        { kind: 'step', id: 'ship', title: 'Ship it', run: { kind: 'command', command: o.ship }, in: ['build.diff'] },
        ...(o.lessons ? [{ kind: 'step' as const, id: 'learn', title: 'Record what failed', run: { kind: 'agent' as const, runner: o.reviewer ?? o.builder.runner, skill: 'lessons', readonly: false }, in: ['build-loop.feedback'], out: [o.lessons] }] : []),
      ],
    }],
  }
}
