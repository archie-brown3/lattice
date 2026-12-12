// Interactive sessions. The executor reads result.json exactly as it does for headless sessions.
// Only pane ids returned by our own create operation may be closed.
import type { Harness } from '../core/model.ts'
import { codexArgs } from './host-codex.ts'
import { isCodexFooter } from '../core/log-format.ts'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import type { SessionOutcome, SessionSpec } from './host-claude.ts'

const exec = promisify(execFile)

export function herdrUnavailable(): string | undefined {
  if (process.env.HERDR_ENV !== '1' || !process.env.HERDR_WORKSPACE_ID)
    return 'Herdr workspace required. Start graph ui or graph run inside a Herdr workspace.'
}

export function interactiveArgs(harness: Harness, spec: SessionSpec): string[] {
  if (harness === 'codex') return codexArgs(spec)
  const args = harness === 'pi' ? ['--approve'] : ['--dangerously-skip-permissions']
  if (spec.model && (harness === 'claude' || !['haiku', 'sonnet', 'opus'].includes(spec.model))) args.push('--model', spec.model)
  if (spec.effort) {
    if (harness === 'pi') args.push('--thinking', spec.effort)
    else if (spec.effort !== 'off') args.push('--effort', spec.effort === 'minimal' ? 'low' : spec.effort)
  }
  return args
}

export async function start(spec: SessionSpec, harness: Harness): Promise<SessionOutcome> {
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
      throw new Error('Herdr supports minute budgets only.')
    const workspace = process.env.HERDR_WORKSPACE_ID ?? 'fixture'
    const args = interactiveArgs(harness, spec)
    // Collect the new pane id even if Stop arrives during creation.
    const created = await call(['tab', 'create', '--workspace', workspace, '--label', name, '--cwd', path.resolve(spec.cwd), '--no-focus'], { timeout: 1500 })
    const id = created?.root_pane?.pane_id
    if (typeof id !== 'string' || !id) throw new Error('Herdr returned no root pane for ' + name)
    pane = id
    log('Starting ' + harness + ' in ' + name + ' (' + pane + ')')
    const started = await call(['agent', 'start', name, '--kind', harness, '--pane', pane, '--', ...args], { signal, timeout: 35000 })
    out.session = started?.agent?.agent_session?.value ?? ''
    const prompt = (spec.readonly ? 'Review only. Write only the requested reports and result.json. ' : '') +
      'Read and follow ' + JSON.stringify(path.join(dir, 'instructions.md')) +
      ' and perform the task in ' + JSON.stringify(path.join(dir, 'prompt.md')) +
      '. Resolve project paths from ' + JSON.stringify(path.resolve(spec.cwd)) + '. Write result.json as instructed before finishing.'
    log('Sending task to ' + name)
    // Herdr can scroll alternate-screen history only while idle. Poll the visible
    // viewport during work, then collect recent history once before closing.
    const seen = new Set<string>()
    let pending = new Set<string>()
    const capture = async (final: boolean) => {
      const source = final ? ['recent-unwrapped', '--lines', '150'] : ['visible']
      try {
        const text: string = await call(['agent', 'read', name, '--source', ...source], { signal, timeout: final ? 5000 : 1500 })
        // Never save the Codex account/usage overlay in a project transcript.
        if (/^\s*Usage(?: ·|\s*$)|z dashboard ·|^\s*1 Overview\s+2 Usage/m.test(text)) return
        const next = new Set<string>()
        for (const raw of text.split('\n')) {
          const line = raw.trim()
          if (!line || isCodexFooter(line) || seen.has(line) || prompt.includes(line) || line.startsWith('└ Tip:') || /esc to interrupt|← for agents|^›|^To get started|^\/(init|status|permissions|model|review) /.test(line)) continue
          // Wait for streamed prose to settle across two samples.
          if (!final && line.startsWith('• ')) {
            next.add(line)
            if (!pending.has(line)) continue
          }
          seen.add(line)
          log(line)
        }
        pending = next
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
    if (state === 'blocked') throw new Error('The agent is waiting for input in Herdr.')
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
  return { session: '', ended: 'error', usd: 0, turns: 0, error: 'Herdr requires a fresh session.' }
}
