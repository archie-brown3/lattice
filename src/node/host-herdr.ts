// Interactive Codex. The executor reads result.json exactly as it does for headless sessions.
// Only pane ids returned by our own create operation may be closed.
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import type { SessionOutcome, SessionSpec } from './host-claude.ts'

const exec = promisify(execFile)

export function herdrUnavailable(): string | undefined {
  if (process.env.HERDR_ENV !== '1' || !process.env.HERDR_WORKSPACE_ID)
    return 'Codex needs Herdr. Start graph ui or graph run inside a Herdr workspace.'
}

export async function start(spec: SessionSpec): Promise<SessionOutcome> {
  const dir = path.dirname(path.resolve(spec.instructionsFile))
  const step = path.basename(path.dirname(dir)).toLowerCase().replace(/[^a-z0-9_-]/g, '-')
  const name = 'lat-' + step.slice(0, 16) + '-' + randomUUID().slice(0, 8)
  const out: SessionOutcome = { session: '', ended: 'error', usd: 0, turns: 0 }
  const timeout = spec.budget?.minutes === undefined ? undefined : AbortSignal.timeout(Math.ceil(spec.budget.minutes * 60000))
  const signal = AbortSignal.any([...(spec.signal ? [spec.signal] : []), ...(timeout ? [timeout] : [])])
  const log = (message: string) => {
    const line = JSON.stringify({ type: 'herdr', message }) + '\n'
    appendFileSync(spec.transcript, line)
    spec.onOutput?.('stdout', line)
  }
  const call = async (args: string[], options: { signal?: AbortSignal; timeout?: number }) => {
    const { stdout } = await exec(spec.bin ?? 'herdr', args, { ...options, cwd: spec.cwd })
    if (args[1] === 'read') return stdout
    const response = JSON.parse(stdout)
    if (response.error) throw new Error(JSON.stringify(response.error))
    return response.result
  }
  let pane: string | undefined
  try {
    signal.throwIfAborted()
    const problem = spec.bin ? undefined : herdrUnavailable()
    if (problem) throw new Error(problem)
    if (spec.settings === 'safe' || spec.jsonSchema) throw new Error('Herdr does not support judge sessions.')
    if (spec.budget?.usd !== undefined || spec.budget?.turns !== undefined)
      throw new Error('Codex in Herdr supports minute budgets only.')
    const workspace = process.env.HERDR_WORKSPACE_ID ?? 'fixture'
    const args = ['--yolo']
    if (spec.model && !['haiku', 'sonnet', 'opus'].includes(spec.model)) args.push('-m', spec.model)
    if (spec.effort) args.push('-c', 'model_reasoning_effort=' + (['off', 'minimal'].includes(spec.effort) ? 'low' : spec.effort))

    // Collect the new pane id even if Stop arrives during creation.
    const created = await call(['tab', 'create', '--workspace', workspace, '--label', name, '--cwd', path.resolve(spec.cwd), '--no-focus'], { timeout: 1500 })
    const id = created?.root_pane?.pane_id
    if (typeof id !== 'string' || !id) throw new Error('Herdr returned no root pane for ' + name)
    pane = id
    log('Starting Codex in ' + name + ' (' + pane + ')')
    const started = await call(['agent', 'start', name, '--kind', 'codex', '--pane', pane, '--', ...args], { signal, timeout: 35000 })
    out.session = started?.agent?.agent_session?.value ?? ''
    const prompt = (spec.readonly ? 'Review only. Write only the requested reports and result.json. ' : '') +
      'Read and follow ' + JSON.stringify(path.join(dir, 'instructions.md')) +
      ' and perform the task in ' + JSON.stringify(path.join(dir, 'prompt.md')) +
      '. Resolve project paths from ' + JSON.stringify(path.resolve(spec.cwd)) + '. Write result.json as instructed before finishing.'
    log('Sending task to ' + name)
    // Herdr can scroll alternate-screen history only while idle. Poll the visible
    // viewport during work, then collect recent history once before closing.
    const seen = new Set<string>()
    const capture = async (final: boolean) => {
      const source = final ? ['recent-unwrapped', '--lines', '150'] : ['visible']
      try {
        const text: string = await call(['agent', 'read', name, '--source', ...source], { signal, timeout: final ? 5000 : 1500 })
        for (const raw of text.split('\n')) {
          const line = raw.trim()
          if (!line || seen.has(line) || line.includes('/prompt.md') || line.includes('Resolve project paths from') || /esc to interrupt|← for agents|^›|^To get started|^\/(init|status|permissions|model|review) /.test(line)) continue
          seen.add(line)
          log(line)
        }
      } catch { if (final && !signal.aborted) log('Herdr snapshot unavailable') }
    }
    let reading: Promise<void> | undefined
    const timer = setInterval(() => {
      if (!reading) reading = capture(false).finally(() => { reading = undefined })
    }, 2000)
    let state: string
    try {
      const settled = await call(['agent', 'prompt', name, prompt, '--wait'], { signal })
      state = settled?.agent?.agent_status
      out.session = settled?.agent?.agent_session?.value ?? out.session
    } finally {
      clearInterval(timer)
      await reading
    }
    log(name + ' reached ' + state)
    if (!signal.aborted) await capture(true)
    if (state === 'blocked') throw new Error('Codex is waiting for input in Herdr.')
    if (state !== 'done' && state !== 'idle') throw new Error('Unexpected Herdr state: ' + state)
    signal.throwIfAborted()
    out.ended = 'success'
  } catch (error) {
    out.ended = spec.signal?.aborted ? 'cancelled' : timeout?.aborted ? 'timeout' : 'error'
    out.error = out.ended === 'error' ? String((error as { stderr?: string }).stderr || error) : out.ended
  } finally {
    if (pane) {
      try {
        await call(['pane', 'close', pane], { timeout: 1500 })
      } catch (error) {
        out.error = [out.error, 'Check Herdr pane ' + pane + ': ' + String(error)].filter(Boolean).join('\n')
        if (out.ended === 'success') out.ended = 'error'
      }
    }
  }
  if (out.error) {
    out.stderr = out.error
    if (spec.stderrFile) appendFileSync(spec.stderrFile, out.error + '\n')
    spec.onOutput?.('stderr', out.error + '\n')
  }
  return out
}

export async function resume(_id: string, _spec: SessionSpec): Promise<SessionOutcome> {
  return { session: '', ended: 'error', usd: 0, turns: 0, error: 'Codex in Herdr requires a fresh session.' }
}
