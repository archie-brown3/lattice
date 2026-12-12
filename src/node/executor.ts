// The executor: the I/O half of the runner's one seam (`Executor` in core/run.ts). It turns a step
// into an attempt folder, a headless session and a validated result, snapshots roles once at start,
// fingerprints pinned paths, forwards escalations, and runs read-only judges with verified citations.
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, createWriteStream, existsSync, globSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { finished } from 'node:stream/promises'
import { leaves, resolve } from '../core/conditions.ts'
import { classifyContractFailure, classifyHostFailure, type FailureInfo } from '../core/failures.ts'
import type { SessionHost, AgentRun, Answer, Citation, Condition, Effort, Escalation, Loop, Result, Routine, Source, Step } from '../core/model.ts'
import { run, type Attempt, type Executor, type RunEvent } from '../core/run.ts'
import { walk } from '../core/walk.ts'
import type { Harness } from '../api-types.ts'
import type { Host, SessionOutcome, SessionSpec } from './host-claude.ts'
import { isClaudeAlias } from './host-pi.ts'
import { snapshotRoles, type RoleKit } from './role-kit.ts'
import { createRun, type RunFolder } from './run-folder.ts'

export type ExecutorDeps = {
  repo: string; run: RunFolder; routine: Routine
  host: Host // fallback host (claude, agy or pi, or a single fake in tests)
  /** Optional per-harness hosts so each agent step routes to its resolved harness. */
  hosts?: Partial<Record<Harness, Host>>
  sessionHost?: SessionHost
  herdr?: (harness: Harness) => Host
  /** `at` is the block asking, so the question can be shown against it. */
  ask: (question: string, at?: string) => Promise<boolean>
  answer?: (q: { at: string; key?: string; reason: string; to: Escalation['to'] }) => Promise<Answer | undefined>
  home?: string
  harness?: Harness
  model?: string
  effort?: Effort
  judgeUsd: number
  /** Something the person should hear that does not fail the run. */
  warn?: (message: string) => void
  calls?: Record<string, Routine> // every routine reachable by call, keyed by path.normalize(call.routine); Task F loads it
  kits?: Record<string, RoleKit> // given: reuse these role kits instead of snapshotting (child runs)
  /** Every chunk an inner harness or a command writes, for a live view. `stream` is the log stream id it belongs to. */
  onStream?: (e: { stream: string; label: string; kind: 'stdout' | 'stderr' | 'command'; chunk: string }) => void
}

export const DEFAULT_CONTEXT_TOKENS = 20_000 // default, review
const CHARS_PER_TOKEN = 4
const JUDGE_TOOLS = ['Read', 'Grep', 'Glob']
const JUDGE_MODEL = 'haiku' // default, review: a judge with no model must not fall back to the CLI default (Opus)
const RUNS_DENY = ['Read(./.lattice/runs/**)', 'Grep(./.lattice/runs/**)', 'Glob(./.lattice/runs/**)']
const JUDGE_SCHEMA = {
  type: 'object',
  properties: {
    score: { type: 'number' },
    reason: { type: 'string' },
    citations: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          source: { type: 'string', enum: ['file', 'transcript'] },
          path: { type: 'string' },
          line: { type: 'number' },
          quote: { type: 'string' },
        },
        required: ['source', 'path', 'quote'],
      },
    },
  },
  required: ['score', 'reason', 'citations'],
}
const DEFAULT_JUDGE_RULES =
  'You are a judge. Inspect the allowed evidence read-only and score the work against every criterion from 0 to 1, with a one-sentence reason.\n' +
  'Include at least one exact quote in `citations` copied verbatim from a file or transcript you are allowed to inspect. You never change anything.\n'
/** A command's output as the run keeps it: the whole thing is on disk under `commands/`. */
const COMMAND_TAIL = 128 * 1024

/**
 * Process groups of the commands still running. They are detached so an abort can stop a whole tree, which also
 * means nothing else would stop them: Ctrl-C, a SIGTERM or a crash of the run must take them with it.
 */
const liveCommands = new Set<number>()
let watched = false

const signalGroup = (pid: number) => {
  if (process.platform !== 'win32') {
    try { process.kill(-pid, 'SIGTERM'); return } catch { /* no group of its own: kill the process itself */ }
  }
  try { process.kill(pid, 'SIGTERM') } catch { /* already gone */ }
}

const stopLiveCommands = () => {
  for (const pid of liveCommands) signalGroup(pid)
  liveCommands.clear()
}

/**
 * A signal with no other handler would kill the run and leave its commands behind, so stop them first and then
 * re-raise the signal with its default disposition. When something else does handle it (the app's Stop installs
 * its own SIGTERM handler), the run is winding down already: leave the decision to that handler.
 */
const onSignal = (sig: 'SIGINT' | 'SIGTERM') => {
  stopLiveCommands()
  if (process.listenerCount(sig) > 1) return
  process.removeListener(sig, handlers[sig])
  process.kill(process.pid, sig)
}
const handlers = { SIGINT: () => onSignal('SIGINT'), SIGTERM: () => onSignal('SIGTERM') }

/** Watches the process the first time a command runs: a run must never leave work behind it. */
function watchCommands() {
  if (watched) return
  watched = true
  process.on('exit', stopLiveCommands)
  process.on('SIGINT', handlers.SIGINT)
  process.on('SIGTERM', handlers.SIGTERM)
}

type Cut = { source: string; kept: number; of: number }

/** Every unique role name referenced by agent steps and judge conditions in a routine. */
export function referencedRoles(r: Routine): string[] {
  const roles = new Set<string>()
  // `c` can be missing in agent-written JSON (a loop with no until): the validator reports that, so read nothing here.
  const fromCond = (c: Condition | undefined) => {
    if (c) for (const l of leaves(c)) if (l.kind === 'judge' && l.role) roles.add(l.role)
  }
  for (const { block } of walk(r.blocks)) {
    if (block.kind === 'step' && block.run.kind === 'agent') roles.add(block.run.role)
    if (block.kind === 'loop') fromCond(block.until)
    if (block.kind === 'gate') fromCond(block.pass)
    if (block.kind === 'branch' && typeof block.on !== 'string') fromCond(block.on)
    if ((block.kind === 'parallel' || block.kind === 'map') && typeof block.join === 'object') fromCond(block.join.best)
  }
  return [...roles]
}

const sha256 = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex')
const toPosix = (p: string) => p.split(path.sep).join('/')
const collapseWs = (s: string) => s.replace(/\s+/g, ' ').trim()

function walkFiles(dir: string, prefix: string, out: Record<string, string>) {
  if (!existsSync(dir)) return
  for (const entry of readdirSync(dir).sort()) {
    const full = path.join(dir, entry)
    const key = prefix ? `${prefix}/${entry}` : entry
    if (statSync(full).isDirectory()) walkFiles(full, key, out)
    else out[key] = sha256(full)
  }
}

function repoDocs(repo: string): Source[] {
  const seen = new Set<string>()
  const out: Source[] = []
  for (const name of ['CLAUDE.md', 'AGENTS.md']) {
    const full = path.join(repo, name)
    if (!existsSync(full)) continue
    // Deduplicate when AGENTS.md is a symlink to CLAUDE.md.
    const real = realpathSync(full)
    if (seen.has(real)) continue
    seen.add(real)
    out.push({ kind: 'file', path: name })
  }
  return out
}

function inside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate)
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

export function createExecutor(d: ExecutorDeps): Executor {
  const home = d.home ?? homedir()
  const answer = d.answer ?? (async () => undefined)
  const defaultHarness: Harness = d.harness ?? 'claude'
  const hostFor = (h: Harness): Host => d.hosts?.[h] ?? d.host
  /** `asked` is the model somebody chose, never a built-in default. */
  const warnDropped = (harness: Harness, asked: string | undefined) => {
    if (harness === 'pi' && asked && isClaudeAlias(asked)) d.warn?.(`pi ignores the Claude model '${asked}'; using pi's default`)
  }
  // Snapshot every referenced role (with its skills and hooks) once at run start.
  const callees = d.calls ?? {}
  const kits = d.kits ?? snapshotRoles({ repo: d.repo, home, runDir: d.run.dir, roles: [d.routine, ...Object.values(callees)].flatMap(referencedRoles) })
  if (Object.keys(callees).length > 0) writeFileSync(path.join(d.run.dir, 'calls.json'), JSON.stringify(callees, null, 2))

  const attempts = new Map<string, number>() // per step, across the whole run
  const sessions = new Map<string, string>() // a step's latest session id, per map item (`${key}${step}`)
  let judges = 0
  let cmdSeq = 0 // every command gets its own log, numbered in the order they ran

  /**
   * Runs a command with its output streamed to `commands/<n>-<label>.log`. Never throws: an abort, a crash
   * and a missing shell all come back as an exit code. `output` keeps the last 128 KB, and the whole of it is on disk.
   */
  const command = (cmd: string, signal?: AbortSignal, meta?: { at?: string; label?: string; emit?: (e: RunEvent) => void }) =>
    new Promise<{ code: number; output: string; logStream?: string }>((done) => {
      const label = meta?.label ?? cmd
      const { stream, file } = d.run.commandLog(meta?.label ?? meta?.at ?? 'cmd', ++cmdSeq)
      const id = meta?.at ?? stream
      const emit = meta?.emit
      emit?.({ type: 'command-log', id, label, stream })
      const sink = createWriteStream(file)
      // A log that cannot be written must not fail the run; the tail still reaches the verdict.
      sink.on('error', () => {})
      let output = ''
      let settled = false
      // detached on posix: the shell leads its own process group, so stopping it stops everything it started.
      // stdin is /dev/null: a command that reads stdin (`cat`, a REPL) must end at EOF, not wait on a pipe nobody closes.
      const child = spawn('sh', ['-c', `(${cmd}) 2>&1`], { cwd: d.repo, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] })
      const pid = child.pid
      if (pid !== undefined) {
        watchCommands()
        liveCommands.add(pid)
      }
      // Decode once, here: a pipe read can split a multi-byte character, and the log must not keep the pieces.
      child.stdout.setEncoding('utf8')
      const stop = () => {
        if (pid === undefined) return
        signalGroup(pid)
      }
      const onAbort = () => stop()
      if (signal?.aborted) stop()
      else signal?.addEventListener('abort', onAbort, { once: true })
      const settle = async (code: number) => {
        if (settled) return
        settled = true
        signal?.removeEventListener('abort', onAbort)
        if (pid !== undefined) liveCommands.delete(pid)
        sink.end()
        await finished(sink).catch(() => {})
        emit?.({ type: 'command-log', id, label, stream, exitCode: code })
        done({ code, output, logStream: stream })
      }
      child.stdout.on('data', (text: string) => {
        const next = output + text
        output = next.length > COMMAND_TAIL ? next.slice(-COMMAND_TAIL) : next
        d.onStream?.({ stream, label, kind: 'command', chunk: text })
        // A chatty command must not pile the whole log up in memory: let the file take it at its own pace.
        if (!sink.write(text)) { child.stdout.pause(); sink.once('drain', () => child.stdout.resume()) }
      })
      child.on('error', () => { void settle(1) })
      child.on('close', (code) => { void settle(code ?? 1) })
    })

  async function pin(l: Loop): Promise<Record<string, string>> {
    const hashes: Record<string, string> = {}
    const routineFile = path.join(d.run.dir, 'routine.json')
    if (existsSync(routineFile)) hashes['routine.json'] = sha256(routineFile)
    const callsFile = path.join(d.run.dir, 'calls.json')
    if (existsSync(callsFile)) hashes['calls.json'] = sha256(callsFile)
    walkFiles(path.join(d.run.dir, 'roles'), 'roles', hashes)
    for (const pattern of l.pin ?? []) {
      const matches = globSync(pattern, { cwd: d.repo }).sort()
      const found: string[] = []
      for (const m of matches) {
        const full = path.resolve(d.repo, m)
        if (!existsSync(full)) continue
        if (statSync(full).isDirectory()) {
          const nested: Record<string, string> = {}
          walkFiles(full, toPosix(m), nested)
          for (const [k, v] of Object.entries(nested)) { hashes[k] = v; found.push(k) }
        } else {
          const key = toPosix(m)
          hashes[key] = sha256(full)
          found.push(key)
        }
      }
      if (found.length === 0) hashes[pattern] = 'absent'
    }
    return hashes
  }

  async function agent(s: Step, a: AgentRun, ctx: Parameters<Executor['step']>[1]) {
    const n = (attempts.get(s.id) ?? 0) + 1
    attempts.set(s.id, n)
    const dir = d.run.attemptDir(s.id, n)
    const relDir = path.relative(d.run.dir, dir)
    const rel = (f: string) => path.join(relDir, f)
    const manifestFile = path.join(dir, 'manifest.json')
    // Step choices win over run-level defaults; each step routes to its resolved host.
    const stepHarness: Harness = a.harness ?? defaultHarness
    const sessionHost = a.host ?? d.sessionHost ?? 'headless'
    const stepHost = sessionHost === 'herdr' ? d.herdr?.(stepHarness) : hostFor(stepHarness)
    if (!stepHost) throw new Error('Herdr session host unavailable')
    const model = a.model ?? d.model
    const effort = a.effort ?? d.effort
    let spent = 0 // a failed attempt still spent money, so its error carries it

    // Said before anything slow happens, so a live view can follow the attempt folder while it works.
    ctx.emit?.({ type: 'attempt-start', step: s.id, n, dir: relDir, harness: stepHarness, ...(sessionHost === 'herdr' ? { host: sessionHost } : {}), ...(model ? { model } : {}) })

    /** The failed attempt: its classifier's failure, the spend so far, and whether it left a stderr file. */
    const failed = (failure: FailureInfo, o: { session?: string; ended?: string; status?: Result['status']; stderr?: boolean } = {}) => {
      const attempt: Attempt = {
        n,
        ...(o.session ? { session: o.session } : {}),
        usd: spent,
        dir: relDir,
        ended: o.ended ?? 'error',
        ...(o.status ? { status: o.status } : {}),
        error: failure.summary,
        failure,
        ...(o.stderr === false ? {} : { stderrPath: rel('stderr.log') }),
      }
      return Object.assign(new Error(failure.summary), { usd: spent, failure, attempt })
    }

    const kit = kits[a.role]
    if (!kit) {
      const failure = classifyContractFailure({ reason: `role "${a.role}" was not snapshotted`, at: s.id, attempt: n, harness: stepHarness, missingRole: true, logStream: `agent--${s.id}--${n}` })
      writeFileSync(manifestFile, JSON.stringify({ step: s.id, item: ctx.key || undefined, attempt: n, harness: stepHarness, role: a.role, ended: 'error', usd: 0, error: failure.rawError, failure }, null, 2))
      throw failed(failure, { stderr: false })
    }

    const settings = a.settings ?? 'isolated'
    const { text, sources, cut } = await assemble(kit, a, s, ctx.outputs, dir, settings, ctx.signal)
    const instructionsFile = path.join(dir, 'instructions.md')
    writeFileSync(instructionsFile, text)

    const sessionKey = `${ctx.key ?? ''}${s.id}`
    const prior = a.session === 'resume' ? sessions.get(sessionKey) : undefined // a falsy id means no earlier session: start fresh
    const prompt = promptFor(a, s, ctx.outputs)
    writeFileSync(path.join(dir, 'prompt.md'), prompt)
    const spec: SessionSpec = {
      cwd: d.repo, prompt, instructionsFile, settings,
      ...((sessionHost === 'herdr' || stepHarness === 'codex') && a.readonly ? { readonly: { deny: [] } } : {}),
      pluginDir: settings === 'isolated' ? kit.pluginDir : undefined,
      hooks: settings === 'isolated' && Object.keys(kit.hooksJson).length > 0 ? kit.hooksJson : undefined,
      model, effort, budget: a.budget, transcript: path.join(dir, 'transcript.jsonl'),
      stderrFile: path.join(dir, 'stderr.log'),
      onOutput: (stream, chunk) => d.onStream?.({
        stream: `${stream === 'stderr' ? 'stderr' : 'agent'}--${s.id}--${n}`,
        label: stream === 'stderr' ? `${s.id} #${n} (stderr)` : `${s.id} #${n}`,
        kind: stream,
        chunk,
      }),
      signal: ctx.signal,
    }
    warnDropped(stepHarness, model)
    const out = prior ? await stepHost.resume(prior, spec) : await stepHost.start(spec)
    if (out.session) sessions.set(sessionKey, out.session)
    spent = out.usd

    const unexpected: string[] = []
    if (settings === 'isolated' && out.loaded) {
      const expectedPlugin = `lattice-role-${kit.name}`
      for (const p of out.loaded.plugins ?? []) if (p.name !== expectedPlugin) unexpected.push(`plugin:${p.name}`)
      for (const m of out.loaded.mcp_servers ?? []) unexpected.push(`mcp:${m.name}`)
    }

    const baseManifest = {
      step: s.id, item: ctx.key || undefined, attempt: n, session: out.session, resumed: Boolean(prior), settings, harness: stepHarness,
      host: sessionHost,
      ...(sessionHost === 'herdr' || stepHarness === 'codex' ? { usageReported: false } : {}),
      ...(stepHarness === 'codex' ? { permissionMode: 'yolo' } : {}),
      role: kit.name, pluginDir: spec.pluginDir, skills: kit.skills, hooks: kit.hooks,
      hookEvents: out.hooks ?? [], unexpected,
      instructionsFile: rel('instructions.md'), sources, cut,
      model, ...(out.loaded?.model ? { loadedModel: out.loaded.model } : {}), effort, budget: a.budget, loaded: out.loaded,
      ended: out.ended, usd: out.usd, turns: out.turns,
    }
    // Written before the result is checked, so a failed attempt has a manifest too.
    writeFileSync(manifestFile, JSON.stringify(baseManifest, null, 2))

    /** Records why this attempt failed in its manifest, then throws the failure the runner reports. */
    const fail = (failure: FailureInfo, o: { ended?: string; status?: Result['status'] } = {}) => {
      writeFileSync(manifestFile, JSON.stringify({ ...baseManifest, error: failure.rawError, failure }, null, 2))
      return failed(failure, { session: out.session, ended: o.ended ?? out.ended, ...(o.status ? { status: o.status } : {}) })
    }

    if (out.ended !== 'success') {
      throw fail(classifyHostFailure({
        ended: out.ended, error: out.error, stderr: out.stderr, exitCode: out.exitCode,
        harness: stepHarness, at: s.id, attempt: n, logStream: `stderr--${s.id}--${n}`,
      }))
    }
    const result = readResult(path.join(dir, 'result.json'), s.out ?? [])
    if (typeof result === 'string') {
      throw fail(classifyContractFailure({
        reason: result, at: s.id, attempt: n, harness: stepHarness, logStream: `agent--${s.id}--${n}`,
        // The cap is only the likely cause when the session actually reached it.
        turns: a.budget?.turns !== undefined && out.turns >= a.budget.turns ? a.budget.turns : undefined,
        lastMessage: out.lastMessage,
      }))
    }

    const attempt: Attempt = { n, session: out.session || undefined, usd: out.usd, dir: relDir, ended: out.ended, status: result.status, stderrPath: rel('stderr.log') }
    if (result.status === 'escalate') {
      const esc = { reason: result.escalate?.reason ?? result.summary, to: result.escalate?.to }
      writeFileSync(manifestFile, JSON.stringify({ ...baseManifest, escalation: esc }, null, 2))
      return { escalate: esc, usd: out.usd, attempt }
    }
    if (result.status !== 'done') {
      throw fail(
        classifyContractFailure({ reason: `reported ${result.status}: ${result.summary}`, at: s.id, attempt: n, harness: stepHarness, blocked: result.status === 'blocked', logStream: `agent--${s.id}--${n}` }),
        { status: result.status },
      )
    }
    return { output: result.outputs ?? {}, usd: out.usd, attempt }
  }

  async function assemble(kit: RoleKit, a: AgentRun, s: Step, outputs: Parameters<Executor['step']>[1]['outputs'], dir: string, settings: 'isolated' | 'inherit', signal?: AbortSignal) {
    const parts: { name: string; text: string }[] = [{ name: `role ${kit.name}`, text: kit.rules }]
    if (d.routine.global?.instructions) parts.push({ name: 'global instructions', text: d.routine.global.instructions })
    // Injects the repo's CLAUDE.md/AGENTS.md under isolated. ponytail: Claude Code now loads them natively too (no safe mode),
    // so claude sessions see them twice; drop this once the agy host is checked for native AGENTS.md loading.
    const gathered = [...(settings === 'isolated' ? repoDocs(d.repo) : []), ...(d.routine.global?.context?.sources ?? []), ...(a.context?.sources ?? [])]
    for (const src of gathered) parts.push({ name: describeSource(src), text: await read(src, outputs, signal) })

    const cap = (a.context?.maxTokens ?? d.routine.global?.context?.maxTokens ?? DEFAULT_CONTEXT_TOKENS) * CHARS_PER_TOKEN
    let room = cap
    const cut: Cut[] = []
    const body = parts.map((p) => {
      const kept = Math.max(0, Math.min(p.text.length, room))
      room -= kept
      if (kept < p.text.length) cut.push({ source: p.name, kept, of: p.text.length })
      return kept === 0 && p.text.length > 0 ? '' : `## ${p.name}\n\n${p.text.slice(0, kept)}\n`
    }).filter(Boolean).join('\n')

    const keys = (s.out ?? []).map((k) => `"${k}"`).join(', ') || 'none'
    // Said outright: with the result file as the only absolute path, agents wrote their work files beside it.
    const where = `\n## Where to work\n\nThe project folder is ${path.resolve(d.repo)}. It is your working directory: create and change all work files there, and every relative path resolves there. ` +
      'Only result.json, below, goes into the run folder; put no work files beside it.\n'
    const contract = `${where}\n## Result\n\nWhen you finish, write a JSON file to ${path.join(dir, 'result.json')} shaped as\n` +
      '{"status": "done" | "blocked" | "escalate", "summary": "<one sentence>", "outputs": {…}, "escalate": {"reason": "…"}}\n' +
      `"outputs" must hold these keys: ${keys}. Report "blocked" if you cannot continue. The runner reads only this file, never your terminal text.\n`
    const esc = answered(s, outputs)
    return { text: body + (esc ? `\n## Escalation\n\n${esc}\n` : '') + contract, sources: gathered.map(describeSource), cut }
  }

  async function read(src: Source, outputs: Parameters<Executor['step']>[1]['outputs'], signal?: AbortSignal): Promise<string> {
    if (src.kind === 'file') return existsSync(path.resolve(d.repo, src.path)) ? readFileSync(path.resolve(d.repo, src.path), 'utf8') : `(missing file ${src.path})`
    if (src.kind === 'output') return JSON.stringify(resolve(src.ref, outputs) ?? null, null, 2)
    return (await command(src.command, signal)).output
  }

  async function judge(cond: Extract<Condition, { kind: 'judge' }>, seen: Record<string, unknown>, signal?: AbortSignal) {
    const n = ++judges
    const dir = path.join(d.run.dir, 'judges', String(n))
    mkdirSync(dir, { recursive: true })

    const inspects = cond.inspects
    const wantsFiles = inspects.includes('files')
    const wantsTranscript = inspects.includes('transcript')
    const evidenceDir = path.join(dir, 'evidence')
    if (wantsTranscript) {
      mkdirSync(evidenceDir, { recursive: true })
      for (const stepId of cond.sees ?? []) {
        const last = attempts.get(stepId)
        if (!last) continue
        const src = path.join(d.run.dir, stepId, String(last), 'transcript.jsonl')
        if (existsSync(src)) copyFileSync(src, path.join(evidenceDir, `${stepId}-${last}.jsonl`))
      }
    }

    const cwd = wantsFiles ? d.repo : evidenceDir
    const addDirs = wantsFiles && wantsTranscript ? [evidenceDir] : undefined
    const deny = wantsFiles ? RUNS_DENY : []

    const roleRules = cond.role && kits[cond.role] ? kits[cond.role].rules : DEFAULT_JUDGE_RULES
    const instructionsFile = path.join(dir, 'instructions.md')
    writeFileSync(instructionsFile, `${roleRules}\n\nCriteria:\n${cond.criteria.map((c) => `- ${c}`).join('\n')}\n`)
    const prompt = `Inspect (${inspects.join(', ')}) and return JSON with score (0..1), reason, and citations (exact quotes from inspected files/transcripts).\n\nOutputs under judgment:\n${JSON.stringify(seen, null, 2)}`

    // A judge's own model wins. Otherwise only a harness that cannot take the Claude `haiku` alias (pi drops it)
    // runs the run-level model. A judge gets no effort: it runs at the harness's default reasoning level.
    const judgeModel = cond.model ?? ((defaultHarness !== 'claude' ? d.model : undefined) ?? JUDGE_MODEL)
    warnDropped(defaultHarness, cond.model ?? d.model)
    const out = await hostFor(defaultHarness).start({
      // A judge needs only what it inspects: safe mode drops the personal plugins, skills and MCP servers (a
      // ~130k-token prefix, and a way round `inspects`); deny rules and the instructions file still apply.
      cwd, prompt, instructionsFile, settings: 'safe', model: judgeModel,
      pluginDir: cond.role && kits[cond.role] ? kits[cond.role].pluginDir : undefined,
      hooks: cond.role && kits[cond.role] && Object.keys(kits[cond.role].hooksJson).length > 0 ? kits[cond.role].hooksJson : undefined,
      addDirs, readonly: { deny },
      budget: { usd: d.judgeUsd }, jsonSchema: JUDGE_SCHEMA, tools: JUDGE_TOOLS,
      transcript: path.join(dir, 'transcript.jsonl'), stderrFile: path.join(dir, 'stderr.log'),
      onOutput: (stream, chunk) => d.onStream?.({
        stream: stream === 'stderr' ? `judge-stderr--${n}` : `judge--${n}`,
        label: stream === 'stderr' ? `judge #${n} (stderr)` : `judge #${n}`,
        kind: stream,
        chunk,
      }),
      signal,
    })

    const raw = verdictOf(out)
    const { valid, rejected } = verifyCitations(raw.citations, { repo: d.repo, evidenceDir, wantsFiles, wantsTranscript })
    writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
      judge: n, criteria: cond.criteria, inspects, cwd, addDirs, deny,
      session: out.session, settings: 'safe', harness: defaultHarness, tools: JUDGE_TOOLS,
      model: judgeModel, ...(out.loaded?.model ? { loadedModel: out.loaded.model } : {}), budget: { usd: d.judgeUsd }, loaded: out.loaded, hookEvents: out.hooks ?? [],
      ended: out.ended, usd: out.usd, turns: out.turns, citations: valid, rejected,
      ...(out.ended !== 'success' && out.error ? { error: out.error } : {}),
    }, null, 2))
    return { score: raw.score, reason: raw.reason, citations: valid, usd: out.usd, judge: { n, ...(out.session ? { session: out.session } : {}), ended: out.ended } }
  }

  return {
    command,
    judge,
    pin,
    escalate: async (e) => ('person' in e.to ? answer(e) : undefined),
    approve: (who, at) => d.ask(`${at?.title ? `${at.title} — ` : ''}${who}, do you approve?`, at?.id),
    async call(c, ctx) {
      const callee = callees[path.normalize(c.routine)]
      if (!callee) throw new Error(`call ${c.id}: routine ${c.routine} was not loaded`)
      const child = createRun(path.dirname(d.run.dir), callee)
      writeFileSync(path.join(child.dir, 'parent.json'), JSON.stringify({ run: d.run.id, at: c.id }))
      if (existsSync(path.join(d.run.dir, 'pid'))) copyFileSync(path.join(d.run.dir, 'pid'), path.join(child.dir, 'pid')) // the child lives and dies with the parent process
      ctx.started(child.id)
      const res = await run(callee, createExecutor({ ...d, run: child, routine: callee, kits }), child.append, { inputs: ctx.inputs, signal: ctx.signal })
      return { run: child.id, state: res.state, outputs: res.outputs, usd: res.usd }
    },
    async step(s, ctx) {
      switch (s.run.kind) {
        case 'agent': return agent(s, s.run, ctx)
        case 'command': {
          // The step's own log is named after it, and the command-log event lets a live view open it.
          const r = await command(s.run.command, ctx.signal, ctx.emit ? { at: s.id, label: s.id, emit: ctx.emit } : undefined)
          return { output: { code: r.code, output: r.output } }
        }
        case 'human': return { output: { approved: await d.ask(`${s.run.who}: ${s.run.ask}`, s.id) } }
      }
    },
  }
}

function verifyCitations(
  raw: Citation[],
  scope: { repo: string; evidenceDir: string; wantsFiles: boolean; wantsTranscript: boolean },
): { valid: Citation[]; rejected: { citation: Citation; reason: string }[] } {
  const valid: Citation[] = []
  const rejected: { citation: Citation; reason: string }[] = []
  const runsRoot = path.resolve(scope.repo, '.lattice/runs')
  for (const c of raw) {
    if (!c || (c.source !== 'file' && c.source !== 'transcript') || typeof c.path !== 'string' || typeof c.quote !== 'string') {
      rejected.push({ citation: c, reason: 'malformed citation' }); continue
    }
    const quote = collapseWs(c.quote)
    if (!quote) { rejected.push({ citation: c, reason: 'empty quote' }); continue }
    const root = c.source === 'file' ? scope.repo : scope.evidenceDir
    if (c.source === 'file' && !scope.wantsFiles) { rejected.push({ citation: c, reason: 'files not in inspects' }); continue }
    if (c.source === 'transcript' && !scope.wantsTranscript) { rejected.push({ citation: c, reason: 'transcript not in inspects' }); continue }

    const full = path.resolve(root, c.path)
    // An absolute path counts when it lands inside the scope (agents are told the project's absolute path); it is kept relative.
    if (!inside(root, full)) { rejected.push({ citation: c, reason: path.isAbsolute(c.path) ? 'absolute path outside scope' : 'path escapes scope' }); continue }
    if (c.source === 'file' && (full === runsRoot || inside(runsRoot, full))) {
      rejected.push({ citation: c, reason: 'cannot cite .lattice/runs as a repo file' }); continue
    }
    if (!existsSync(full) || !statSync(full).isFile()) { rejected.push({ citation: c, reason: 'file not found' }); continue }
    const content = collapseWs(readFileSync(full, 'utf8'))
    if (!content.includes(quote)) { rejected.push({ citation: c, reason: 'quote not found in file' }); continue }
    valid.push({ ...c, path: path.relative(root, full) })
  }
  return { valid, rejected }
}

/** The answer to this step's escalation, as one line, or '' when there is none. */
function answered(s: Step, outputs: Parameters<Executor['step']>[1]['outputs']): string {
  const prev = outputs[s.id]
  return prev && typeof prev.answer === 'string' && typeof prev.answeredBy === 'string'
    ? `Your escalation was answered by ${prev.answeredBy}: ${prev.answer}` : ''
}

function promptFor(a: AgentRun, s: Step, outputs: Parameters<Executor['step']>[1]['outputs']): string {
  const esc = answered(s, outputs) && `${answered(s, outputs)}\n\n`
  const inputs = Object.fromEntries((s.in ?? []).map((ref) => [ref, resolve(ref, outputs)]))
  return `${esc}${a.prompt ?? ''}${s.in?.length ? `\n\nInputs:\n${JSON.stringify(inputs, null, 2)}` : ''}`.trim()
}

const describeSource = (s: Source) => (s.kind === 'file' ? `file ${s.path}` : s.kind === 'output' ? `output ${s.ref}` : `command ${s.command}`)

/** The validated result, or the reason it is not one. */
function readResult(file: string, out: string[]): Result | string {
  if (!existsSync(file)) return 'the agent wrote no result.json'
  let r: any
  try { r = JSON.parse(readFileSync(file, 'utf8')) } catch { return 'result.json is not valid JSON' }
  if (!r || typeof r !== 'object' || Array.isArray(r)) return 'result.json is not an object'
  if (!['done', 'blocked', 'escalate'].includes(r.status)) return `result.json status ${JSON.stringify(r.status)} is not done, blocked or escalate`
  if (typeof r.summary !== 'string') return 'result.json has no summary'
  if (r.outputs !== undefined && (!r.outputs || typeof r.outputs !== 'object' || Array.isArray(r.outputs))) return 'result.json outputs is not an object'
  if (r.status === 'done') {
    const missing = out.filter((k) => !(k in (r.outputs ?? {})))
    if (missing.length) return `result.json outputs lacks ${missing.join(', ')}`
  }
  return r
}

function verdictOf(out: SessionOutcome): { score: number; reason: string; citations: Citation[] } {
  const s = out.structured as { score?: unknown; reason?: unknown; citations?: unknown } | undefined
  if (out.ended !== 'success') return { score: 0, reason: `judge session failed: ${out.error ?? out.ended}`, citations: [] }
  if (!s || typeof s.score !== 'number' || typeof s.reason !== 'string') return { score: 0, reason: 'judge returned no valid score', citations: [] }
  return { score: s.score, reason: s.reason, citations: Array.isArray(s.citations) ? (s.citations as Citation[]) : [] }
}
