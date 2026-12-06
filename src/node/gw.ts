// The `gw` CLI: validate a routine file, or run it.
// Exit codes: 0 done, 2 limit, 3 waiting, 4 paused, 1 failed or refused.
import { appendFileSync, existsSync, mkdtempSync, statSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { ceiling } from '../core/ceiling.ts'
import type { QuestionItem, Reply } from '../api-types.ts'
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
  '       gw run <file> [--yes] [--json] [--inbox] [--harness claude|agy] [--claude-bin <path>] [--agy-bin <path>]\n' +
  '       gw ui [--port 4317]\n'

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

const INBOX_POLL_MS = 500

/** The same `ask` and `answer` as `terminal()`, through the run folder: questions go to `questions.jsonl`, replies are read from `answers.jsonl`, so an answer survives a server restart. */
function inbox(dir: string) {
  const questions = path.join(dir, 'questions.jsonl')
  const answers = path.join(dir, 'answers.jsonl')
  let n = 0
  const replyTo = async (q: QuestionItem): Promise<Reply> => {
    appendFileSync(questions, JSON.stringify(q) + '\n')
    for (;;) {
      if (existsSync(answers)) {
        for (const line of readFileSync(answers, 'utf8').split('\n')) {
          try { const r = JSON.parse(line) as Reply; if (r.id === q.id) return r } catch { /* torn or not JSON */ }
        }
      }
      await new Promise((r) => setTimeout(r, INBOX_POLL_MS))
    }
  }
  const ask = async (text: string): Promise<boolean> => {
    const r = await replyTo({ id: `q${++n}`, kind: 'approve', at: 'run', text })
    return r.kind === 'approve' && r.approved
  }
  const answer = async (q: { at: string; reason: string; to: Escalation['to'] }): Promise<Answer | undefined> => {
    if (!('person' in q.to)) return undefined
    const r = await replyTo({ id: `q${++n}`, kind: 'escalation', at: q.at, reason: q.reason, to: q.to })
    if (r.kind !== 'escalation' || r.decision === 'later') return undefined
    return { decision: r.decision, ...(r.note?.trim() ? { note: r.note.trim() } : {}), by: r.by }
  }
  return { ask, answer }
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
        inbox: { type: 'boolean' },
        port: { type: 'string' },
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

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2',
}

/** Serves the built app (dist/) and the HTTP API on this machine only. Returns once it is listening; the server keeps the process alive. */
async function ui(port: number): Promise<number> {
  const dist = fileURLToPath(new URL('../../dist/', import.meta.url))
  if (!existsSync(path.join(dist, 'index.html'))) { warn('gw: no built app found, run npm run build first'); return 1 }
  const { createApi } = await import('./api.ts')
  const { launcher } = await import('./launch.ts')
  const api = createApi({ launcher })
  const server = createServer((req, res) => api(req, res, () => {
    // Anything that is not a file in dist/ is a client-side route: serve the app.
    let asked = dist
    try { asked = path.join(dist, decodeURIComponent((req.url ?? '/').split(/[?#]/, 1)[0]!)) } catch { /* malformed: serve the app */ }
    const file = asked.startsWith(dist) && existsSync(asked) && statSync(asked).isFile() ? asked : path.join(dist, 'index.html')
    res.setHeader('content-type', MIME[path.extname(file)] ?? 'application/octet-stream')
    res.end(readFileSync(file))
  }))
  return new Promise((done) => {
    server.on('error', (e) => { warn(`gw: cannot listen on 127.0.0.1:${port}: ${e.message}`); done(1) })
    server.listen(port, '127.0.0.1', () => { say(`http://127.0.0.1:${port}`); done(0) })
  })
}

async function main(argv: string[]): Promise<number> {
  const args = parse(argv)
  if (!args) return 1
  const [command, file] = args.positionals
  const { json, yes, inbox: useInbox } = args.values
  if (command === 'ui') {
    const port = Number(args.values.port ?? 4317)
    if (!Number.isInteger(port) || port < 0 || port > 65535) { warn(`gw: bad port "${args.values.port}"\n${USAGE}`); return 1 }
    return ui(port)
  }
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
  const terminalIo = terminal()
  const { close } = terminalIo
  if (!yes && (cost.usd === null || cost.usd > CONFIRM_ABOVE_USD)) {
    warn(`Cost ceiling: ${ceilingText}`)
    if (!(await terminalIo.ask(cost.usd === null ? 'Run with no spending ceiling?' : `Run with a ceiling above $${CONFIRM_ABOVE_USD}?`))) { warn('Not run.'); close(); return 1 }
  }

  const folder = createRun(path.join(repo, '.gw/runs'), routine)
  const host = pickHost(harness, args.values['claude-bin'], args.values['agy-bin'])
  const { ask, answer } = useInbox ? inbox(folder.dir) : terminalIo
  const executor = createExecutor({ repo, home: homedir(), run: folder, routine, host, ask, answer, harness, judgeUsd: JUDGE_USD })

  if (useInbox) {
    // The app that started this run may go away; a closed pipe must not end a run that is waiting on a question.
    process.stdout.on('error', () => {}); process.stderr.on('error', () => {})
    writeFileSync(path.join(folder.dir, 'pid'), String(process.pid))
    say(JSON.stringify({ started: folder.id, dir: folder.dir }))
  }
  if (!json) { say(`Run ${folder.id}\nFolder ${folder.dir}\nWatch  ${CANVAS}/?run=${folder.id}\nHarness ${harness}\nCost ceiling: ${ceilingText}`) }
  let lastEscalation: { at: string; reason: string } | undefined
  let stopped = false
  const emit = (e: RunEvent) => {
    if (stopped) return
    if (e.type === 'escalation') lastEscalation = { at: e.at, reason: e.reason }
    folder.append(e)
  }
  if (useInbox) process.on('SIGTERM', () => {
    if (stopped) return // the group signal below reaches us too
    // Stop from the app: log it once, end the log, and take the session processes with us (we lead our own process group when started by the launcher).
    stopped = true
    folder.append({ type: 'exit', at: routine.name, state: 'failed', reason: 'stopped from the app' })
    folder.append({ type: 'end', state: 'failed' })
    try { process.kill(-process.pid, 'SIGTERM') } catch { /* not a group leader */ }
    process.exit(EXIT.failed)
  })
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
  // Not a top-level await: `gw ui` imports the API, which imports `roleIssues` back from this module, and would wait on us forever.
  void main(process.argv.slice(2)).then((code) => { process.exitCode = code })
}
