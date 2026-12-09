// Pure failure taxonomy and classifiers shared by the runner, CLI, API, and GUI.
// No Node I/O imports: runs identically in browser and Node 26.

export const FAILURE_CODES = [
  'startup-failed',
  'runner-crash',
  'role-missing',
  'pin-changed',
  'limit-reached',
  'harness-not-found',
  'harness-auth',
  'harness-rate-limit',
  'harness-budget',
  'harness-crash',
  'harness-cancelled',
  'result-missing',
  'result-invalid',
  'agent-blocked',
  'command-failed',
] as const

export type FailureCode = (typeof FAILURE_CODES)[number]

export const FAILURE_SOURCES = [
  'outer-harness',
  'inner-harness',
  'agent-contract',
  'command',
  'guardrail',
] as const

export type FailureSource = (typeof FAILURE_SOURCES)[number]
export type SystemLevel = 'info' | 'warn' | 'error'

export type FailureInfo = {
  code: FailureCode
  source: FailureSource
  summary: string
  rawError: string
  hint?: string
  at?: string
  attempt?: number
  harness?: string
  exitCode?: number | null
  stderrTail?: string
  logStream?: string
  /** The end of the session's last message, kept when it ended without a usable result. */
  lastMessage?: string
}

/** The code in plain words, for the surface. */
export const CODE_LABELS: Record<FailureCode, string> = {
  'startup-failed': 'Run did not start',
  'runner-crash': 'Run stopped unexpectedly',
  'role-missing': 'Missing role',
  'pin-changed': 'Files changed mid-loop',
  'limit-reached': 'Limit reached',
  'harness-not-found': 'Agent not installed',
  'harness-auth': 'Sign-in problem',
  'harness-rate-limit': 'Rate limit',
  'harness-budget': 'Budget reached',
  'harness-crash': 'Agent stopped',
  'harness-cancelled': 'Agent cancelled',
  'result-missing': 'No result written',
  'result-invalid': 'Unreadable result',
  'agent-blocked': 'Agent is blocked',
  'command-failed': 'Command failed',
}

const MAX_LAST_MESSAGE = 600
/** The end of a message is where an agent says why it is stopping. */
const lastWords = (text: string | undefined) => {
  const t = text?.trim()
  return !t ? undefined : t.length > MAX_LAST_MESSAGE ? `…${t.slice(1 - MAX_LAST_MESSAGE)}` : t
}

const MAX_TAIL_LINES = 40
const MAX_TAIL_CHARS = 4000

export function tailText(text: string | undefined, lines = MAX_TAIL_LINES, maxChars = MAX_TAIL_CHARS): string | undefined {
  if (!text) return undefined
  const trimmed = text.trim()
  if (!trimmed) return undefined
  const sliced = trimmed.split('\n').slice(-lines).join('\n')
  return sliced.length > maxChars ? sliced.slice(-maxChars) : sliced
}

const AUTH_RE = /not logged in|please run \/login|unauthenticated|unauthorized|invalid api key|authentication failed|401\b/i
const RATE_RE = /rate[- ]?limit|too many requests|quota exceeded|resource_exhausted|429\b/i
const ENOENT_RE = /\bENOENT\b|command not found|not found/i

const BUDGET_LABEL: Record<string, string> = {
  max_turns: 'turn budget',
  max_budget: 'dollar budget',
  timeout: 'minute budget',
}

export function classifyHostFailure(o: {
  ended: string
  error?: string
  stderr?: string
  exitCode?: number | null
  harness: string
  at: string
  attempt: number
  logStream?: string
}): FailureInfo {
  const stderrTail = tailText(o.stderr)
  const combined = `${o.error ?? ''}\n${stderrTail ?? ''}`.trim()
  const rawError = o.error?.trim() || stderrTail || `${o.harness} ended with ${o.ended}`
  const base = {
    source: 'inner-harness' as const,
    at: o.at,
    attempt: o.attempt,
    harness: o.harness,
    ...(o.exitCode !== undefined ? { exitCode: o.exitCode } : {}),
    ...(stderrTail ? { stderrTail } : {}),
    ...(o.logStream ? { logStream: o.logStream } : {}),
  }

  if (o.ended === 'cancelled') {
    return { ...base, code: 'harness-cancelled', summary: `${o.harness} session was cancelled`, rawError }
  }
  if (o.ended in BUDGET_LABEL) {
    const which = BUDGET_LABEL[o.ended]!
    return {
      ...base,
      code: 'harness-budget',
      summary: `${o.harness} hit its ${which} on ${o.at}`,
      rawError,
      hint: o.ended === 'max_turns'
        ? `Remove budget.turns from step "${o.at}" (spend and minutes already cap it) or narrow its prompt.`
        : `Raise budget.${o.ended === 'max_budget' ? 'usd' : 'minutes'} on step "${o.at}" or narrow its prompt.`,
    }
  }
  if (ENOENT_RE.test(combined) && (!o.exitCode || o.exitCode === 127)) {
    return {
      ...base,
      code: 'harness-not-found',
      summary: `Inner harness "${o.harness}" could not be launched`,
      rawError,
      hint: `Ensure "${o.harness}" is installed and on PATH, or pass --${o.harness}-bin.`,
    }
  }
  if (AUTH_RE.test(combined)) {
    return {
      ...base,
      code: 'harness-auth',
      summary: `Authentication failed for ${o.harness}`,
      rawError,
      hint: `Sign in to "${o.harness}" in your terminal and retry the run.`,
    }
  }
  if (RATE_RE.test(combined)) {
    return {
      ...base,
      code: 'harness-rate-limit',
      summary: `${o.harness} hit a rate or quota limit`,
      rawError,
      hint: 'Wait briefly, switch models, or check provider quota before retrying.',
    }
  }
  return {
    ...base,
    code: 'harness-crash',
    summary: o.exitCode != null ? `${o.harness} exited with code ${o.exitCode}` : `${o.harness} session failed`,
    rawError,
    hint: 'Open the step stderr and transcript in the Logs tab for the full inner-harness output.',
  }
}

export function classifyContractFailure(o: {
  reason: string
  at: string
  attempt?: number
  harness?: string
  blocked?: boolean
  missingRole?: boolean
  logStream?: string
  /** The step's budget.turns, if it set one. */
  turns?: number
  lastMessage?: string
}): FailureInfo {
  const base = {
    at: o.at,
    ...(o.attempt !== undefined ? { attempt: o.attempt } : {}),
    ...(o.harness ? { harness: o.harness } : {}),
    ...(o.logStream ? { logStream: o.logStream } : {}),
    rawError: o.reason,
  }
  if (o.missingRole) {
    return {
      ...base,
      code: 'role-missing',
      source: 'outer-harness',
      summary: `Missing role for step "${o.at}"`,
      hint: 'Create the missing .lattice/roles/<name>.md file or update the step role.',
    }
  }
  if (o.blocked) {
    return {
      ...base,
      code: 'agent-blocked',
      source: 'agent-contract',
      summary: `Agent reported blocked on "${o.at}"`,
      hint: 'Inspect the agent summary and transcript to unblock the step.',
    }
  }
  const lastMessage = lastWords(o.lastMessage)
  const said = { ...base, ...(lastMessage ? { lastMessage } : {}) }
  if (/no result\.json/i.test(o.reason)) {
    return {
      ...said,
      code: 'result-missing',
      source: 'agent-contract',
      summary: `Agent finished "${o.at}" without writing result.json`,
      hint: o.turns !== undefined
        ? `Step "${o.at}" has a budget.turns cap of ${o.turns}, which can cut an agent off; remove it, or open the transcript to see why it stopped.`
        : lastMessage
          ? 'It ended its turn early; read its last message. The step should finish all its work and write result.json before it stops.'
          : 'It ended its turn early. Open the transcript to see why.',
    }
  }
  return {
    ...said,
    code: 'result-invalid',
    source: 'agent-contract',
    summary: `Invalid result.json from "${o.at}"`,
    hint: 'Ensure the step prompt lists every required key declared in "out".',
  }
}

export function classifyCommandFailure(o: {
  label: string
  code: number
  output: string
  at?: string
  logStream?: string
}): FailureInfo {
  const rawError = tailText(o.output) ?? `Command exited with code ${o.code} and produced no output.`
  return {
    code: 'command-failed',
    source: 'command',
    summary: `${o.label} failed (exit ${o.code})`,
    rawError,
    exitCode: o.code,
    ...(o.at ? { at: o.at } : {}),
    ...(o.logStream ? { logStream: o.logStream } : {}),
    hint: 'Inspect the command output in the Logs tab.',
  }
}

export function formatFailureForCopy(f: FailureInfo, meta?: { runId?: string; runDir?: string }): string {
  const lines = [
    `Failure: ${f.code} (${f.source})`,
    `Summary: ${f.summary}`,
  ]
  if (f.at) lines.push(`Step: ${f.at}${f.attempt !== undefined ? ` (attempt ${f.attempt})` : ''}`)
  if (f.harness) lines.push(`Harness: ${f.harness}`)
  if (f.exitCode !== undefined && f.exitCode !== null) lines.push(`Exit code: ${f.exitCode}`)
  if (meta?.runId) lines.push(`Run: ${meta.runId}`)
  if (meta?.runDir) lines.push(`Folder: ${meta.runDir}`)
  if (f.logStream) lines.push(`Log stream: ${f.logStream}`)
  if (f.hint) lines.push(`Hint: ${f.hint}`)
  if (f.lastMessage) lines.push('', 'Last message:', f.lastMessage)
  lines.push('', 'Error:', f.rawError)
  if (f.stderrTail && f.stderrTail !== f.rawError) {
    lines.push('', 'Stderr tail:', f.stderrTail)
  }
  return lines.join('\n')
}
