// Grows a recorded run into .lattice/runs/fixture/, one log line a second, so the
// canvas can be watched on ?run=fixture without a real run.
//   node src/node/fixtures/grow-log.mjs [--interval ms] [--id fixture]
// The recording is effect-migration: the review loop fails its checks five
// times and the run ends on the loop's limit, which the canvas must flag.
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { effectMigration } from '../../core/examples.ts'

const { values } = parseArgs({ options: { interval: { type: 'string', default: '1000' }, id: { type: 'string', default: 'fixture' } } })
const dir = new URL(`../../../.lattice/runs/${values.id}/`, import.meta.url)
mkdirSync(dir, { recursive: true })
writeFileSync(new URL('routine.json', dir), JSON.stringify(effectMigration))
writeFileSync(new URL('log.jsonl', dir), '')

const step = (id, state) => ({ type: 'step', id, state })
const attempt = (n) => ({ type: 'attempt', step: 'actuator', attempt: { n, session: `session-${n}`, usd: 0.42, dir: `actuator/${n}/work/1`, ended: new Date().toISOString() } })
const fail = (n) => ({
  type: 'verdict', at: 'loop-review',
  verdict: {
    pass: false, authority: 'deterministic', detail: `CI fails: 3 type errors in round ${n}`,
    children: [{ label: 'CI passes', pass: false, authority: 'deterministic', detail: `3 type errors in round ${n}` }],
  },
})

const events = [
  { type: 'iteration', loop: 'loop-main', n: 1 },
  step('sensor', 'running'), step('sensor', 'done'),
  step('controller', 'running'), step('controller', 'done'),
  ...[1, 2, 3, 4, 5].flatMap((n) => [
    { type: 'iteration', loop: 'loop-review', n },
    step('actuator', 'running'), attempt(n), step('actuator', 'claimed'), fail(n),
  ]),
  { type: 'exit', at: 'loop-review', state: 'limit', reason: 'hit its limit of 5 iterations without CI passes and checker approves the diff' },
  { type: 'end', state: 'limit' },
]

let seq = 0
const timer = setInterval(() => {
  const event = events[seq]
  appendFileSync(new URL('log.jsonl', dir), JSON.stringify({ seq, at: new Date().toISOString(), event }) + '\n')
  if (++seq === events.length) { clearInterval(timer); console.log(`run ${values.id}: ${seq} lines written`) }
}, Number(values.interval))
console.log(`growing .lattice/runs/${values.id}/ at one line per ${values.interval} ms (${events.length} lines)`)
