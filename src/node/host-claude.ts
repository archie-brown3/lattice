// The headless Claude Code host: one `claude -p` process per session. It hides every flag,
// the stream-json parse, the transcript and the minute budget. Neither start nor resume
// ever throws; every failure comes back as an outcome.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { finished } from 'node:stream/promises'
import { createInterface } from 'node:readline'
import { homedir } from 'node:os'
import path from 'node:path'
import type { AgentRun, Budget } from '../core/model.ts'
import { captureStderr } from './host-io.ts'

export type SessionSpec = {
  cwd: string; prompt: string; instructionsFile: string; settings: 'isolated' | 'inherit' | 'safe' // safe: --safe-mode, none of the personal setup (judges)
  model?: string; effort?: AgentRun['effort']; budget?: Budget
  jsonSchema?: object; tools?: string[]
  pluginDir?: string // --plugin-dir: the role's skills (isolated only)
  hooks?: object // Claude Code `hooks` object: the role's hooks, merged into --settings
  addDirs?: string[] // --add-dir
  readonly?: { deny: string[] } // judges: no --dangerously-skip-permissions; deny rules in --settings
  transcript: string; bin?: string // bin defaults to 'claude'
  stderrFile?: string // the harness's raw stderr, written live so a live view can follow it
  onOutput?: (stream: 'stdout' | 'stderr', chunk: string) => void // each chunk as it arrives, for live streaming
  signal?: AbortSignal // abort kills the process and the session ends 'cancelled'
}
export type Loaded = {
  model: string; tools: string[]; mcp_servers: { name: string; status: string }[]
  skills: string[]; plugins: { name: string; path: string }[]; claude_code_version: string; permissionMode: string
}
export type HookEvent = { name: string; event: string; outcome: string }
export type SessionOutcome = {
  /** The id the inner harness reported; '' when it died before saying one. */
  session: string
  ended: 'success' | 'max_turns' | 'max_budget' | 'timeout' | 'cancelled' | 'error'
  usd: number; turns: number; loaded?: Loaded; hooks?: HookEvent[]; structured?: unknown; error?: string
  /** The process's exit code, null when a signal killed it; absent before the process ended. */
  exitCode?: number | null
  /** The tail of the harness's stderr (at most 32 KB), for classification and the failure banner. */
  stderr?: string
  /** The last text the agent said, for a session that ends without a usable result. */
  lastMessage?: string
}
export type Host = { start: (spec: SessionSpec) => Promise<SessionOutcome>; resume: (id: string, spec: SessionSpec) => Promise<SessionOutcome> }

export function start(spec: SessionSpec): Promise<SessionOutcome> {
  return session(spec, ['--session-id', randomUUID()])
}

export function resume(id: string, spec: SessionSpec): Promise<SessionOutcome> {
  return session(spec, ['--resume', id])
}

const ENDED: Record<string, SessionOutcome['ended']> = {
  success: 'success', error_max_turns: 'max_turns', error_max_budget_usd: 'max_budget',
}

const INTERRUPT_MS = 1500

function session(spec: SessionSpec, which: string[]): Promise<SessionOutcome> {
  const args = ['-p', spec.prompt, '--output-format', 'stream-json', '--verbose', '--include-hook-events',
    '--append-system-prompt-file', spec.instructionsFile, ...which]
  if (spec.readonly) {
    args.push('--permission-mode', 'dontAsk')
    if (spec.tools?.length) args.push('--allowedTools', ...spec.tools)
  } else {
    args.push('--dangerously-skip-permissions')
  }
  // isolated: the user's plugins, hooks and MCP plus the role's skills via --plugin-dir, but not the personal
  // ~/.claude/CLAUDE.md, whose rules are written for interactive sessions. inherit: the user's setup as is.
  // ponytail: one exclusion for v1 (Archie, 2026-12-06); per-part switches are on the guardrails backlog.
  if (spec.settings === 'safe') args.push('--safe-mode')
  if (spec.settings === 'isolated' && spec.pluginDir) args.push('--plugin-dir', spec.pluginDir)
  const settingsObj: Record<string, unknown> = {}
  if (spec.hooks && Object.keys(spec.hooks).length > 0) settingsObj.hooks = spec.hooks
  if (spec.readonly?.deny.length) settingsObj.permissions = { deny: spec.readonly.deny }
  if (spec.settings === 'isolated') settingsObj.claudeMdExcludes = [path.join(homedir(), '.claude', 'CLAUDE.md')]
  if (Object.keys(settingsObj).length > 0) args.push('--settings', JSON.stringify(settingsObj))
  for (const dir of spec.addDirs ?? []) args.push('--add-dir', dir)
  const b = spec.budget ?? {}
  if (spec.model) args.push('--model', spec.model)
  const effort = spec.effort === 'off' ? undefined : spec.effort === 'minimal' ? 'low' : spec.effort
  if (effort) args.push('--effort', effort)
  if (b.turns !== undefined) args.push('--max-turns', String(b.turns))
  if (b.usd !== undefined) args.push('--max-budget-usd', String(b.usd))
  if (spec.jsonSchema) args.push('--json-schema', JSON.stringify(spec.jsonSchema))
  if (spec.tools) args.push('--tools', spec.tools.join(','))

  if (spec.signal?.aborted) return Promise.resolve({ session: '', ended: 'cancelled', usd: 0, turns: 0, error: 'cancelled' })
  return new Promise((done) => {
    const out: SessionOutcome = { session: '', ended: 'error', usd: 0, turns: 0, hooks: [] }
    let seenResult = false
    let timedOut = false
    let cancelled = false
    let failed: string | undefined // a failure on our side: spawn or transcript

    // stdin is /dev/null, not a pipe: real `claude -p` reads stdin when it has one, waits 3 s and warns on stderr,
    // which would put a warning in every attempt's stderr.log and cost a few seconds per session.
    const child = spawn(spec.bin ?? 'claude', args, { cwd: spec.cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    const transcript = child.stdout.pipe(createWriteStream(spec.transcript))
    transcript.on('error', (e) => { failed = e.message; child.kill('SIGTERM') })
    const io = captureStderr(child, spec)

    createInterface({ input: child.stdout }).on('line', (text) => {
      let m: any
      try { m = JSON.parse(text) } catch { return }
      if (typeof m.session_id === 'string') out.session = m.session_id
      // The session's own words, not a subagent's.
      if (m.type === 'assistant' && !m.parent_tool_use_id && Array.isArray(m.message?.content)) {
        const said = m.message.content.filter((b: any) => b?.type === 'text').map((b: any) => b.text).join('\n').trim()
        if (said) out.lastMessage = said
      }
      if (m.type === 'system' && m.subtype === 'init') {
        const { model, tools, mcp_servers, skills, plugins, claude_code_version, permissionMode } = m
        out.loaded = { model, tools, mcp_servers, skills, plugins, claude_code_version, permissionMode }
      } else if (m.type === 'system' && m.subtype === 'hook_response') {
        out.hooks!.push({ name: String(m.hook_name ?? ''), event: String(m.hook_event ?? ''), outcome: String(m.outcome ?? '') })
      } else if (m.type === 'result') {
        seenResult = true
        out.usd = m.total_cost_usd ?? 0
        out.turns = m.num_turns ?? 0
        if (m.structured_output !== undefined) out.structured = m.structured_output
        // A login failure comes back as subtype 'success' with is_error set.
        out.ended = m.is_error && m.subtype === 'success' ? 'error' : ENDED[m.subtype] ?? 'error'
        if (out.ended === 'error') out.error = m.result || m.errors?.join('\n') || m.subtype
      }
    })

    // SIGINT first: claude then writes its result line, which is the only place its spend is reported.
    // SIGTERM writes none, so it is the fallback. Keep the wait under the CLI's STOP_GRACE_MS.
    // ponytail: no SIGKILL follow-up; add one if a real claude ever ignores SIGTERM too.
    let fallback: NodeJS.Timeout | undefined
    const interrupt = () => { child.kill('SIGINT'); fallback ??= setTimeout(() => child.kill('SIGTERM'), INTERRUPT_MS) }

    // There is no minutes flag, so the host enforces the minute budget itself.
    const timer = spec.budget?.minutes === undefined ? undefined
      : setTimeout(() => { timedOut = true; interrupt() }, spec.budget.minutes * 60_000)

    const onAbort = () => { cancelled = true; interrupt() }
    spec.signal?.addEventListener('abort', onAbort, { once: true })

    // A spawn failure (ENOENT: claude is not installed) arrives here, never as a throw.
    child.on('error', async (e) => {
      clearTimeout(timer)
      clearTimeout(fallback)
      spec.signal?.removeEventListener('abort', onAbort)
      await io.close()
      io.settle(out, null)
      done({ ...out, ended: 'error', error: e.message })
    })
    child.on('close', async (code) => {
      clearTimeout(timer)
      clearTimeout(fallback)
      spec.signal?.removeEventListener('abort', onAbort)
      await finished(transcript).catch(() => {})
      await io.close()
      io.settle(out, code)
      if (failed) done({ ...out, ended: 'error', error: failed })
      else if (cancelled) done({ ...out, ended: 'cancelled', error: 'cancelled' })
      else if (timedOut) done({ ...out, ended: 'timeout', error: `hit its ${spec.budget?.minutes} minute budget` })
      else if (!seenResult) done({ ...out, error: out.stderr || `claude exited with code ${code} and no result` })
      else done(out)
    })
  })
}
