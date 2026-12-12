// Codex workers follow the same result.json contract as every other harness.
// Judges run read-only and return a structured verdict in their final message.
import { spawn } from 'node:child_process'
import { createWriteStream, readFileSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { finished } from 'node:stream/promises'
import type { SessionOutcome, SessionSpec } from './host-claude.ts'
import { captureStderr } from './host-io.ts'

export function codexArgs(spec: SessionSpec): string[] {
  const args = spec.settings === 'safe' ? ['--sandbox', 'read-only'] : ['--yolo']
  if (spec.model && !['haiku', 'sonnet', 'opus'].includes(spec.model)) args.push('-m', spec.model)
  if (spec.effort) args.push('-c', 'model_reasoning_effort=' + (['off', 'minimal'].includes(spec.effort) ? 'low' : spec.effort))
  return args
}

export const start = (spec: SessionSpec) => session(spec)
export const resume = (id: string, spec: SessionSpec) => session(spec, id)

async function session(spec: SessionSpec, id?: string): Promise<SessionOutcome> {
  const out: SessionOutcome = { session: '', ended: 'error', usd: 0, turns: 0 }
  if (spec.signal?.aborted) return { ...out, ended: 'cancelled', error: 'cancelled' }
  const args = ['exec', ...(id ? ['resume'] : []), '--json', '--skip-git-repo-check', ...codexArgs(spec)]
  if (spec.jsonSchema) {
    const file = spec.transcript + '.schema.json'
    // Codex strict output schemas require every property at every level.
    writeFileSync(file, JSON.stringify(spec.jsonSchema, (_, value) =>
      value?.type === 'object' && value.properties
        ? { ...value, additionalProperties: false, required: Object.keys(value.properties) } : value))
    args.push('--output-schema', file)
  }
  if (id) args.push(id)
  args.push('-')
  const child = spawn(spec.bin ?? 'codex', args, { cwd: spec.cwd, stdio: ['pipe', 'pipe', 'pipe'] })
  const io = captureStderr(child, spec)
  const transcript = child.stdout.pipe(createWriteStream(spec.transcript))
  let failure: string | undefined
  let complete = false
  let interrupted: 'timeout' | 'cancelled' | undefined
  let grace: ReturnType<typeof setTimeout> | undefined
  const stop = () => {
    child.kill('SIGTERM')
    grace ??= setTimeout(() => child.kill('SIGKILL'), 1000)
  }
  const cancel = () => { interrupted = 'cancelled'; stop() }
  spec.signal?.addEventListener('abort', cancel, { once: true })
  const timer = spec.budget?.minutes ? setTimeout(() => { interrupted = 'timeout'; stop() }, spec.budget.minutes * 60000) : undefined
  child.on('error', e => { failure = e.message })
  transcript.on('error', e => { failure = e.message; stop() })
  child.stdin.on('error', e => { failure ??= e.message })
  const closed = new Promise<number | null>(resolve => child.once('close', resolve))
  const review = spec.readonly && !spec.jsonSchema ? 'Review only. Write only requested reports and result.json.\n' : ''
  child.stdin.end(review + readFileSync(spec.instructionsFile, 'utf8') + '\n\n' + spec.prompt)
  for await (const line of createInterface({ input: child.stdout })) {
    let event
    try { event = JSON.parse(line) } catch { continue }
    if (event.type === 'thread.started') out.session = event.thread_id
    if (event.type === 'item.completed' && event.item?.type === 'agent_message') out.lastMessage = event.item.text
    if (event.type === 'turn.completed') { complete = true; out.turns++ }
    if (event.type === 'turn.failed') failure = event.error?.message ?? 'Codex turn failed'
  }
  const code = await closed
  clearTimeout(timer)
  clearTimeout(grace)
  spec.signal?.removeEventListener('abort', cancel)
  await finished(transcript).catch(() => {})
  await io.close()
  io.settle(out, code)
  if (interrupted) return { ...out, ended: interrupted, error: interrupted }
  if (failure || code !== 0 || !complete) return { ...out, error: failure || out.stderr || 'Codex did not complete its turn' }
  if (spec.jsonSchema && out.lastMessage) {
    try { out.structured = JSON.parse(out.lastMessage) } catch { return { ...out, error: 'Invalid Codex judge response' } }
  }
  return { ...out, ended: 'success' }
}
