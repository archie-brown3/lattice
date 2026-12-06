// The `gw` CLI: validate a routine file, or run it.
// Exit codes: 0 done, 2 limit, 3 waiting, 4 paused, 1 failed or refused.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { ceiling } from '../core/ceiling.ts'
import type { Answer, Escalation, Routine } from '../core/model.ts'
import { run, type RunEvent } from '../core/run.ts'
import { validate, type Issue } from '../core/validate.ts'
import { createExecutor, referencedRoles } from './executor.ts'
import * as agyHost from './host-agy.ts'
import * as claudeHost from './host-claude.ts'
import type { Host } from './host-claude.ts'
import { snapshotRoles } from './role-kit.ts'
import { createRun } from './run-folder.ts'

const CONFIRM_ABOVE_USD = 5 // default, review
const JUDGE_USD = 0.25 // default, review: the cap on one judge session
const CANVAS = 'http://localhost:5173'
const EXIT = { done: 0, limit: 2, waiting: 3, paused: 4, failed: 1 } as const
const USAGE =
  'usage: gw validate <file> [--json]\n' +
  '       gw run <file> [--yes] [--json] [--harness claude|agy] [--claude-bin <path>] [--agy-bin <path>]\n'

const say = (s: string) => process.stdout.write(s + '\n')
const warn = (s: string) => process.stderr.write(s + '\n')

/** Terminal prompt reader shared by yes/no approvals and escalation answers. Prompts go to stderr so `--json` stays clean. */
function terminal() {
  let rl: ReturnType<typeof createInterface> | undefined
  let closed = false
  const queue: string[] = []
  let pending: ((line: string | undefined) => void) | undefined

  const readLine = (prompt: string) => new Promise<string | undefined>((done) => {
    process.stderr.write(prompt)
    if (queue.length > 0) return done(queue.shift())
    if (closed) return done(undefined)
    if (!rl) {
      rl = createInterface({ input: process.stdin })
      rl.on('line', (line) => {
        if (pending) { const fn = pending; pending = undefined; fn(line) }
        else queue.push(line)
      })
      rl.on('close', () => {
        closed = true
        if (pending) { const fn = pending; pending = undefined; fn(undefined) }
      })
    }
    pending = done
  })

  // Closed stdin means "no" for approvals, but "no answer" (undefined) for escalations so unattended runs pause cleanly.
  const ask = async (question: string): Promise<boolean> => {
    const line = await readLine(`${question} [y/N] `)
    return line !== undefined && /^y(es)?$/i.test(line.trim())
  }

  const answer = async (q: { at: string; reason: string; to: Escalation['to'] }): Promise<Answer | undefined> => {
    if (!('person' in q.to)) return undefined
    const by = q.to.person
    const line = await readLine(`${q.at} escalates to ${by}: ${q.reason}\nReply (y|continue|n|stop [note]): `)
    if (line === undefined) return undefined
    const trimmed = line.trim()
    if (!trimmed) return undefined
    const m = trimmed.match(/^(y|yes|continue|n|no|stop)(?:\s+([\s\S]+))?$/i)
    if (!m) return undefined
    const decision = /^(y|yes|continue)$/i.test(m[1]) ? 'continue' : 'stop'
    return { decision, ...(m[2]?.trim() ? { note: m[2].trim() } : {}), by }
  }

  return { ask, answer, close: () => rl?.close() }
}

async function load(file: string): Promise<Routine> {
  const full = path.resolve(file)
  if (full.endsWith('.json')) {
    const parsed = JSON.parse(readFileSync(full, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(`${file} must contain a JSON Routine object`)
    return parsed as Routine
  }
  const mod = await import(pathToFileURL(full).href)
  if (!mod.default || typeof mod.default !== 'object') throw new Error(`${file} has no default export: export default a Routine`)
  return mod.default
}

/** Checks that every role, skill, and hook referenced by the routine can be snapshotted cleanly. */
export function roleIssues(repo: string, r: Routine, home = homedir()): Issue[] {
  const roles = referencedRoles(r)
  if (roles.length === 0) return []
  const tmp = mkdtempSync(path.join(tmpdir(), 'gw-validate-'))
  try {
    snapshotRoles({ repo, home, runDir: tmp, roles })
    return []
  } catch (e) {
    return [{ level: 'error', at: r.name, rule: 'role-missing', message: (e as Error).message }]
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

function parse(argv: string[]) {
  try {
    return parseArgs({
      args: argv, allowPositionals: true,
      options: {
        json: { type: 'boolean' },
        yes: { type: 'boolean' },
        harness: { type: 'string' },
        'claude-bin': { type: 'string' },
        'agy-bin': { type: 'string' },
      },
    })
  } catch (e) { warn(`gw: ${(e as Error).message}\n${USAGE}`) }
}

function pickHost(harness: 'claude' | 'agy', claudeBin?: string, agyBin?: string): Host {
  const base = harness === 'agy' ? agyHost : claudeHost
  const bin = harness === 'agy' ? agyBin : claudeBin
  return bin
    ? { start: (spec) => base.start({ ...spec, bin }), resume: (id, spec) => base.resume(id, { ...spec, bin }) }
    : base
}

async function main(argv: string[]): Promise<number> {
  const args = parse(argv)
  if (!args) return 1
  const [command, file] = args.positionals
  const { json, yes } = args.values
  if ((command !== 'validate' && command !== 'run') || !file) { warn(USAGE); return 1 }

  const rawHarness = args.values.harness ?? 'claude'
  if (rawHarness !== 'claude' && rawHarness !== 'agy') {
    warn(`gw: unknown harness "${rawHarness}" (expected claude or agy)\n${USAGE}`)
    return 1
  }
  const harness: 'claude' | 'agy' = rawHarness

  let routine: Routine
  try { routine = await load(file) } catch (e) { warn(`gw: cannot load ${file}: ${(e as Error).message}`); return 1 }

  const repo = process.cwd()
  const issues = [...validate(routine), ...roleIssues(repo, routine)]
  const ok = !issues.some((i) => i.level === 'error')
  if (command === 'validate' || !ok) {
    if (json) say(JSON.stringify({ ok, issues }))
    else for (const i of issues) say(`${i.level} ${i.rule} at ${i.at}: ${i.message}`)
    return ok ? 0 : 1
  }
  if (!json) for (const i of issues) say(`${i.level} ${i.rule} at ${i.at}: ${i.message}`)

  const cost = ceiling(routine, JUDGE_USD)
  const ceilingText = cost.usd === null ? `unbounded (no dollar budget on ${cost.unbounded.join(', ')})` : `$${cost.usd}`
  const { ask, answer, close } = terminal()
  if (!yes && (cost.usd === null || cost.usd > CONFIRM_ABOVE_USD)) {
    warn(`Cost ceiling: ${ceilingText}`)
    if (!(await ask(cost.usd === null ? 'Run with no spending ceiling?' : `Run with a ceiling above $${CONFIRM_ABOVE_USD}?`))) { warn('Not run.'); close(); return 1 }
  }

  const folder = createRun(path.join(repo, '.gw/runs'), routine)
  const host = pickHost(harness, args.values['claude-bin'], args.values['agy-bin'])
  const executor = createExecutor({ repo, home: homedir(), run: folder, routine, host, ask, answer, harness, judgeUsd: JUDGE_USD })

  if (!json) { say(`Run ${folder.id}\nFolder ${folder.dir}\nWatch  ${CANVAS}/?run=${folder.id}\nHarness ${harness}\nCost ceiling: ${ceilingText}`) }
  let lastEscalation: { at: string; reason: string } | undefined
  const emit = (e: RunEvent) => {
    if (e.type === 'escalation') lastEscalation = { at: e.at, reason: e.reason }
    folder.append(e)
  }
  try {
    // The runner is the only writer of log.jsonl, through the run folder's one appender.
    const result = await run(routine, executor, emit)
    if (json) {
      say(JSON.stringify({
        id: folder.id, dir: folder.dir, state: result.state, usd: result.usd, harness, ceiling: cost,
        ...(result.state === 'paused' && lastEscalation ? { paused: lastEscalation } : {}),
      }))
    } else {
      say(`Run ${result.state}. Spent $${result.usd.toFixed(4)}.`)
    }
    return EXIT[result.state]
  } catch (e) {
    warn(`gw: the run crashed: ${(e as Error).message}`)
    return 1
  } finally { close() }
}

if (import.meta.url === pathToFileURL(path.resolve(process.argv[1] ?? '')).href) {
  process.exitCode = await main(process.argv.slice(2))
}
