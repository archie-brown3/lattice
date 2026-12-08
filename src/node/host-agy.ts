// Lean headless Antigravity CLI (`agy -p --output-format stream-json`) host adapter.
// Implements the same Host seam as host-claude.ts using agy's native flags only (ponytail v1).
import { spawn } from 'node:child_process'
import { createWriteStream, existsSync, readFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { finished } from 'node:stream/promises'
import type { SessionOutcome, SessionSpec } from './host-claude.ts'

const CLAUDE_ALIASES = new Set(['haiku', 'sonnet', 'opus'])

/** A chatty harness must not flood the run log, so the reported tail is capped; the file keeps everything. */
const MAX_STDERR = 32_768
const capped = (cur: string, chunk: string, max = MAX_STDERR) => {
  const next = cur + chunk
  return next.length > max ? next.slice(-max) : next
}

export function start(spec: SessionSpec): Promise<SessionOutcome> {
  return session(spec, [])
}

export function resume(id: string, spec: SessionSpec): Promise<SessionOutcome> {
  return session(spec, ['--resume', id])
}

function promptWithInstructions(spec: SessionSpec): string {
  const instructions = existsSync(spec.instructionsFile) ? readFileSync(spec.instructionsFile, 'utf8').trim() : ''
  return instructions ? `# Instructions\n\n${instructions}\n\n# Task\n\n${spec.prompt}` : spec.prompt
}

function session(spec: SessionSpec, which: string[]): Promise<SessionOutcome> {
  const args = ['-p', promptWithInstructions(spec), '--output-format', 'stream-json', ...which]
  if (spec.readonly) {
    // agy warns that --mode plan has no effect when --disable-slash-commands is set, so keep plan mode clean.
    args.push('--mode', 'plan')
  } else {
    args.push('--dangerously-skip-permissions')
    if (spec.settings !== 'inherit') args.push('--disable-slash-commands')
  }
  for (const dir of spec.addDirs ?? []) args.push('--add-dir', dir)
  if (spec.model && !CLAUDE_ALIASES.has(spec.model)) args.push('--model', spec.model)
  const effort = spec.effort === 'off' ? undefined : spec.effort === 'minimal' ? 'low' : spec.effort
  if (effort) args.push('--effort', effort)
  if (spec.jsonSchema) args.push('--json-schema', JSON.stringify(spec.jsonSchema))

  if (spec.signal?.aborted) return Promise.resolve({ session: '', ended: 'cancelled', usd: 0, turns: 0, error: 'cancelled' })
  return new Promise((done) => {
    const out: SessionOutcome = { session: '', ended: 'error', usd: 0, turns: 0, hooks: [] }
    let seenResult = false
    let timedOut = false
    let cancelled = false
    let failed: string | undefined
    let stderr = ''

    const child = spawn(spec.bin ?? 'agy', args, { cwd: spec.cwd })
    const transcript = child.stdout.pipe(createWriteStream(spec.transcript))
    transcript.on('error', (e) => { failed = e.message; child.kill('SIGTERM') })
    const stderrStream = spec.stderrFile ? createWriteStream(spec.stderrFile) : undefined
    // A log that cannot be written must never end the session; its stderr still reaches the run log.
    stderrStream?.on('error', () => {})
    const closeStderr = async () => { if (!stderrStream) return; stderrStream.end(); await finished(stderrStream).catch(() => {}) }
    const settle = (code: number | null) => {
      out.exitCode = code
      const tail = stderr.trim()
      if (tail) out.stderr = tail
    }
    child.stdout.on('data', (d: Buffer) => spec.onOutput?.('stdout', String(d)))
    child.stderr.on('data', (d: Buffer) => {
      const s = String(d)
      stderr = capped(stderr, s)
      stderrStream?.write(s)
      spec.onOutput?.('stderr', s)
    })

    createInterface({ input: child.stdout }).on('line', (text) => {
      let m: any
      try { m = JSON.parse(text) } catch { return }
      if (typeof m.conversation_id === 'string') out.session = m.conversation_id
      if (m.event === 'init' && m.init) {
        out.loaded = {
          model: String(m.init.model ?? ''),
          tools: Array.isArray(m.init.tools) ? m.init.tools : [],
          mcp_servers: [],
          skills: [],
          plugins: [],
          claude_code_version: 'agy',
          permissionMode: String(m.init.permission_mode ?? ''),
        }
      } else if (m.event === 'result' && m.result) {
        seenResult = true
        const r = m.result
        if (typeof r.conversation_id === 'string') out.session = r.conversation_id
        out.usd = typeof r.total_cost_usd === 'number' ? r.total_cost_usd : 0
        out.turns = typeof r.num_turns === 'number' ? r.num_turns : 0
        if (r.structured_output !== undefined) out.structured = r.structured_output
        out.ended = r.status === 'SUCCESS' ? 'success' : 'error'
        if (out.ended === 'error') out.error = r.error || r.response || String(r.status ?? 'agy failed')
      }
    })

    const timer = spec.budget?.minutes === undefined ? undefined
      : setTimeout(() => { timedOut = true; child.kill('SIGTERM') }, spec.budget.minutes * 60_000)

    const onAbort = () => { cancelled = true; child.kill('SIGTERM') }
    spec.signal?.addEventListener('abort', onAbort, { once: true })

    child.on('error', async (e) => {
      clearTimeout(timer)
      spec.signal?.removeEventListener('abort', onAbort)
      await closeStderr()
      settle(null)
      done({ ...out, ended: 'error', error: e.message })
    })
    child.on('close', async (code) => {
      clearTimeout(timer)
      spec.signal?.removeEventListener('abort', onAbort)
      await finished(transcript).catch(() => {})
      await closeStderr()
      settle(code)
      if (failed) done({ ...out, ended: 'error', error: failed })
      else if (cancelled) done({ ...out, ended: 'cancelled', error: 'cancelled' })
      else if (timedOut) done({ ...out, ended: 'timeout', error: `hit its ${spec.budget?.minutes} minute budget` })
      else if (!seenResult) done({ ...out, error: stderr.trim() || `agy exited with code ${code} and no result` })
      else done(out)
    })
  })
}
