// Headless Pi CLI (`pi -p --mode json`) host adapter.
// Implements the same Host seam as host-claude.ts using pi's native JSON event stream and LF-only framing.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createWriteStream, existsSync } from 'node:fs'
import path from 'node:path'
import { finished } from 'node:stream/promises'
import { StringDecoder } from 'node:string_decoder'
import type { SessionOutcome, SessionSpec } from './host-claude.ts'

const READONLY_TOOLS = 'read,grep,find,ls'
const CLAUDE_ALIASES = new Set(['haiku', 'sonnet', 'opus'])

/** A chatty harness must not flood the run log, so the reported tail is capped; the file keeps everything. */
const MAX_STDERR = 32_768
const capped = (cur: string, chunk: string, max = MAX_STDERR) => {
  const next = cur + chunk
  return next.length > max ? next.slice(-max) : next
}

export function start(spec: SessionSpec): Promise<SessionOutcome> {
  return session(spec, ['--session-id', randomUUID()])
}

export function resume(id: string, spec: SessionSpec): Promise<SessionOutcome> {
  return session(spec, ['--session', id])
}

function buildPrompt(spec: SessionSpec): string {
  const extra: string[] = []
  if (spec.addDirs?.length) extra.push(`Additional readable directories: ${spec.addDirs.join(', ')}`)
  if (spec.jsonSchema) {
    extra.push(`Respond with ONLY a single valid JSON object matching this schema (no markdown fences, no extra prose):\n${JSON.stringify(spec.jsonSchema)}`)
  }
  return extra.length ? `${spec.prompt}\n\n${extra.join('\n\n')}` : spec.prompt
}

function extractText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((b): b is { type?: unknown; text?: unknown } => typeof b === 'object' && b !== null)
    .filter((b) => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text as string)
    .join('\n')
}

function parseStructured(text: string): unknown {
  const trimmed = text.trim()
  if (!trimmed) return undefined
  const fenced = trimmed.match(/^```(?:json)?\s*\n?([\s\S]*?)\n?```$/i)
  const candidate = fenced ? fenced[1]!.trim() : trimmed
  try { return JSON.parse(candidate) } catch { return undefined }
}

function session(spec: SessionSpec, which: string[]): Promise<SessionOutcome> {
  const args = ['-p', '--mode', 'json', ...which]
  if (existsSync(spec.instructionsFile)) args.push('--append-system-prompt', spec.instructionsFile)

  if (spec.settings === 'safe') {
    args.push('--no-extensions', '--no-mcp', '--no-skills', '--no-prompt-templates', '--no-context-files', '--no-approve')
  } else if (spec.settings === 'isolated') {
    args.push('--no-context-files')
    const skillsDir = spec.pluginDir ? path.join(spec.pluginDir, 'skills') : undefined
    if (skillsDir && existsSync(skillsDir)) args.push('--skill', skillsDir)
  }

  if (spec.readonly) {
    args.push('--tools', READONLY_TOOLS)
    if (spec.settings !== 'safe') args.push('--exclude-tools', 'mcp__*')
  }
  // A Claude alias would resolve inside pi to an Anthropic model; leaving it out lets pi use its own default.
  if (spec.model && !CLAUDE_ALIASES.has(spec.model)) args.push('--model', spec.model)
  if (spec.effort) args.push('--thinking', spec.effort)
  args.push('--', buildPrompt(spec))

  if (spec.signal?.aborted) return Promise.resolve({ session: '', ended: 'cancelled', usd: 0, turns: 0, error: 'cancelled' })
  return new Promise((done) => {
    const out: SessionOutcome = { session: '', ended: 'error', usd: 0, turns: 0, hooks: [] }
    let seenSettled = false
    let seenEnd = false
    let timedOut = false
    let cancelled = false
    let hitMaxTurns = false
    let hitMaxBudget = false
    let failed: string | undefined
    let stderr = ''
    let lastAssistant: { stopReason?: string; errorMessage?: string; text: string } | undefined

    // `pi -p --mode json` reads stdin when it is a pipe and waits for EOF before it starts, so leaving stdin
    // inherited hangs every real run. Nothing is ever written to pi's stdin: give it /dev/null.
    const child = spawn(spec.bin ?? 'pi', args, { cwd: spec.cwd, stdio: ['ignore', 'pipe', 'pipe'] })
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

    const handleLine = (line: string) => {
      const text = line.endsWith('\r') ? line.slice(0, -1) : line
      if (!text) return
      let m: any
      try { m = JSON.parse(text) } catch { return }
      if (m.type === 'session' && typeof m.id === 'string') {
        out.session = m.id
      } else if (m.type === 'turn_start') {
        if (spec.budget?.turns !== undefined && out.turns >= spec.budget.turns) {
          hitMaxTurns = true
          child.kill('SIGTERM')
        }
      } else if (m.type === 'turn_end') {
        out.turns += 1
      } else if (m.type === 'message_end' && m.message?.role === 'assistant') {
        const msg = m.message
        const cost = msg.usage?.cost?.total
        if (typeof cost === 'number') out.usd = Math.round((out.usd + cost) * 1e9) / 1e9
        const modelName = msg.provider && msg.model ? `${msg.provider}/${msg.model}` : String(msg.model ?? '')
        out.loaded = {
          model: modelName,
          tools: spec.readonly ? READONLY_TOOLS.split(',') : ['read', 'bash', 'edit', 'write'],
          mcp_servers: [],
          skills: [],
          plugins: [],
          claude_code_version: 'pi',
          permissionMode: spec.readonly ? 'readonly' : 'default',
        }
        lastAssistant = {
          stopReason: typeof msg.stopReason === 'string' ? msg.stopReason : undefined,
          errorMessage: typeof msg.errorMessage === 'string' ? msg.errorMessage : undefined,
          text: extractText(msg.content),
        }
        if (spec.budget?.usd !== undefined && out.usd >= spec.budget.usd) {
          hitMaxBudget = true
          child.kill('SIGTERM')
        }
      } else if (m.type === 'agent_end') {
        seenEnd = !m.willRetry
      } else if (m.type === 'agent_settled') {
        seenSettled = true
      }
    }

    // Strict LF-only framing per pi docs: Node's readline splits on U+2028/U+2029 inside JSON strings.
    const decoder = new StringDecoder('utf8')
    let buf = ''
    child.stdout.on('data', (chunk: Buffer) => {
      buf += decoder.write(chunk)
      for (let nl = buf.indexOf('\n'); nl !== -1; nl = buf.indexOf('\n')) {
        handleLine(buf.slice(0, nl))
        buf = buf.slice(nl + 1)
      }
    })
    child.stdout.on('end', () => {
      buf += decoder.end()
      if (buf) handleLine(buf)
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
      else if (hitMaxTurns) done({ ...out, ended: 'max_turns' })
      else if (hitMaxBudget) done({ ...out, ended: 'max_budget' })
      else if (lastAssistant?.stopReason === 'error' || lastAssistant?.stopReason === 'aborted') {
        done({ ...out, ended: 'error', error: lastAssistant.errorMessage || lastAssistant.stopReason })
      } else if (!seenEnd && !seenSettled) {
        done({ ...out, ended: 'error', error: stderr.trim() || `pi exited with code ${code} and no result` })
      } else {
        if (spec.jsonSchema && lastAssistant) out.structured = parseStructured(lastAssistant.text)
        done({ ...out, ended: 'success' })
      }
    })
  })
}
