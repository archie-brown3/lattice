// The `gw` CLI: validate a routine file, or run it. Exit codes: 0 done, 2 limit, 3 waiting, 1 failed or refused.
import path from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { ceiling } from '../core/ceiling.ts'
import type { Routine } from '../core/model.ts'
import { run } from '../core/run.ts'
import { validate } from '../core/validate.ts'
import { createExecutor } from './executor.ts'
import { resume, start } from './host-claude.ts'
import { createRun } from './run-folder.ts'

const CONFIRM_ABOVE_USD = 5 // default, review
const JUDGE_USD = 0.25 // default, review: the cap on one judge session
const CANVAS = 'http://localhost:5173'
const EXIT = { done: 0, limit: 2, waiting: 3, failed: 1, paused: 4 } as const
const USAGE = 'usage: gw validate <file> [--json]\n       gw run <file> [--yes] [--json] [--claude-bin <path>]\n'

const say = (s: string) => process.stdout.write(s + '\n')
const warn = (s: string) => process.stderr.write(s + '\n')

/** y/N questions on the terminal. Prompts go to stderr so `--json` keeps stdout clean; a closed stdin answers no. */
function terminal() {
  let rl: ReturnType<typeof createInterface> | undefined
  let closed = false
  let waiting: ((ok: boolean) => void) | undefined
  const ask = (question: string) => new Promise<boolean>((done) => {
    if (closed) return done(false)
    if (!rl) {
      rl = createInterface({ input: process.stdin, output: process.stderr })
      rl.on('close', () => { closed = true; waiting?.(false) })
    }
    waiting = done
    rl.question(`${question} [y/N] `, (a) => { waiting = undefined; done(/^y(es)?$/i.test(a.trim())) })
  })
  return { ask, close: () => rl?.close() }
}

async function load(file: string): Promise<Routine> {
  const mod = await import(pathToFileURL(path.resolve(file)).href)
  if (!mod.default || typeof mod.default !== 'object') throw new Error(`${file} has no default export: export default a Routine`)
  return mod.default
}

function parse(argv: string[]) {
  try {
    return parseArgs({ args: argv, allowPositionals: true, options: { json: { type: 'boolean' }, yes: { type: 'boolean' }, 'claude-bin': { type: 'string' } } })
  } catch (e) { warn(`gw: ${(e as Error).message}\n${USAGE}`) }
}

async function main(argv: string[]): Promise<number> {
  const args = parse(argv)
  if (!args) return 1
  const [command, file] = args.positionals
  const { json, yes } = args.values
  if ((command !== 'validate' && command !== 'run') || !file) { warn(USAGE); return 1 }

  let routine: Routine
  try { routine = await load(file) } catch (e) { warn(`gw: cannot load ${file}: ${(e as Error).message}`); return 1 }

  const issues = validate(routine)
  const ok = !issues.some((i) => i.level === 'error')
  if (command === 'validate' || !ok) {
    if (json) say(JSON.stringify({ ok, issues }))
    else for (const i of issues) say(`${i.level} ${i.rule} at ${i.at}: ${i.message}`)
    return ok ? 0 : 1
  }
  if (!json) for (const i of issues) say(`${i.level} ${i.rule} at ${i.at}: ${i.message}`)

  const cost = ceiling(routine, JUDGE_USD)
  const ceilingText = cost.usd === null ? `unbounded (no dollar budget on ${cost.unbounded.join(', ')})` : `$${cost.usd}`
  const { ask, close } = terminal()
  if (!yes && (cost.usd === null || cost.usd > CONFIRM_ABOVE_USD)) {
    warn(`Cost ceiling: ${ceilingText}`)
    if (!(await ask(cost.usd === null ? 'Run with no spending ceiling?' : `Run with a ceiling above $${CONFIRM_ABOVE_USD}?`))) { warn('Not run.'); close(); return 1 }
  }

  const repo = process.cwd()
  const folder = createRun(path.join(repo, '.gw/runs'), routine)
  const bin = args.values['claude-bin']
  const host = bin
    ? { start: (spec: Parameters<typeof start>[0]) => start({ ...spec, bin }), resume: (id: string, spec: Parameters<typeof resume>[1]) => resume(id, { ...spec, bin }) }
    : { start, resume }
  const executor = createExecutor({ repo, run: folder, routine, host, ask, judgeUsd: JUDGE_USD })

  if (!json) { say(`Run ${folder.id}\nFolder ${folder.dir}\nWatch  ${CANVAS}/?run=${folder.id}\nCost ceiling: ${ceilingText}`) }
  try {
    // The runner is the only writer of log.jsonl, through the run folder's one appender.
    const result = await run(routine, executor, folder.append)
    if (json) say(JSON.stringify({ id: folder.id, dir: folder.dir, state: result.state, usd: result.usd, ceiling: cost }))
    else say(`Run ${result.state}. Spent $${result.usd.toFixed(4)}.`)
    return EXIT[result.state]
  } catch (e) {
    warn(`gw: the run crashed: ${(e as Error).message}`)
    return 1
  } finally { close() }
}

process.exitCode = await main(process.argv.slice(2))
