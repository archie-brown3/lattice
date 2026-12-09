// Headless Pi CLI (`pi -p --mode json`) host adapter.
// Implements the same Host seam as host-claude.ts using pi's native JSON event stream and LF-only framing.
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createWriteStream, existsSync } from 'node:fs'
import path from 'node:path'
import { finished } from 'node:stream/promises'
import { StringDecoder } from 'node:string_decoder'
import type { SessionOutcome, SessionSpec } from './host-claude.ts'
import { captureStderr } from './host-io.ts'

const READONLY_TOOLS = 'read,grep,find,ls'
const CLAUDE_ALIASES = new Set(['haiku', 'sonnet', 'opus'])
/** pi would resolve a Claude alias to an Anthropic model, so it is left out and pi uses its own default. */
export const isClaudeAlias = (model: string) => CLAUDE_ALIASES.has(model)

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

const parse = (text: string): unknown => {
  try { return JSON.parse(text) } catch { return undefined }
}

/** The last outermost `{...}` in the text that is valid JSON; a stray brace in the prose is skipped. */
function lastObject(text: string): unknown {
  let found: unknown
  for (let from = text.indexOf('{'); from !== -1; from = text.indexOf('{', from + 1)) {
    for (let to = text.lastIndexOf('}'); to > from; to = text.lastIndexOf('}', to - 1)) {
      const value = parse(text.slice(from, to + 1))
      if (value === undefined) continue
      found = value
      from = to
      break
    }
  }
  return found
}

/** The JSON in a reply: the whole of it, else its first ```json block, else its last object. */
export function parseStructured(text: string): unknown {
  const fenced = text.match(/^[ \t]*```json[ \t]*\r?\n([\s\S]*?)^[ \t]*```/im)
  return parse(text.trim()) ?? (fenced ? parse(fenced[1]!) : undefined) ?? lastObject(text)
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

  // A headless session ends with its turn, so a background job (pi extensions' bg_* tools) never reports back and the step never writes its result.
  const exclude = ['bg_*']
  if (spec.readonly) {
    args.push('--tools', READONLY_TOOLS)
    if (spec.settings !== 'safe') exclude.push('mcp__*')
  }
  args.push('--exclude-tools', exclude.join(','))
  if (spec.model && !isClaudeAlias(spec.model)) args.push('--model', spec.model)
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
    let lastAssistant: { stopReason?: string; errorMessage?: string; text: string } | undefined

    // `pi -p --mode json` reads stdin when it is a pipe and waits for EOF before it starts, so an unclosed
    // stdin pipe hangs every real run. Nothing is ever written to pi's stdin: give it /dev/null.
    const child = spawn(spec.bin ?? 'pi', args, { cwd: spec.cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    const transcript = child.stdout.pipe(createWriteStream(spec.transcript))
    transcript.on('error', (e) => { failed = e.message; child.kill('SIGTERM') })
    const io = captureStderr(child, spec)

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
        if (lastAssistant.text.trim()) out.lastMessage = lastAssistant.text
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
      await io.close()
      io.settle(out, null)
      done({ ...out, ended: 'error', error: e.message })
    })
    child.on('close', async (code) => {
      clearTimeout(timer)
      spec.signal?.removeEventListener('abort', onAbort)
      await finished(transcript).catch(() => {})
      await io.close()
      io.settle(out, code)
      if (failed) done({ ...out, ended: 'error', error: failed })
      else if (cancelled) done({ ...out, ended: 'cancelled', error: 'cancelled' })
      else if (timedOut) done({ ...out, ended: 'timeout', error: `hit its ${spec.budget?.minutes} minute budget` })
      else if (hitMaxTurns) done({ ...out, ended: 'max_turns' })
      else if (hitMaxBudget) done({ ...out, ended: 'max_budget' })
      else if (lastAssistant?.stopReason === 'error' || lastAssistant?.stopReason === 'aborted') {
        done({ ...out, ended: 'error', error: lastAssistant.errorMessage || lastAssistant.stopReason })
      } else if (!seenEnd && !seenSettled) {
        done({ ...out, ended: 'error', error: out.stderr || `pi exited with code ${code} and no result` })
      } else {
        if (spec.jsonSchema && lastAssistant) out.structured = parseStructured(lastAssistant.text)
        done({ ...out, ended: 'success' })
      }
    })
  })
}
