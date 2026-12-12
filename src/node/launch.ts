// Starts, stops and prompts for the app: the server-side half of `Launcher` (src/api-types.ts).
// A run is still one `graph run` process, started detached so it outlives the server (no daemon).
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import type { Socket } from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Launcher } from '../api-types.ts'

const CLI = fileURLToPath(new URL('./cli.ts', import.meta.url))
const START_TIMEOUT_MS = 10_000
const SAFE = /^[A-Za-z0-9][\w.-]*$/ // a file or run id, never a path

const tail = (s: string) => s.trim().split('\n').slice(-20).join('\n')

/** `claudeBin`, `agyBin` and `piBin` point the run and the prompt agent at other binaries; tests use fakes. */
export function createLauncher(o: { claudeBin?: string; agyBin?: string; piBin?: string; codexBin?: string; herdrBin?: string } = {}): Launcher {
  const claude = o.claudeBin ?? 'claude'
  return {
    start(project, file, { harness, host, model, effort }) {
      if (!SAFE.test(file)) return Promise.reject(new Error(`"${file}" is not a routine file name`))
      const args = [
        CLI, 'run', path.join(project, '.lattice/routines', file), '--yes', '--json', '--inbox', '--harness', harness,
        ...(host ? ['--host', host] : []),
        ...(model ? ['--model', model] : []),
        ...(effort ? ['--effort', effort] : []),
        ...(o.claudeBin ? ['--claude-bin', o.claudeBin] : []),
        ...(o.agyBin ? ['--agy-bin', o.agyBin] : []),
        ...(o.codexBin ? ['--codex-bin', o.codexBin] : []),
        ...(o.herdrBin ? ['--herdr-bin', o.herdrBin] : []),
        ...(o.piBin ? ['--pi-bin', o.piBin] : []),
      ]
      const child = spawn(process.execPath, args, { cwd: project, detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
      return new Promise((resolve, reject) => {
        let out = ''
        let err = ''
        let settled = false
        const done = (fail?: string, run?: string) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          if (fail !== undefined) return reject(new Error(fail))
          // Keep draining so the run never meets a closed pipe, but let the server exit without it.
          child.stdout.removeAllListeners('data'); child.stdout.resume(); child.stderr.removeAllListeners('data'); child.stderr.resume()
          ;(child.stdout as Socket).unref(); (child.stderr as Socket).unref(); child.unref()
          resolve({ run: run as string })
        }
        const timer = setTimeout(() => {
          try { process.kill(-(child.pid as number), 'SIGTERM') } catch { /* already gone */ }
          done(`the run did not start within ${START_TIMEOUT_MS / 1000} s: ${tail(err)}`)
        }, START_TIMEOUT_MS)
        child.stderr.on('data', (d) => { err += d })
        child.stdout.on('data', (d) => {
          out += d
          const line = out.split('\n')[0]
          if (!out.includes('\n')) return
          try { const j = JSON.parse(line); if (typeof j.started === 'string') return done(undefined, j.started) } catch { /* not the start line */ }
          done(tail(err) || line)
        })
        child.on('error', (e) => done(e.message))
        child.on('close', () => done(tail(err) || tail(out) || 'graph exited before the run started'))
      })
    },

    stop(project, run) {
      const notRunning = { stopped: false, reason: 'not running' }
      if (!SAFE.test(run) || run.includes('..')) return notRunning
      let pid: number
      try { pid = Number(readFileSync(path.join(project, '.lattice/runs', run, 'pid'), 'utf8')) } catch { return notRunning }
      if (!Number.isInteger(pid) || pid <= 0) return notRunning
      // The runner alone, so it can interrupt its sessions and record their spend; it then signals its group.
      // A group signal here would kill them first. The group is the fallback for a runner that has died.
      for (const target of [pid, -pid]) {
        try { process.kill(target, 'SIGTERM'); return { stopped: true } } catch { /* try the next */ }
      }
      return notRunning
    },

    prompt(project, text, file) {
      const cli = `node ${CLI}`
      const dir = path.join(project, '.lattice/roles')
      const roles = existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith('.md')).map((f) => f.slice(0, -3)).sort() : []
      const brief =
        `You edit this project's routines, and only through \`${cli} new|show|add|wrap|set|rm\` on files under .lattice/routines/.` +
        (file ? ` The routine open in the app is .lattice/routines/${file}: change it only when the request is a change to it. If the request describes a whole routine, create a new file with \`new\` and never overwrite ${file}.` : '') +
        (roles.length ? ` Give each agent step one of this project's roles: ${roles.join(', ')}.` : '') +
        ` Unless the request says otherwise, give every agent step budget usd 0.10, turns 6, minutes 5, and every loop limits.iterations and limits.usd.` +
        ` Run \`${cli} show\` after each edit to check it. Finish with one sentence on what changed, and the routine's file name on its own last line.\n\nRequest: ${text}`
      const args = ['-p', brief, '--model', 'sonnet', '--safe-mode', '--max-turns', '40', '--max-budget-usd', '0.50', '--allowedTools', `Bash(${cli} *)`, '--output-format', 'json']
      return new Promise((resolve) => {
        let out = ''
        let err = ''
        const child: ChildProcess = spawn(claude, args, { cwd: project, stdio: ['ignore', 'pipe', 'pipe'] })
        child.stdout?.on('data', (d) => { out += d })
        child.stderr?.on('data', (d) => { err += d })
        child.on('error', (e) => resolve({ ok: false, summary: e.message, usd: 0 }))
        child.on('close', () => {
          try {
            const r = JSON.parse(out) as { is_error?: boolean; result?: string; total_cost_usd?: number }
            const lines = (r.result ?? '').trim().split('\n')
            // Agents often name the file with its folder or in backticks; keep just the name.
            const last = path.basename((lines.at(-1) ?? '').trim().replace(/^`|`$/g, ''))
            const named = SAFE.test(last) && last.endsWith('.json')
            resolve({ ok: !r.is_error, summary: (named ? lines.slice(0, -1) : lines).join('\n').trim(), ...(named ? { file: last } : {}), usd: r.total_cost_usd ?? 0 })
          } catch { resolve({ ok: false, summary: tail(err) || tail(out) || 'the agent returned nothing', usd: 0 }) }
        })
      })
    },
  }
}

export const launcher: Launcher = createLauncher()
