// Pure formatters for inner-harness transcripts (Claude, agy, pi) and outer-harness RunEvents.
// Shared by CLI verbose output and the GUI Logs tab (zero Node imports).
import type { RunEvent } from './run.ts'

export type FormattedLine = {
  kind: 'text' | 'tool' | 'result' | 'error' | 'system' | 'raw'
  text: string
}

const shortJson = (v: unknown, max = 140): string => {
  const s = typeof v === 'string' ? v : JSON.stringify(v)
  return s && s.length > max ? `${s.slice(0, max - 1)}…` : (s ?? '')
}

/** One assistant turn's content as a line: tools first in spirit, text joins with ` | `. Null when there is nothing to say. */
function contentSummary(content: unknown): FormattedLine | null {
  if (typeof content === 'string') return content.trim() ? { kind: 'text', text: content.trim() } : null
  if (!Array.isArray(content)) return null
  const parts: FormattedLine[] = []
  for (const b of content) {
    if (!b || typeof b !== 'object') continue
    const block = b as Record<string, unknown>
    if (block.type === 'tool_use' && typeof block.name === 'string') {
      parts.push({ kind: 'tool', text: `tool ${block.name} ${shortJson(block.input ?? {})}` })
    } else if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
      parts.push({ kind: 'text', text: block.text.trim() })
    }
  }
  if (!parts.length) return null
  const hasTool = parts.some((p) => p.kind === 'tool')
  return { kind: hasTool ? 'tool' : 'text', text: parts.map((p) => p.text).join(' | ') }
}

/**
 * One JSONL line from an inner-harness transcript, as a line a person can read.
 * Null: nothing worth printing (streaming deltas, turn bookkeeping, unknown events). Raw: not JSON, so stderr and plain logs survive.
 */
export function formatTranscriptLine(rawLine: string): FormattedLine | null {
  const trimmed = rawLine.trim()
  if (!trimmed) return null
  let m: Record<string, unknown>
  try {
    const parsed = JSON.parse(trimmed)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { kind: 'raw', text: trimmed }
    m = parsed as Record<string, unknown>
  } catch {
    return { kind: 'raw', text: trimmed }
  }

  // Claude Code stream-json
  if (m.type === 'system' && m.subtype === 'init') {
    return { kind: 'system', text: `init model=${String(m.model ?? 'default')} permission=${String(m.permissionMode ?? '')}` }
  }
  if (m.type === 'assistant' && m.message && typeof m.message === 'object') {
    return contentSummary((m.message as Record<string, unknown>).content)
  }
  if (m.type === 'result') {
    const isErr = Boolean(m.is_error) || (typeof m.subtype === 'string' && m.subtype !== 'success')
    const msg = typeof m.result === 'string' ? m.result : Array.isArray(m.errors) ? m.errors.join('; ') : String(m.subtype ?? 'done')
    return { kind: isErr ? 'error' : 'result', text: `result (${String(m.subtype ?? 'done')}): ${shortJson(msg, 240)}` }
  }

  // agy stream-json
  if (m.event === 'init' && m.init && typeof m.init === 'object') {
    const init = m.init as Record<string, unknown>
    return { kind: 'system', text: `init agy model=${String(init.model ?? 'default')}` }
  }
  if (m.event === 'tool_use') {
    return { kind: 'tool', text: `tool ${String(m.tool ?? m.name ?? 'call')} ${shortJson(m.input ?? m.args ?? {})}` }
  }
  if (m.event === 'message' && typeof m.text === 'string' && m.text.trim()) {
    return { kind: 'text', text: m.text.trim() }
  }
  if (m.event === 'error') {
    return { kind: 'error', text: `error: ${shortJson(m.error ?? m.message ?? m, 240)}` }
  }
  if (m.event === 'result' && m.result && typeof m.result === 'object') {
    const r = m.result as Record<string, unknown>
    const ok = r.status === 'SUCCESS'
    return { kind: ok ? 'result' : 'error', text: `result (${String(r.status ?? 'unknown')}): ${shortJson(r.error ?? r.response ?? '', 240)}` }
  }

  // pi `-p --mode json`: session, agent_start, turn_start/turn_end, message_start/update/end,
  // tool_execution_start/update/end, agent_end, agent_settled (shapes per src/node/fixtures/fake-pi.mjs).
  if (m.type === 'session') return { kind: 'system', text: `session pi id=${String(m.id ?? '')}` }
  if (m.type === 'tool_execution_start') return { kind: 'tool', text: `tool ${String(m.toolName ?? 'call')} ${shortJson(m.args ?? {})}` }
  if (m.type === 'tool_execution_end') {
    const failed = Boolean(m.isError)
    const result = m.result === undefined ? '' : `: ${shortJson(m.result, 160)}`
    return { kind: failed ? 'error' : 'result', text: `tool ${String(m.toolName ?? 'call')} ${failed ? 'failed' : 'done'}${result}` }
  }
  if (m.type === 'message_end' && m.message && typeof m.message === 'object') {
    const msg = m.message as Record<string, unknown>
    if (msg.role === 'assistant') {
      if (typeof msg.errorMessage === 'string' && msg.errorMessage) return { kind: 'error', text: msg.errorMessage }
      return contentSummary(msg.content)
    }
  }
  if (m.type === 'agent_end') return { kind: 'result', text: 'agent finished' }
  // `agent_start`, `turn_start`, `turn_end`, `message_start`, `message_update` (streaming deltas),
  // `tool_execution_update` (partial output) and `agent_settled` are bookkeeping or noise: skip them.
  if (m.type === 'agent_start' || m.type === 'agent_settled' || m.type === 'turn_start' || m.type === 'turn_end') return null
  if (m.type === 'message_start' || m.type === 'message_update' || m.type === 'tool_execution_update') return null

  return null
}

/** The `HH:MM:SS` of an ISO timestamp, or the whole string when it is not one. */
const hhmmss = (iso: string) => {
  const m = /T(\d{2}:\d{2}:\d{2})/.exec(iso)
  return m ? m[1]! : iso
}

/** One `log.jsonl` event as a terminal line: its level decides stdout or stderr, and the GUI colours it. */
export function formatRunEventLine(entry: { at: string; event: RunEvent }): { level: 'info' | 'warn' | 'error'; text: string } {
  const t = `[${hhmmss(entry.at)}]`
  const e = entry.event
  const tag = 'item' in e && e.item ? ` (${e.item})` : ''
  switch (e.type) {
    case 'step':
      return { level: e.state === 'failed' ? 'error' : 'info', text: `${t} step ${e.id}${tag} → ${e.state}` }
    case 'attempt-start':
      return { level: 'info', text: `${t} start ${e.step} #${e.n}${tag}${e.harness ? ` [${e.harness}${e.model ? `/${e.model}` : ''}]` : ''}` }
    case 'attempt':
      return {
        level: e.attempt.failure ? 'error' : 'info',
        text: `${t} attempt ${e.step} #${e.attempt.n}${tag} ended=${e.attempt.ended} ($${e.attempt.usd.toFixed(4)})${e.attempt.failure ? ` [${e.attempt.failure.code}] ${e.attempt.failure.summary}` : ''}`,
      }
    case 'command-log':
      return {
        level: e.exitCode !== undefined && e.exitCode !== 0 ? 'warn' : 'info',
        text: `${t} cmd ${e.label}${tag} stream=${e.stream}${e.exitCode !== undefined ? ` exit=${e.exitCode}` : ' started'}`,
      }
    case 'system':
      return { level: e.level, text: `${t} ${e.level.toUpperCase()}${e.code ? ` [${e.code}]` : ''}${e.at ? ` (${e.at})` : ''}: ${e.message}` }
    case 'iteration':
      return { level: 'info', text: `${t} loop ${e.loop}${tag} iteration #${e.n}` }
    case 'verdict':
      return { level: e.verdict.pass ? 'info' : 'warn', text: `${t} verdict ${e.at}${tag} ${e.verdict.pass ? 'PASS' : 'FAIL'}: ${e.verdict.detail.split('\n')[0]}` }
    case 'pinned':
      return { level: e.missing.length ? 'warn' : 'info', text: `${t} pin ${e.loop}: ${e.files.length} files${e.missing.length ? ` (${e.missing.length} missing)` : ''}` }
    case 'pin-changed':
      return { level: 'error', text: `${t} PIN CHANGED in ${e.loop}: ${e.changed.join(', ')}` }
    case 'escalation':
      return { level: 'warn', text: `${t} escalation at ${e.at}${tag}: ${e.reason}` }
    case 'answer':
      return { level: 'info', text: `${t} answer at ${e.at}${tag}: ${e.answer ? `${e.answer.decision} (${e.answer.by})` : 'unanswered'}` }
    case 'route':
      return { level: 'info', text: `${t} branch ${e.at}${tag} → ${e.case ?? 'none'}` }
    case 'item':
      return { level: 'info', text: `${t} map ${e.map} item ${e.index + 1}/${e.of}` }
    case 'join':
      return { level: 'info', text: `${t} join ${e.at} (${e.join}): ${e.ok}/${e.of} ok` }
    case 'call':
      return { level: 'info', text: `${t} call ${e.at} → child run ${e.run}` }
    case 'exit':
      return {
        level: e.state === 'failed' ? 'error' : e.state === 'limit' ? 'warn' : 'info',
        text: `${t} exit ${e.at}${tag} state=${e.state}${e.failure ? ` [${e.failure.code}]` : ''}: ${e.reason}`,
      }
    case 'end':
      return { level: e.state === 'failed' ? 'error' : 'info', text: `${t} run ended: ${e.state}${e.usd !== undefined ? ` ($${e.usd.toFixed(4)})` : ''}` }
  }
}
