// Pure formatters for inner-harness transcripts (Claude, agy, pi) and outer-harness RunEvents.
// Shared by CLI verbose output and the GUI Logs tab (zero Node imports).
import type { RunEvent } from './run.ts'

export type FormattedLine = {
  kind: 'thinking' | 'text' | 'tool' | 'result' | 'error' | 'system' | 'raw'
  text: string
  /** Ties a tool call to its result (Claude `tool_use_id`, pi `toolCallId`), so a view can show them as one row. */
  callId?: string
}

const fullJson = (v: unknown): string => {
  if (typeof v === 'string') return v
  const compact = JSON.stringify(v)
  if (!compact) return ''
  return compact.length > 120 ? JSON.stringify(v, null, 2) : compact
}

const shortText = (v: unknown, max = 140): string => {
  const s = (typeof v === 'string' ? v : JSON.stringify(v) ?? '').replace(/\s+/g, ' ').trim()
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}

/** Pulls readable text out of a tool result (string, content-block array, or pi `{ content: [...] }`). */
function readableResult(v: unknown): string {
  if (typeof v === 'string') return v.trimEnd()
  if (Array.isArray(v)) {
    const texts = v
      .filter((b): b is Record<string, unknown> => Boolean(b && typeof b === 'object'))
      .map((b) => (b.type === 'text' && typeof b.text === 'string' ? b.text : JSON.stringify(b)))
      .filter(Boolean)
    return (texts.length > 0 ? texts.join('\n') : JSON.stringify(v)).trimEnd()
  }
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>
    if (Array.isArray(o.content)) {
      const texts = o.content
        .filter((b): b is Record<string, unknown> => Boolean(b && typeof b === 'object'))
        .filter((b) => b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text as string)
      if (texts.length > 0) return texts.join('\n').trimEnd()
    }
  }
  return fullJson(v)
}

/** Extracts full, untruncated blocks from an assistant content array or string. */
function assistantBlocks(content: unknown, opts: { includeToolUse: boolean }): FormattedLine[] {
  if (typeof content === 'string') return content.trim() ? [{ kind: 'text', text: content.trim() }] : []
  if (!Array.isArray(content)) return []
  const parts: FormattedLine[] = []
  for (const b of content) {
    if (!b || typeof b !== 'object') continue
    const block = b as Record<string, unknown>
    if (block.type === 'thinking' && typeof block.thinking === 'string' && block.thinking.trim()) {
      parts.push({ kind: 'thinking', text: `thinking: ${block.thinking.trim()}` })
    } else if (block.type === 'text' && typeof block.text === 'string' && block.text.trim()) {
      parts.push({ kind: 'text', text: block.text.trim() })
    } else if (opts.includeToolUse && block.type === 'tool_use' && typeof block.name === 'string') {
      parts.push({ kind: 'tool', text: `tool ${block.name} ${fullJson(block.input ?? {})}`, ...(typeof block.id === 'string' ? { callId: block.id } : {}) })
    }
  }
  return parts
}

/** Extracts Claude `tool_result` blocks carried inside a `user` message. */
function claudeToolResults(content: unknown): FormattedLine[] {
  if (!Array.isArray(content)) return []
  const parts: FormattedLine[] = []
  for (const b of content) {
    if (!b || typeof b !== 'object') continue
    const block = b as Record<string, unknown>
    if (block.type !== 'tool_result') continue
    const isErr = Boolean(block.is_error)
    const body = readableResult(block.content ?? '')
    const prefix = isErr ? 'tool result (error)' : 'tool result'
    parts.push({ kind: isErr ? 'error' : 'result', text: body ? `${prefix}: ${body}` : prefix, ...(typeof block.tool_use_id === 'string' ? { callId: block.tool_use_id } : {}) })
  }
  return parts
}

// Codex redraws this status line whenever its session title changes.
export const isCodexFooter = (line: string) =>
  /^gpt-[\w.-]+\s+(?:minimal|low|medium|high|xhigh|max|ultra|persistent)\s+·\s+(?:[~/]|[a-z]:\\)/i.test(line)

/**
 * One JSONL line from an inner-harness transcript, as full readable entries in their native order, with nothing cut.
 * Empty array: nothing worth showing (streaming deltas, turn bookkeeping, unknown events). Raw: not JSON, so stderr survives.
 */
export function formatTranscriptEntries(rawLine: string): FormattedLine[] {
  const trimmed = rawLine.trim()
  if (!trimmed) return []
  let m: Record<string, unknown>
  try {
    const parsed = JSON.parse(trimmed)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [{ kind: 'raw', text: trimmed }]
    m = parsed as Record<string, unknown>
  } catch {
    return [{ kind: 'raw', text: trimmed }]
  }

  if (m.type === 'herdr' && typeof m.message === 'string') return isCodexFooter(m.message) ? [] : [{ kind: 'system', text: m.message }]

  if (m.type === 'item.completed' || m.type === 'item.started') {
    const item = m.item as Record<string, unknown> | undefined
    if (item?.type === 'agent_message' && typeof item.text === 'string') return [{ kind: 'text', text: item.text }]
    if (item?.type === 'command_execution') return [{ kind: 'tool', text: String(item.command) + (item.aggregated_output ? '\n→ ' + item.aggregated_output : '') }]
    if (item?.type === 'mcp_tool_call' && m.type === 'item.started') return [{ kind: 'tool', text: `tool ${item.server}.${item.tool}` }]
    if (item?.type === 'file_change') return [{ kind: 'tool', text: 'Files: ' + JSON.stringify(item.changes) }]
  }
  if (m.type === 'turn.failed') return [{ kind: 'error', text: String((m.error as {message?: string})?.message ?? 'Codex failed') }]

  // Claude Code stream-json
  if (m.type === 'system' && m.subtype === 'init') {
    return [{ kind: 'system', text: `init model=${String(m.model ?? 'default')} permission=${String(m.permissionMode ?? '')}` }]
  }
  if (m.type === 'assistant' && m.message && typeof m.message === 'object') {
    return assistantBlocks((m.message as Record<string, unknown>).content, { includeToolUse: true })
  }
  if (m.type === 'user' && m.message && typeof m.message === 'object') {
    return claudeToolResults((m.message as Record<string, unknown>).content)
  }
  if (m.type === 'result') {
    const isErr = Boolean(m.is_error) || (typeof m.subtype === 'string' && m.subtype !== 'success')
    const msg = typeof m.result === 'string' ? m.result : Array.isArray(m.errors) ? m.errors.join('; ') : String(m.subtype ?? 'done')
    return [{ kind: isErr ? 'error' : 'result', text: `result (${String(m.subtype ?? 'done')}): ${msg}` }]
  }

  // agy stream-json
  if (m.event === 'init' && m.init && typeof m.init === 'object') {
    const init = m.init as Record<string, unknown>
    return [{ kind: 'system', text: `init agy model=${String(init.model ?? 'default')}` }]
  }
  if (m.event === 'thinking') {
    const thought = typeof m.thinking === 'string' ? m.thinking : typeof m.text === 'string' ? m.text : ''
    return thought.trim() ? [{ kind: 'thinking', text: `thinking: ${thought.trim()}` }] : []
  }
  if (m.event === 'tool_use') {
    return [{ kind: 'tool', text: `tool ${String(m.tool ?? m.name ?? 'call')} ${fullJson(m.input ?? m.args ?? {})}` }]
  }
  if (m.event === 'tool_result') {
    const failed = Boolean(m.is_error ?? m.isError) || m.status === 'ERROR'
    const rawOut = m.error ?? m.output ?? m.result ?? m.content
    const body = rawOut === undefined ? '' : `: ${readableResult(rawOut)}`
    return [{ kind: failed ? 'error' : 'result', text: `tool ${String(m.tool ?? m.name ?? 'call')} ${failed ? 'failed' : 'done'}${body}` }]
  }
  if (m.event === 'message') {
    const out: FormattedLine[] = []
    if (typeof m.thinking === 'string' && m.thinking.trim()) out.push({ kind: 'thinking', text: `thinking: ${m.thinking.trim()}` })
    if (typeof m.text === 'string' && m.text.trim()) out.push({ kind: 'text', text: m.text.trim() })
    return out
  }
  if (m.event === 'error') {
    return [{ kind: 'error', text: `error: ${fullJson(m.error ?? m.message ?? m)}` }]
  }
  if (m.event === 'result' && m.result && typeof m.result === 'object') {
    const r = m.result as Record<string, unknown>
    const ok = r.status === 'SUCCESS'
    const body = r.error ?? r.response ?? ''
    return [{ kind: ok ? 'result' : 'error', text: `result (${String(r.status ?? 'unknown')}): ${typeof body === 'string' ? body : fullJson(body)}` }]
  }

  // pi `-p --mode json`: session, agent_start, turn_start/turn_end, message_start/update/end,
  // tool_execution_start/update/end, agent_end, agent_settled (shapes per src/node/fixtures/fake-pi.mjs).
  if (m.type === 'session') return [{ kind: 'system', text: `session pi id=${String(m.id ?? '')}` }]
  if (m.type === 'tool_execution_start') return [{ kind: 'tool', text: `tool ${String(m.toolName ?? 'call')} ${fullJson(m.args ?? {})}`, ...(typeof m.toolCallId === 'string' ? { callId: m.toolCallId } : {}) }]
  if (m.type === 'tool_execution_end') {
    const failed = Boolean(m.isError)
    const result = m.result === undefined ? '' : `: ${readableResult(m.result)}`
    return [{ kind: failed ? 'error' : 'result', text: `tool ${String(m.toolName ?? 'call')} ${failed ? 'failed' : 'done'}${result}`, ...(typeof m.toolCallId === 'string' ? { callId: m.toolCallId } : {}) }]
  }
  if (m.type === 'message_end' && m.message && typeof m.message === 'object') {
    const msg = m.message as Record<string, unknown>
    if (msg.role === 'assistant') {
      if (typeof msg.errorMessage === 'string' && msg.errorMessage) return [{ kind: 'error', text: msg.errorMessage }]
      // pi emits tool_execution_start 1:1 after each toolCall block, so omit toolCall here to avoid duplicates.
      return assistantBlocks(msg.content, { includeToolUse: false })
    }
  }
  if (m.type === 'agent_end') return [{ kind: 'result', text: 'agent finished' }]
  // `agent_start`, `turn_start`, `turn_end`, `message_start`, `message_update` (streaming deltas),
  // `tool_execution_update` (partial output) and `agent_settled` are bookkeeping or noise: skip them.
  if (m.type === 'agent_start' || m.type === 'agent_settled' || m.type === 'turn_start' || m.type === 'turn_end') return []
  if (m.type === 'message_start' || m.type === 'message_update' || m.type === 'tool_execution_update') return []

  return []
}

/**
 * One JSONL line from an inner-harness transcript, compacted to a single terminal line (for CLI `--verbose`).
 * Shortens long payloads and collapses newlines; returns null for streaming deltas and bookkeeping.
 */
export function formatTranscriptLine(rawLine: string): FormattedLine | null {
  const entries = formatTranscriptEntries(rawLine)
  if (entries.length === 0) return null
  if (entries.length === 1 && entries[0]!.kind === 'raw') return entries[0]!
  const compact = entries.map((e) => {
    const max = e.kind === 'result' || e.kind === 'error' ? 240 : 160
    if (e.kind === 'thinking') return { kind: e.kind, text: `thinking: ${shortText(e.text.slice('thinking: '.length), 140)}` }
    if (e.kind === 'tool') {
      const firstSpace = e.text.indexOf(' ', 'tool '.length)
      if (firstSpace > 0) {
        const head = e.text.slice(0, firstSpace)
        const payload = e.text.slice(firstSpace + 1)
        return { kind: e.kind, text: `${head} ${shortText(payload, 140)}` }
      }
    }
    return { kind: e.kind, text: shortText(e.text, max) }
  })
  if (compact.length === 1) return compact[0]!
  const kind: FormattedLine['kind'] = compact.some((p) => p.kind === 'error') ? 'error'
    : compact.some((p) => p.kind === 'tool') ? 'tool'
    : compact.some((p) => p.kind === 'text') ? 'text'
    : compact[0]!.kind
  return { kind, text: compact.map((p) => p.text).join(' | ') }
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
    case 'start':
      return { level: 'info', text: `${t} run started${e.dry ? ' (dry run)' : ''}` }
    case 'step':
      return { level: e.state === 'failed' ? 'error' : 'info', text: `${t} step ${e.id}${tag} → ${e.state}` }
    case 'attempt-start':
      return { level: 'info', text: `${t} start ${e.step} #${e.n}${tag}${e.harness ? ` [${e.harness}${e.model ? `/${e.model}` : ''}]` : ''}${e.host === 'herdr' ? ' in Herdr' : ''}` }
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
