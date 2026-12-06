// The executor: the I/O half of the runner's one seam (`Executor` in core/run.ts). It turns a step
// into an attempt folder, a headless session and a validated result, and runs the effects
// conditions need (commands, judges, approvals). The runner never sees a file or a process.
import { exec } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { leaves, resolve } from '../core/conditions.ts'
import type { AgentRun, Condition, Result, Role, Routine, Source, Step } from '../core/model.ts'
import type { Attempt, Executor } from '../core/run.ts'
import { walk } from '../core/walk.ts'
import type { resume, SessionOutcome, SessionSpec, start } from './host-claude.ts'
import type { RunFolder } from './run-folder.ts'

export type ExecutorDeps = {
  repo: string; run: RunFolder; routine: Routine
  host: { start: typeof start; resume: typeof resume } // the real host, or a fake in tests
  ask: (question: string) => Promise<boolean>
  judgeUsd: number
}

export const DEFAULT_CONTEXT_TOKENS = 20_000 // default, review
const CHARS_PER_TOKEN = 4
const JUDGE_TOOLS = ['Read', 'Grep', 'Glob']
const JUDGE_SCHEMA = { type: 'object', properties: { score: { type: 'number' }, reason: { type: 'string' } }, required: ['score', 'reason'] }
const NAMED_BUDGET: Record<string, string> = { max_turns: 'turn', max_budget: 'dollar', timeout: 'minute' }

type Cut = { source: string; kept: number; of: number }

export function createExecutor(d: ExecutorDeps): Executor {
  const attempts = new Map<string, number>() // per step, across the whole run
  const sessions = new Map<string, string>() // a step's latest session id
  let judges = 0

  const command = (cmd: string) => new Promise<{ code: number; output: string }>((done) => {
    // `2>&1` makes the shell interleave stdout and stderr in the order they were written.
    exec(`(${cmd}) 2>&1`, { cwd: d.repo, maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => {
      const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0
      done({ code, output: stdout })
    })
  })

  async function agent(s: Step, a: AgentRun, ctx: Parameters<Executor['step']>[1]) {
    const n = (attempts.get(s.id) ?? 0) + 1
    attempts.set(s.id, n)
    let spent = 0 // a failed attempt still spent money, so its error carries it
    const fail = (why: string) => Object.assign(new Error(`step ${s.id} attempt ${n}: ${why}`), { usd: spent })
    const dir = d.run.attemptDir(s.id, n)
    const rel = (f: string) => path.join(path.relative(d.run.dir, dir), f)

    const role = readRole(d.repo, a.role)
    if (!role) throw fail(`role "${a.role}" not found in .gw/roles/`)

    const { text, sources, cut } = await assemble(role, a, s, ctx.outputs)
    const instructionsFile = path.join(dir, 'instructions.md')
    writeFileSync(instructionsFile, text)

    const settings = a.settings ?? 'isolated'
    const prior = a.session === 'resume' ? sessions.get(s.id) : undefined // a falsy id means no earlier session: start fresh
    const spec: SessionSpec = {
      cwd: d.repo, prompt: promptFor(a, s, ctx.outputs), instructionsFile, settings,
      model: a.model, effort: a.effort, budget: a.budget, transcript: path.join(dir, 'transcript.jsonl'),
    }
    const out = prior ? await d.host.resume(prior, spec) : await d.host.start(spec)
    if (out.session) sessions.set(s.id, out.session)
    spent = out.usd

    // Written before the result is checked, so a failed attempt has a manifest too.
    writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
      step: s.id, attempt: n, session: out.session, resumed: Boolean(prior), settings,
      role: role.name, skills: role.skills ?? [], hooks: role.hooks ?? [],
      instructionsFile: rel('instructions.md'), sources, cut,
      model: a.model, effort: a.effort, budget: a.budget, loaded: out.loaded,
      ended: out.ended, usd: out.usd, turns: out.turns,
    }, null, 2))

    if (out.ended !== 'success') throw fail(NAMED_BUDGET[out.ended] ? `hit its ${NAMED_BUDGET[out.ended]} budget` : out.error ?? 'the session failed')
    const result = readResult(path.join(dir, 'result.json'), s.out ?? [])
    if (typeof result === 'string') throw fail(result)
    if (result.status !== 'done') throw fail(`reported ${result.status}: ${result.summary}${result.escalate ? ` (${result.escalate.reason})` : ''}`)

    const attempt: Attempt = { n, session: out.session || undefined, usd: out.usd, dir: path.relative(d.run.dir, dir), ended: out.ended, status: result.status }
    return { output: result.outputs ?? {}, usd: out.usd, attempt }
  }

  async function assemble(role: Role, a: AgentRun, s: Step, outputs: Parameters<Executor['step']>[1]['outputs']) {
    const parts: { name: string; text: string }[] = [{ name: `role ${role.name}`, text: role.rules }]
    if (d.routine.global?.instructions) parts.push({ name: 'global instructions', text: d.routine.global.instructions })
    const gathered = [...(d.routine.global?.context?.sources ?? []), ...(a.context?.sources ?? [])]
    for (const src of gathered) parts.push({ name: describeSource(src), text: await read(src, outputs) })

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
    const contract = `\n## Result\n\nWhen you finish, write a JSON file to ${path.join(d.run.dir, s.id, String(attempts.get(s.id)), 'result.json')} shaped as\n` +
      '{"status": "done" | "blocked" | "escalate", "summary": "<one sentence>", "outputs": {…}, "escalate": {"reason": "…"}}\n' +
      `"outputs" must hold these keys: ${keys}. Report "blocked" if you cannot continue. The runner reads only this file, never your terminal text.\n`
    return { text: body + contract, sources: gathered.map(describeSource), cut }
  }

  async function read(src: Source, outputs: Parameters<Executor['step']>[1]['outputs']): Promise<string> {
    if (src.kind === 'file') return existsSync(path.resolve(d.repo, src.path)) ? readFileSync(path.resolve(d.repo, src.path), 'utf8') : `(missing file ${src.path})`
    if (src.kind === 'output') return JSON.stringify(resolve(src.ref, outputs) ?? null, null, 2)
    return (await command(src.command)).output
  }

  async function judge(criteria: string[], seen: Record<string, unknown>) {
    const n = ++judges
    const dir = path.join(d.run.dir, 'judges', String(n))
    const cond = findJudge(d.routine, criteria)
    mkdirSync(dir, { recursive: true })
    const instructionsFile = path.join(dir, 'instructions.md')
    writeFileSync(instructionsFile,
      'You are a judge. Inspect the evidence read-only and score the work against every criterion from 0 to 1, with a one-sentence reason.\n' +
      'You never change anything. Answer only with the structured result.\n')
    const prompt = `Criteria:\n${criteria.map((c) => `- ${c}`).join('\n')}\n\nEvidence to inspect: ${(cond?.inspects ?? []).join(', ') || 'none named'}\n\nOutputs under judgment:\n${JSON.stringify(seen, null, 2)}`
    const out = await d.host.start({
      cwd: d.repo, prompt, instructionsFile, settings: 'isolated', model: cond?.model,
      budget: { usd: d.judgeUsd }, jsonSchema: JUDGE_SCHEMA, tools: JUDGE_TOOLS, transcript: path.join(dir, 'transcript.jsonl'),
    })
    writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({
      judge: n, criteria, inspects: cond?.inspects ?? [], session: out.session, settings: 'isolated', tools: JUDGE_TOOLS,
      model: cond?.model, budget: { usd: d.judgeUsd }, loaded: out.loaded, ended: out.ended, usd: out.usd, turns: out.turns,
    }, null, 2))
    return { ...verdictOf(out), usd: out.usd }
  }

  return {
    command,
    judge,
    approve: (who) => d.ask(`${who}, do you approve?`),
    async step(s, ctx) {
      switch (s.run.kind) {
        case 'agent': return agent(s, s.run, ctx)
        case 'command': return { output: await command(s.run.command) }
        case 'human': return { output: { approved: await d.ask(`${s.run.who}: ${s.run.ask}`) } }
      }
    },
  }
}

function promptFor(a: AgentRun, s: Step, outputs: Parameters<Executor['step']>[1]['outputs']): string {
  const inputs = Object.fromEntries((s.in ?? []).map((ref) => [ref, resolve(ref, outputs)]))
  return `${a.prompt ?? ''}${s.in?.length ? `\n\nInputs:\n${JSON.stringify(inputs, null, 2)}` : ''}`.trim()
}

const describeSource = (s: Source) => (s.kind === 'file' ? `file ${s.path}` : s.kind === 'output' ? `output ${s.ref}` : `command ${s.command}`)

/** `.gw/roles/<name>.md`: optional frontmatter with `key: [a, b]` lines, then the rules. */
function readRole(repo: string, name: string): Role | undefined {
  const file = path.join(repo, '.gw/roles', `${name}.md`)
  if (!/^[\w.-]+$/.test(name) || name.includes('..') || !existsSync(file)) return undefined
  const raw = readFileSync(file, 'utf8')
  const m = raw.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/)
  const role: Role = { name, rules: (m ? m[2] : raw).trim() }
  for (const line of (m ? m[1] : '').split('\n')) {
    const kv = line.match(/^(skills|hooks):\s*\[(.*)\]\s*$/)
    if (kv) role[kv[1] as 'skills' | 'hooks'] = kv[2].split(',').map((x) => x.trim()).filter(Boolean)
  }
  return role
}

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

function verdictOf(out: SessionOutcome): { score: number; reason: string } {
  const s = out.structured as { score?: unknown; reason?: unknown } | undefined
  if (out.ended !== 'success') return { score: 0, reason: `judge session failed: ${out.error ?? out.ended}` }
  if (!s || typeof s.score !== 'number' || typeof s.reason !== 'string') return { score: 0, reason: 'judge returned no valid score' }
  return { score: s.score, reason: s.reason }
}

/** Effects.judge gets only criteria, so the condition (and its `inspects`) is found by those criteria. */
function findJudge(r: Routine, criteria: string[]): Extract<Condition, { kind: 'judge' }> | undefined {
  const key = JSON.stringify(criteria)
  for (const { block } of walk(r.blocks)) {
    const c = block.kind === 'loop' ? block.until : block.kind === 'gate' ? block.pass : undefined
    const hit = c && leaves(c).find((l) => l.kind === 'judge' && JSON.stringify(l.criteria) === key)
    if (hit && hit.kind === 'judge') return hit
  }
  return undefined
}
