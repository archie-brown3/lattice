// The headless Claude Code host: one `claude -p` process per session. It hides every flag,
// the stream-json parse, the transcript and the minute budget. Neither start nor resume
// ever throws; every failure comes back as an outcome.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { finished } from 'node:stream/promises'
import { createInterface } from 'node:readline'
import type { AgentRun, Budget } from '../core/model.ts'

export type SessionSpec = {
  cwd: string; prompt: string; instructionsFile: string; settings: 'isolated' | 'inherit'
  model?: string; effort?: AgentRun['effort']; budget?: Budget
  jsonSchema?: object; tools?: string[]
  transcript: string; bin?: string // bin defaults to 'claude'
}
export type Loaded = {
  model: string; tools: string[]; mcp_servers: { name: string; status: string }[]
  skills: string[]; plugins: { name: string; path: string }[]; claude_code_version: string; permissionMode: string
}
export type SessionOutcome = {
  /** The id the inner harness reported; '' when it died before saying one. */
  session: string
  ended: 'success' | 'max_turns' | 'max_budget' | 'timeout' | 'error'
  usd: number; turns: number; loaded?: Loaded; structured?: unknown; error?: string
}

export function start(spec: SessionSpec): Promise<SessionOutcome> {
  return session(spec, ['--session-id', randomUUID()])
}

export function resume(id: string, spec: SessionSpec): Promise<SessionOutcome> {
  return session(spec, ['--resume', id])
}

const ENDED: Record<string, SessionOutcome['ended']> = {
  success: 'success', error_max_turns: 'max_turns', error_max_budget_usd: 'max_budget',
}

function session(spec: SessionSpec, which: string[]): Promise<SessionOutcome> {
  const args = ['-p', spec.prompt, '--output-format', 'stream-json', '--verbose',
    '--append-system-prompt-file', spec.instructionsFile, '--dangerously-skip-permissions', ...which]
  // isolated: the repo's own CLAUDE.md and settings load, the user's personal setup does not.
  if (spec.settings === 'isolated') args.push('--setting-sources', 'project,local', '--strict-mcp-config')
  const b = spec.budget ?? {}
  if (spec.model) args.push('--model', spec.model)
  if (spec.effort) args.push('--effort', spec.effort)
  if (b.turns !== undefined) args.push('--max-turns', String(b.turns))
  if (b.usd !== undefined) args.push('--max-budget-usd', String(b.usd))
  if (spec.jsonSchema) args.push('--json-schema', JSON.stringify(spec.jsonSchema))
  if (spec.tools) args.push('--tools', spec.tools.join(','))

  return new Promise((done) => {
    const out: SessionOutcome = { session: '', ended: 'error', usd: 0, turns: 0 }
    let seenResult = false
    let timedOut = false
    let failed: string | undefined // a failure on our side: spawn or transcript
    let stderr = ''

    const child = spawn(spec.bin ?? 'claude', args, { cwd: spec.cwd })
    const transcript = child.stdout.pipe(createWriteStream(spec.transcript))
    transcript.on('error', (e) => { failed = e.message; child.kill('SIGTERM') })
    child.stderr.on('data', (d) => { stderr += d })

    createInterface({ input: child.stdout }).on('line', (text) => {
      let m: any
      try { m = JSON.parse(text) } catch { return }
      if (typeof m.session_id === 'string') out.session = m.session_id
      if (m.type === 'system' && m.subtype === 'init') {
        const { model, tools, mcp_servers, skills, plugins, claude_code_version, permissionMode } = m
        out.loaded = { model, tools, mcp_servers, skills, plugins, claude_code_version, permissionMode }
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

    // There is no minutes flag, so the host enforces the minute budget itself.
    // ponytail: SIGTERM only; add a SIGKILL follow-up if a real claude ever ignores it.
    const timer = spec.budget?.minutes === undefined ? undefined
      : setTimeout(() => { timedOut = true; child.kill('SIGTERM') }, spec.budget.minutes * 60_000)

    // A spawn failure (ENOENT: claude is not installed) arrives here, never as a throw.
    child.on('error', (e) => { clearTimeout(timer); done({ ...out, ended: 'error', error: e.message }) })
    child.on('close', async (code) => {
      clearTimeout(timer)
      await finished(transcript).catch(() => {})
      if (failed) done({ ...out, ended: 'error', error: failed })
      else if (timedOut) done({ ...out, ended: 'timeout', error: `hit its ${spec.budget?.minutes} minute budget` })
      else if (!seenResult) done({ ...out, error: stderr.trim() || `claude exited with code ${code} and no result` })
      else done(out)
    })
  })
}
