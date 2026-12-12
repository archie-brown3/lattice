#!/usr/bin/env node
// The `graph` CLI: validate, inspect, edit or run a routine file.
// Exit codes: 0 done, 2 limit, 3 waiting, 4 paused, 1 failed or refused.
import { appendFileSync, existsSync, mkdtempSync, statSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { ceiling } from '../core/ceiling.ts'
import { HARNESSES, type Harness, type QuestionItem, type Reply } from '../api-types.ts'
import { EFFORTS, type Effort } from '../core/model.ts'
import { formatFailureForCopy, type FailureInfo } from '../core/failures.ts'
import { formatRunEventLine, formatTranscriptLine } from '../core/log-format.ts'
import type { Edit, Place } from '../core/edit.ts'
import type { Answer, Block, Escalation, Routine } from '../core/model.ts'
import { run, type RunEvent } from '../core/run.ts'
import { validate, type Issue } from '../core/validate.ts'
import { editable, editFile, newFile, type EditOutcome } from './edit-file.ts'
import { createExecutor, referencedRoles } from './executor.ts'
import * as agyHost from './host-agy.ts'
import * as claudeHost from './host-claude.ts'
import * as herdrHost from './host-herdr.ts'
import { walk } from '../core/walk.ts'
import * as codexHost from './host-codex.ts'
import * as piHost from './host-pi.ts'
import type { Host } from './host-claude.ts'
import { snapshotRoles } from './role-kit.ts'
import { loadCalls, loadRoutine } from './routines.ts'
import { createRun, type RunFolder } from './run-folder.ts'
import { addEnvironment, getEnvironment, listEnvironments, pingEnvironment, removeEnvironment } from './environments.ts'
import { addProject, listProjects, listRoutines, projectPath, removeProject, seedRoles } from './projects.ts'

const CONFIRM_ABOVE_USD = 5 // default, review
const JUDGE_USD = 0.25 // default, review: the cap on one judge session
const CANVAS = 'http://localhost:5173'
const STOP_GRACE_MS = 2000 // default, review: how long Stop waits for the runner to wind down before writing its own stop lines
const EXIT = { done: 0, limit: 2, waiting: 3, paused: 4, failed: 1 } as const
const MODEL_FILE = fileURLToPath(new URL('../core/model.ts', import.meta.url))
const README_FILE = fileURLToPath(new URL('../../README.md', import.meta.url))
const SKILL_FILE = fileURLToPath(new URL('../../skills/lattice/SKILL.md', import.meta.url))
const USAGE =
  'usage: graph validate <file> [--json]\n' +
  '       graph run <file> [--yes] [--json] [--inbox] [--verbose] [--harness claude|agy|pi|codex] [--host headless|herdr] [--model <model>] [--effort off|minimal|low|medium|high|xhigh|max] [--claude-bin <path>] [--agy-bin <path>] [--pi-bin <path>] [--codex-bin <path>] [--herdr-bin <path>]\n' +
  '                 (any of --claude-bin, --agy-bin, --pi-bin, --codex-bin or --herdr-bin marks the run dry)\n' +
  '       graph ui [--port 4317] [--host 127.0.0.1] [--token <secret>] [--allow-host <host>]\n' +
  '       graph env list|add|rm|ping ...\n' +
  '       graph project list [--json]\n' +
  '       graph project add [dir] [--json]\n' +
  '       graph project rm <id> [--json]\n' +
  '       graph ls [dir | project-id] [--json]\n' +
  '       graph new <file.json> [--name <name>] [--json]\n' +
  '       graph delete <file.json> [--json]   (only a routine under .lattice/routines)\n' +
  '       graph show <file> [--json]\n' +
  '       graph add <file> <block-json | -> [--in <id> [--branch <n> | --case <name|else>] | --after <id> | --before <id>] [--force] [--json]\n' +
  '       graph wrap <file> <id,id,...> <block-json | -> [--force] [--json]\n' +
  '       graph set <file> <id | @routine> <path> [<value> | -] [--unset] [--force] [--json]\n' +
  '       graph rm <file> <id> [--force] [--json]\n' +
  `Block and field shapes: ${README_FILE} (Routine reference), typed in ${MODEL_FILE}\n` +
  `Designing loops (agent skill): ${SKILL_FILE}\n`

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
  const ask = async (text: string, at = 'run'): Promise<boolean> => {
    const r = await replyTo({ id: `q${++n}`, kind: 'approve', at, text })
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

/** Checks that every role, skill, and hook referenced by the routine can be snapshotted cleanly. */
export function roleIssues(repo: string, r: Routine, home = homedir()): Issue[] {
  const roles = referencedRoles(r)
  if (roles.length === 0) return []
  const tmp = mkdtempSync(path.join(tmpdir(), 'lattice-validate-'))
  try {
    snapshotRoles({ repo, home, runDir: tmp, roles })
    return []
  } catch (e) {
    return [{ level: 'error', at: r.name, rule: 'role-missing', message: (e as Error).message }]
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
}

/** The project a routine belongs to: the folder holding the .lattice/ the file sits under; process.cwd() when it sits under none. */
export function projectOf(file: string): string {
  for (let d = path.dirname(path.resolve(file)); ; d = path.dirname(d)) {
    if (path.basename(d) === '.lattice') return path.dirname(d)
    if (path.dirname(d) === d) return process.cwd()
  }
}

/**
 * The last words of a crashed outer harness: a `system`, an `exit` carrying the failure and an `end`,
 * so the app shows a failure banner and a copyable error instead of a run that looks stuck.
 */
export function recordRunnerCrash(folder: RunFolder, e: unknown): void {
  const rawError = (e as Error)?.stack || String(e)
  const failure: FailureInfo = { code: 'runner-crash', source: 'outer-harness', summary: 'Outer harness crashed', rawError }
  const events: RunEvent[] = [
    { type: 'system', level: 'error', message: 'The outer harness crashed', code: 'runner-crash', detail: rawError },
    { type: 'exit', at: 'run', state: 'failed', reason: failure.summary, failure },
    { type: 'end', state: 'failed' },
  ]
  for (const event of events) {
    try {
      folder.append(event)
      folder.appendHarnessLog(formatRunEventLine({ at: new Date().toISOString(), event }).text)
    } catch { /* the run folder itself is unwritable, so nothing more can be said */ }
  }
}

function parse(argv: string[]) {
  try {
    return parseArgs({
      args: argv, allowPositionals: true,
      options: {
        json: { type: 'boolean' },
        verbose: { type: 'boolean', short: 'v' },
        yes: { type: 'boolean' },
        inbox: { type: 'boolean' },
        port: { type: 'string' },
        host: { type: 'string' },
        token: { type: 'string' },
        'allow-host': { type: 'string', multiple: true },
        ssh: { type: 'string' },
        force: { type: 'boolean' },
        unset: { type: 'boolean' },
        in: { type: 'string' },
        after: { type: 'string' },
        before: { type: 'string' },
        branch: { type: 'string' },
        case: { type: 'string' },
        name: { type: 'string' },
        harness: { type: 'string' },
        model: { type: 'string' },
        effort: { type: 'string' },
        'claude-bin': { type: 'string' },
        'agy-bin': { type: 'string' },
        'pi-bin': { type: 'string' },
        'codex-bin': { type: 'string' },
        'herdr-bin': { type: 'string' },
      },
    })
  } catch (e) { warn(`graph: ${(e as Error).message}\n${USAGE}`) }
}

function pickHost(harness: Harness, bins: Partial<Record<Harness, string>>): Host {
  const base = { claude: claudeHost, agy: agyHost, pi: piHost, codex: codexHost }[harness]
  const bin = bins[harness]
  return bin
    ? { start: (spec) => base.start({ ...spec, bin }), resume: (id, spec) => base.resume(id, { ...spec, bin }) }
    : base
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2',
}

const LOOPBACK = /^(127\.0\.0\.1|localhost|::1)$/i

/** Serves the built app (dist/) and the HTTP API. Non-loopback binds or remote hosts require a token. */
async function ui(o: { port: number; host: string; token?: string; allowHosts: string[] }): Promise<number> {
  if ((!LOOPBACK.test(o.host) || o.allowHosts.length > 0) && !o.token) {
    warn('graph: refusing to expose the API remotely without an access token; pass --token <secret> or set LATTICE_TOKEN')
    return 1
  }
  const dist = fileURLToPath(new URL('../../dist/', import.meta.url))
  if (!existsSync(path.join(dist, 'index.html'))) { warn('graph: no built app found, run npm run build first'); return 1 }
  const { createApi } = await import('./api.ts')
  const { launcher } = await import('./launch.ts')
  const api = createApi({ launcher, token: o.token, allowHosts: o.allowHosts, bindHost: o.host })
  const server = createServer((req, res) => api(req, res, () => {
    // Anything that is not a file in dist/ is a client-side route: serve the app.
    let asked = dist
    try { asked = path.join(dist, decodeURIComponent((req.url ?? '/').split(/[?#]/, 1)[0]!)) } catch { /* malformed: serve the app */ }
    const file = asked.startsWith(dist) && existsSync(asked) && statSync(asked).isFile() ? asked : path.join(dist, 'index.html')
    res.setHeader('content-type', MIME[path.extname(file)] ?? 'application/octet-stream')
    res.end(readFileSync(file))
  }))
  return new Promise((done) => {
    server.on('error', (e) => { warn(`graph: cannot listen on ${o.host}:${o.port}: ${e.message}`); done(1) })
    server.listen(o.port, o.host, () => { say(`http://${o.host}:${o.port}`); done(0) })
  })
}

type Opts = NonNullable<ReturnType<typeof parse>>['values']

function printIssues(issues: Issue[]) {
  for (const i of issues) say(`${i.level} ${i.rule} at ${i.at}: ${i.message}`)
}

/** Everything wrong with a routine before it runs: the validator, then its callees (loaded, checked, cycle-free) and the roles of all of them. `self` is the routine's own path from the project folder. */
export async function checkRoutine(repo: string, routine: Routine, self?: string): Promise<{ issues: Issue[]; calls: Record<string, Routine> }> {
  const base = validate(routine)
  if (base.some((i) => i.rule === 'shape')) return { issues: base, calls: {} }
  const { calls, issues: callIssues } = await loadCalls(routine, repo, self)
  const roles = [routine, ...Object.values(calls)].flatMap((r) => roleIssues(repo, r))
  return { issues: [...base, ...callIssues, ...roles], calls }
}
const selfOf = (repo: string, file: string) => path.relative(repo, path.resolve(file))

function showBlocks(blocks: Block[], depth = 0) {
  const pad = '  '.repeat(depth)
  for (const b of blocks) {
    say(`${pad}${b.kind} ${b.id}${b.title ? ` — ${b.title}` : ''}`)
    if (b.kind === 'loop' || b.kind === 'map') showBlocks(b.body, depth + 1)
    else if (b.kind === 'parallel') {
      b.branches.forEach((branch, n) => { say(`${pad}  [${n}]`); showBlocks(branch, depth + 2) })
    } else if (b.kind === 'branch') {
      for (const [k, list] of Object.entries(b.cases)) { say(`${pad}  [case ${k}]`); showBlocks(list, depth + 2) }
      if (b.else) { say(`${pad}  [else]`); showBlocks(b.else, depth + 2) }
    }
  }
}

async function runShow(file: string, json?: boolean): Promise<number> {
  let routine: Routine
  try { routine = await loadRoutine(file) } catch (e) { warn(`graph: cannot load ${file}: ${(e as Error).message}`); return 1 }
  const { issues } = await checkRoutine(projectOf(file), routine, selfOf(projectOf(file), file))
  const ok = !issues.some((i) => i.level === 'error')
  if (json) say(JSON.stringify({ ok, editable: editable(file), issues, routine }))
  else {
    if (!issues.some((i) => i.rule === 'shape')) showBlocks(routine.blocks)
    printIssues(issues)
  }
  return 0
}

function finishEdit(file: string, out: EditOutcome, json?: boolean): number {
  if (json) say(JSON.stringify(out))
  else {
    say(out.written ? `wrote ${file}` : `refused: ${out.error}`)
    printIssues(out.issues)
  }
  return out.written ? 0 : 1
}

function readBlock(raw: string): { block: Block } | { error: string } {
  const text = raw === '-' ? readFileSync(0, 'utf8') : raw
  try { return { block: JSON.parse(text) as Block } } catch (e) {
    return { error: `block is not valid JSON (${(e as Error).message}); pass a JSON object or - for stdin` }
  }
}

function parseSetValue(raw: string): unknown {
  try { return JSON.parse(raw) } catch { return raw }
}

function runEdit(command: string, rest: string[], v: Opts): number {
  const [file, a, b, ...tail] = rest
  if (!file) { warn(USAGE); return 1 }
  const fail = (error: string) => finishEdit(file, { written: false, ok: false, issues: [], introduced: [], error }, v.json)

  if (command === 'new') {
    if (a !== undefined) { warn(USAGE); return 1 }
    const out = newFile(file, v.name)
    // A new project gets roles to start from, as the app gives a folder it adds (ADR 0002).
    if (out.written && path.basename(path.dirname(path.dirname(path.resolve(file)))) === '.lattice') seedRoles(projectOf(file))
    return finishEdit(file, out, v.json)
  }
  if (command === 'add') {
    if (a === undefined || b !== undefined) { warn(USAGE); return 1 }
    if (v.branch !== undefined) {
      if (!/^\d+$/.test(v.branch)) { warn(`graph: --branch must be a non-negative integer\n${USAGE}`); return 1 }
      if (v.in === undefined) { warn(`graph: --branch requires --in <id>\n${USAGE}`); return 1 }
    }
    const parsed = readBlock(a)
    if ('error' in parsed) return fail(parsed.error)
    const at: Place = {
      ...(v.in !== undefined ? { in: v.in } : {}),
      ...(v.branch !== undefined ? { branch: Number(v.branch) } : {}),
      ...(v.case !== undefined ? { case: v.case } : {}),
      ...(v.after !== undefined ? { after: v.after } : {}),
      ...(v.before !== undefined ? { before: v.before } : {}),
    }
    return finishEdit(file, editFile(file, { op: 'add', block: parsed.block, at }, { force: v.force }), v.json)
  }
  if (command === 'wrap') {
    if (a === undefined || b === undefined || tail.length > 0) { warn(USAGE); return 1 }
    const parsed = readBlock(b)
    if ('error' in parsed) return fail(parsed.error)
    const ids = a.split(',').map((s) => s.trim()).filter(Boolean)
    return finishEdit(file, editFile(file, { op: 'wrap', ids, into: parsed.block }, { force: v.force }), v.json)
  }
  if (command === 'set') {
    if (a === undefined || b === undefined) { warn(USAGE); return 1 }
    if (v.unset) {
      if (tail.length > 0) { warn(`graph: cannot give a value with --unset\n${USAGE}`); return 1 }
      return finishEdit(file, editFile(file, { op: 'set', target: a, path: b }, { force: v.force }), v.json)
    }
    if (tail.length === 0) { warn(`graph: set requires a <value> (or - for stdin), or --unset\n${USAGE}`); return 1 }
    const raw = tail.length === 1 && tail[0] === '-' ? readFileSync(0, 'utf8') : tail.join(' ')
    const edit: Edit = { op: 'set', target: a, path: b, value: parseSetValue(raw) }
    return finishEdit(file, editFile(file, edit, { force: v.force }), v.json)
  }
  if (command === 'rm') {
    if (a === undefined || b !== undefined) { warn(USAGE); return 1 }
    return finishEdit(file, editFile(file, { op: 'rm', id: a }, { force: v.force }), v.json)
  }
  warn(USAGE)
  return 1
}

function runProject(rest: string[], json?: boolean): number {
  const [sub, arg, extra] = rest
  if (extra !== undefined) { warn(USAGE); return 1 }
  if (sub === 'list') {
    if (arg !== undefined) { warn(USAGE); return 1 }
    const list = listProjects()
    if (json) say(JSON.stringify(list))
    else if (list.length === 0) say('(no projects registered)')
    else for (const p of list) say(`${p.id}\t${p.path}${p.missing ? '\t[missing]' : ''}`)
    return 0
  }
  if (sub === 'add') {
    try {
      const added = addProject(arg ?? process.cwd())
      if (json) say(JSON.stringify(added))
      else say(`added ${added.id} (${added.path})`)
      return 0
    } catch (e) {
      warn(`graph: ${(e as Error).message}`)
      return 1
    }
  }
  if (sub === 'rm') {
    if (!arg) { warn(USAGE); return 1 }
    const found = listProjects().find((p) => p.id === arg)
    if (!found) { warn(`graph: no project "${arg}"; run graph project list`); return 1 }
    removeProject(arg)
    if (json) say(JSON.stringify({ removed: arg }))
    else say(`removed ${arg} (folder untouched)`)
    return 0
  }
  warn(USAGE)
  return 1
}

function runLs(rest: string[], json?: boolean): number {
  const [arg, extra] = rest
  if (extra !== undefined) { warn(USAGE); return 1 }
  const dir = arg ? (projectPath(arg) ?? path.resolve(arg)) : process.cwd()
  if (!existsSync(dir)) { warn(`graph: folder does not exist: ${dir}`); return 1 }
  const list = listRoutines(dir)
  if (json) say(JSON.stringify(list))
  else if (list.length === 0) say('(no routines)')
  else for (const r of list) say(`${r.file}\t${r.name}${r.errors > 0 ? `\t[${r.errors} error${r.errors > 1 ? 's' : ''}]` : ''}`)
  return 0
}

function runDelete(rest: string[], json?: boolean): number {
  const [file, extra] = rest
  if (!file || extra !== undefined) { warn(USAGE); return 1 }
  if (!file.endsWith('.json')) { warn(`graph: ${file} is not a .json routine; delete only removes editable .json routines`); return 1 }
  const full = path.resolve(file)
  if (!existsSync(full)) { warn(`graph: ${file} does not exist`); return 1 }
  // Delete reaches a file on disk, so it only ever touches what the app would edit: a routine under .lattice/routines.
  const dir = path.dirname(full)
  if (path.basename(dir) !== 'routines' || path.basename(path.dirname(dir)) !== '.lattice') {
    warn(`graph: ${file} is not in a .lattice/routines folder; delete only removes routines, and left the file alone`)
    return 1
  }
  if (!editable(full)) { warn(`graph: ${file} is not an editable .json routine; fix it by hand or remove it yourself`); return 1 }
  rmSync(full)
  if (json) say(JSON.stringify({ deleted: file }))
  else say(`deleted ${file}`)
  return 0
}

async function runEnv(rest: string[], v: Opts): Promise<number> {
  const [sub, a, b, extra] = rest
  if (sub === 'list') {
    if (a !== undefined) { warn(USAGE); return 1 }
    const list = listEnvironments()
    if (v.json) say(JSON.stringify(list))
    else for (const e of list) say(`${e.id}\t${e.name}${e.url ? `\t${e.url}` : '\t(local)'}`)
    return 0
  }
  if (sub === 'add') {
    if (!a || !b || extra !== undefined) { warn('usage: graph env add <name> <url> [--token <secret>] [--ssh <target>] [--json]'); return 1 }
    try {
      const added = addEnvironment({ name: a, url: b, token: v.token, ssh: v.ssh })
      if (v.json) say(JSON.stringify(added))
      else say(`added ${added.id} (${added.url})`)
      return 0
    } catch (e) { warn(`graph: ${(e as Error).message}`); return 1 }
  }
  if (sub === 'rm') {
    if (!a || b !== undefined) { warn('usage: graph env rm <id> [--json]'); return 1 }
    try {
      removeEnvironment(a)
      if (v.json) say(JSON.stringify({ removed: a }))
      else say(`removed ${a}`)
      return 0
    } catch (e) { warn(`graph: ${(e as Error).message}`); return 1 }
  }
  if (sub === 'ping') {
    if (!a || b !== undefined) { warn('usage: graph env ping <id> [--json]'); return 1 }
    if (a === 'local') {
      if (v.json) say(JSON.stringify({ id: 'local', online: true }))
      else say('local: online')
      return 0
    }
    const found = getEnvironment(a)
    if (!found) { warn(`graph: no environment "${a}"; run graph env list`); return 1 }
    const res = await pingEnvironment(found)
    if (v.json) say(JSON.stringify({ id: a, ...res }))
    else say(res.online ? `${a}: online (${res.info?.hostname}, ${res.info?.platform})` : `${a}: offline (${res.error})`)
    return res.online ? 0 : 1
  }
  warn(USAGE)
  return 1
}

async function main(argv: string[]): Promise<number> {
  const args = parse(argv)
  if (!args) return 1
  const [command, file] = args.positionals
  const { json, yes, inbox: useInbox } = args.values
  if (command === 'ui') {
    const port = Number(args.values.port ?? 4317)
    if (!Number.isInteger(port) || port < 0 || port > 65535) { warn(`graph: bad port "${args.values.port}"\n${USAGE}`); return 1 }
    const host = args.values.host ?? '127.0.0.1'
    const token = (args.values.token ?? process.env.LATTICE_TOKEN)?.trim() || undefined
    const envHosts = (process.env.LATTICE_ALLOW_HOSTS ?? '').split(',').map((s) => s.trim()).filter(Boolean)
    const allowHosts = [...(args.values['allow-host'] ?? []).flatMap((s) => s.split(',')).map((s) => s.trim()).filter(Boolean), ...envHosts]
    return ui({ port, host, token, allowHosts })
  }
  if (command === 'env') return runEnv(args.positionals.slice(1), args.values)
  if (command === 'project') return runProject(args.positionals.slice(1), json)
  if (command === 'ls') return runLs(args.positionals.slice(1), json)
  if (command === 'delete') return runDelete(args.positionals.slice(1), json)
  if (command === 'show') {
    if (!file || args.positionals.length > 2) { warn(USAGE); return 1 }
    return runShow(file, json)
  }
  if (command === 'new' || command === 'add' || command === 'wrap' || command === 'set' || command === 'rm') {
    return runEdit(command, args.positionals.slice(1), args.values)
  }
  if ((command !== 'validate' && command !== 'run') || !file) { warn(USAGE); return 1 }

  const rawHarness = args.values.harness ?? 'claude'
  if (!(HARNESSES as readonly string[]).includes(rawHarness)) {
    warn(`graph: unknown harness "${rawHarness}" (expected ${HARNESSES.join(', ')})\n${USAGE}`)
    return 1
  }
  const harness = rawHarness as Harness
  const rawEffort = args.values.effort
  if (rawEffort !== undefined && !(EFFORTS as readonly string[]).includes(rawEffort)) {
    warn(`graph: unknown effort "${rawEffort}" (expected ${EFFORTS.join(', ')})\n${USAGE}`)
    return 1
  }
  const effort = rawEffort as Effort | undefined
  const model = args.values.model?.trim() || undefined
  const verbose = args.values.verbose ?? false

  let routine: Routine
  try { routine = await loadRoutine(file) } catch (e) { warn(`graph: cannot load ${file}: ${(e as Error).message}`); return 1 }

  const repo = projectOf(file)
  const { issues, calls } = await checkRoutine(repo, routine, selfOf(repo, file))
  const ok = !issues.some((i) => i.level === 'error')
  const cost = ok ? ceiling(routine, JUDGE_USD, calls) : undefined // a routine that fails its checks has no meaningful ceiling
  const ceilingText = !cost ? '' : cost.usd === null ? `unbounded (no dollar budget on ${cost.unbounded.join(', ')})` : `$${cost.usd}`
  if (command === 'validate' || !cost) {
    if (json) say(JSON.stringify({ ok, issues, ...(cost ? { ceiling: cost } : {}) }))
    else { printIssues(issues); if (cost) say(`Cost ceiling: ${ceilingText}`) }
    return ok ? 0 : 1
  }
  if (!json) printIssues(issues)

  // Check before the first command, including costly evals and steps in child routines.
  const sessionHost = args.values.host ?? 'headless'
  if (sessionHost !== 'herdr' && sessionHost !== 'headless') { warn('Expected --host headless or herdr'); return 1 }
  const herdrBin = args.values['herdr-bin']
  let usesHerdr = false
  let unmetered = false
  for (const r of [routine, ...Object.values(calls)]) {
    for (const { block, parents } of walk(r.blocks)) {
      if (block.kind !== 'step' || block.run.kind !== 'agent') continue
      const a = block.run
      const interactive = (a.host ?? sessionHost) === 'herdr'
      if (interactive) {
        usesHerdr = true
        const unavailable = herdrBin ? undefined : herdrHost.herdrUnavailable()
        if (unavailable) { warn(unavailable); return 1 }
        if (a.session === 'resume') { warn(`Herdr needs a fresh session for ${block.id}.`); return 1 }
      }
      if (!interactive && (a.harness ?? harness) !== 'codex') continue
      unmetered = true
      if (a.budget?.turns !== undefined || a.budget?.usd !== undefined || parents.some(p => p.limits.usd !== undefined)) {
        warn(`Herdr and Codex support time and iteration limits only. Check ${block.id}.`)
        return 1
      }
    }
  }

  const terminalIo = terminal()
  const { close } = terminalIo
  if (!yes && (cost.usd === null || cost.usd > CONFIRM_ABOVE_USD)) {
    warn(`Cost ceiling: ${ceilingText}`)
    if (!(await terminalIo.ask(cost.usd === null ? 'Run with no spending ceiling?' : `Run with a ceiling above $${CONFIRM_ABOVE_USD}?`))) { warn('Not run.'); close(); return 1 }
  }

  const folder = createRun(path.join(repo, '.lattice/runs'), routine)
  const bins = { claude: args.values['claude-bin'], agy: args.values['agy-bin'], pi: args.values['pi-bin'], codex: args.values['codex-bin'] }
  const hosts: Record<Harness, Host> = {
    claude: pickHost('claude', bins),
    agy: pickHost('agy', bins),
    pi: pickHost('pi', bins),
    codex: pickHost('codex', bins),
  }
  const herdr = (kind: Harness): Host => ({
    start: spec => herdrHost.start({ ...spec, bin: herdrBin }, kind), resume: herdrHost.resume,
  })
  const host = hosts[harness]
  const { ask, answer } = useInbox ? inbox(folder.dir) : terminalIo
  // Under --verbose the agent's and the commands' own output streams to the terminal, one formatted line at a time.
  // Chunks split anywhere, so each stream keeps its unfinished tail until the newline arrives.
  const buffers = new Map<string, string>()
  const onStream = (e: { stream: string; label: string; kind: 'stdout' | 'stderr' | 'command'; chunk: string }) => {
    if (!verbose || json) return
    const lines = ((buffers.get(e.stream) ?? '') + e.chunk).split('\n')
    buffers.set(e.stream, lines.pop() ?? '')
    for (const raw of lines) {
      // The agent's transcript is structured JSONL: format it, and skip the events the formatter marks as noise
      // (pi streaming deltas, turn bookkeeping), so a real session does not flood the terminal with raw JSON.
      if (e.kind === 'stdout') {
        const formatted = formatTranscriptLine(raw)
        if (!formatted) continue
        const text = `[${e.label}] ${formatted.text}`
        if (formatted.kind === 'error') warn(text)
        else say(text)
        continue
      }
      // A command's output and a harness's stderr are the user's own text: print them verbatim under the stream's
      // label, so a JSON line from `vitest --reporter=json` or `printf` is neither dropped nor rewritten.
      const text = raw.trim()
      if (!text) continue
      const line = `[${e.label}] ${text}`
      // A harness's stderr is worth looking at even as a plain line; a command's output is not an error by itself.
      if (e.kind === 'stderr') warn(line)
      else say(line)
    }
  }
  // Once per run, however many steps, judges and child runs hit it.
  let warned = false
  const warnOnce = (message: string) => { if (!warned) warn(message); warned = true }
  const inner = createExecutor({ repo, home: homedir(), run: folder, routine, host, hosts, sessionHost, herdr, ask, answer, harness, model, effort, judgeUsd: JUDGE_USD, calls, onStream, warn: warnOnce })
  // What the run has spent so far, failed attempts and judges included, so a Stop can still say it.
  let spent = 0
  const usdOf = (e: unknown) => (typeof (e as { usd?: unknown })?.usd === 'number' ? (e as { usd: number }).usd : 0)
  const tally = async <T extends { usd?: number }>(p: Promise<T>): Promise<T> => {
    try { const r = await p; spent += r.usd ?? 0; return r } catch (e) { spent += usdOf(e); throw e }
  }
  const executor: typeof inner = {
    ...inner,
    step: (s, ctx) => tally(inner.step(s, ctx)),
    judge: (c, seen, signal) => tally(inner.judge(c, seen, signal)),
    ...(inner.call ? { call: (c: Parameters<NonNullable<typeof inner.call>>[0], ctx: Parameters<NonNullable<typeof inner.call>>[1]) => tally(inner.call!(c, ctx)) } : {}),
  }

  // Every run records its process, so the app shows a run started in a terminal as running and can stop it.
  writeFileSync(path.join(folder.dir, 'pid'), String(process.pid))
  if (useInbox) {
    // The app that started this run may go away; a closed pipe must not end a run that is waiting on a question.
    process.stdout.on('error', () => {}); process.stderr.on('error', () => {})
    say(JSON.stringify({ started: folder.id, dir: folder.dir }))
  }
  if (!json) { say(`Run ${folder.id}\nFolder ${folder.dir}\nWatch  ${CANVAS}/?run=${folder.id}\nHarness ${harness}\nCost ceiling: ${ceilingText}`) }
  let lastEscalation: { at: string; reason: string } | undefined
  let stopping = false // Stop from the app: the signal is aborted and the runner is winding down
  let stopped = false // the stop lines are written; nothing more reaches the log
  /** Writes one event to log.jsonl and the same words to harness.log; returns the line the terminal shows. */
  const record = (e: RunEvent) => {
    folder.append(e)
    const line = formatRunEventLine({ at: new Date().toISOString(), event: e })
    folder.appendHarnessLog(line.text)
    return line
  }
  const emit = (e: RunEvent) => {
    if (stopped || (stopping && e.type === 'end')) return // the stop writes its own last two lines
    if (e.type === 'escalation') lastEscalation = { at: e.at, reason: e.reason }
    const line = record(e)
    if (json) return
    if (line.level === 'error') warn(line.text)
    else say(line.text)
    // One copyable block: code, summary, step, harness, run folder, the error and its stderr tail.
    if (e.type === 'exit' && e.failure) warn(formatFailureForCopy(e.failure, { runId: folder.id, runDir: folder.dir }))
  }
  const stop = new AbortController()
  let stopNow!: () => void
  const stopRequested = new Promise<void>((r) => { stopNow = r })
  const requestStop = () => {
    if (stopping) return // the group signal below reaches us too
    stopping = true
    stop.abort() // the runner ends its steps and any child runs cancelled, which kills their sessions
    stopNow()
  }
  process.on('SIGTERM', requestStop)
  if (usesHerdr) process.on('SIGINT', requestStop)
  record({ type: 'start', dry: !!herdrBin || Object.values(bins).some(Boolean) })
  try {
    // The runner is the only writer of log.jsonl, through the run folder's one appender.
    const running = run(routine, executor, emit, { signal: stop.signal })
    // A question nobody can answer must not hold the stop, so the runner gets a grace period to wind down.
    const grace = stopRequested.then(() => Promise.race([running.catch(() => {}), new Promise((r) => setTimeout(r, STOP_GRACE_MS))]))
    const result = await Promise.race([running, grace.then(() => undefined)])
    if (stopping) {
      stopped = true
      record({ type: 'exit', at: routine.name, state: 'failed', reason: 'stopped from the app' })
      record({ type: 'end', state: 'failed', usd: Math.round(spent * 1e6) / 1e6 })
      try { process.kill(-process.pid, 'SIGTERM') } catch { /* not a group leader: no sessions to take with us */ }
      process.exit(EXIT.failed)
    }
    if (!result) return 1
    if (json) {
      say(JSON.stringify({
        id: folder.id, dir: folder.dir, state: result.state, usd: result.usd, harness, host: sessionHost, ceiling: cost,
        ...(result.state === 'paused' && lastEscalation ? { paused: lastEscalation } : {}),
      }))
    } else {
      say(`Run ${result.state}. Spent $${result.usd.toFixed(4)}.` + (unmetered ? ' Excludes Codex and Herdr usage.' : ''))
    }
    return EXIT[result.state]
  } catch (e) {
    // The app reads the log: without these three lines a crashed runner looks like a run that never ended.
    recordRunnerCrash(folder, e)
    warn(`graph: the run crashed: ${(e as Error).message}`)
    return 1
  } finally { close() }
}

if (process.argv[1] && existsSync(process.argv[1]) && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  // Not a top-level await: `graph ui` imports the API, which imports `roleIssues` back from this module, and would wait on us forever.
  void main(process.argv.slice(2)).then((code) => { process.exitCode = code })
}
