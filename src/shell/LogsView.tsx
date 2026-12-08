import { useEffect, useMemo, useRef, useState } from 'react'
import type { LogStream } from '../api-types.ts'
import type { Live } from '../demo.ts'
import { forEnv } from './client.ts'
import { copyText, groupStreams, isLongLine, mergeChunk, renderLogLines, toggleExpanded, type LogBuffer } from './logs-view.ts'

const STREAM_MS = 1_000
const STREAM_SLOW_MS = 10_000
const CHUNK_MS = 500
/** Distance from the bottom, in pixels, that still counts as "following the tail". */
const PIN_SLACK = 24

const sizeLabel = (bytes: number) =>
  bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`

/**
 * A run's logs, in a terminal beside its stream list. The tail of the selected stream follows the run while it is live;
 * scrolling up holds the place you are reading and offers a jump back to the tail. Agent and judge transcripts are
 * formatted by default, with Raw behind a toggle; commands and stderr are always verbatim.
 */
export function LogsView({ env, project, run, live, selectedStream, onSelectStream, system, commandLogs }: {
  env?: string; project: string; run: string; live: boolean
  selectedStream?: string; onSelectStream: (id: string) => void
  system: Live['system']; commandLogs?: Live['commandLogs']
}) {
  const [streams, setStreams] = useState<LogStream[]>()
  const [streamError, setStreamError] = useState<string>()
  // The buffer, any chunk error and the scroll pin all belong to one stream: keyed by id, so switching stream shows
  // the other one's state instead of needing a reset (which would be a render inside an effect).
  const [buf, setBuf] = useState<LogBuffer>({ text: '' })
  const [chunk, setChunk] = useState<{ id: string; error?: string }>()
  const [pin, setPin] = useState<{ id?: string; pinned: boolean }>({ pinned: true })
  const [formatted, setFormatted] = useState(true)
  const [errorsOnly, setErrorsOnly] = useState(false)
  const [copied, setCopied] = useState(false)
  const [expanded, setExpanded] = useState<{ key?: string; indices: Set<number> }>({ indices: new Set() })
  const term = useRef<HTMLDivElement>(null)
  // The byte offset to resume from, kept per stream: ending a run must not reread the whole tail and double the text.
  const read = useRef<{ id?: string; offset?: number }>({})

  const wanted = selectedStream || 'harness'
  const active = streams && !streams.some((s) => s.id === wanted) ? 'harness' : wanted
  const activeStream = streams?.find((s) => s.id === active)
  const activeKind = activeStream?.kind ?? 'harness'
  const text = buf.id === active ? buf.text : ''
  const chunkError = chunk?.id === active ? chunk.error : undefined
  const pinned = pin.id === active ? pin.pinned : true
  // A command's stream is named after its slug; the command-log event carries the label the person knows it by.
  const commandLabels = useMemo(() => new Map((commandLogs ?? []).map((c) => [c.stream, c.label])), [commandLogs])
  const labelOf = (s: LogStream) => (s.kind === 'command' ? commandLabels.get(s.id) ?? s.label : s.label)

  // The stream list: what the run folder holds right now. A run that has ended only needs an occasional check.
  useEffect(() => {
    let alive = true
    let busy = false
    const load = async () => {
      if (busy) return
      busy = true
      try {
        const list = await forEnv(env).logs(project, run)
        if (alive) { setStreams(list); setStreamError(undefined) }
      } catch (e) {
        if (alive) setStreamError((e as Error).message)
      } finally {
        busy = false
      }
    }
    void load()
    const timer = setInterval(load, live ? STREAM_MS : STREAM_SLOW_MS)
    return () => { alive = false; clearInterval(timer) }
  }, [env, project, run, live])

  // The selected stream's text, from a byte offset so each poll only carries what is new. The offset survives a live
  // flip for the same stream; a read from the top replaces the buffer, a resumed read appends, so nothing is shown twice.
  useEffect(() => {
    let alive = true
    let busy = false
    let from = read.current.id === active ? read.current.offset : undefined
    const load = async () => {
      if (busy) return
      busy = true
      const asked = from
      try {
        const got = await forEnv(env).logChunk(project, run, active, asked)
        if (!alive) return
        from = got.nextOffset
        read.current = { id: active, offset: got.nextOffset }
        if (got.text) setBuf((prev) => mergeChunk(prev, active, { ...(asked === undefined ? {} : { from: asked }), text: got.text }))
        setChunk((prev) => (prev?.id === active && prev.error === undefined ? prev : { id: active }))
      } catch (e) {
        if (alive) setChunk({ id: active, error: (e as Error).message })
      } finally {
        busy = false
      }
    }
    void load()
    if (!live) return () => { alive = false }
    const timer = setInterval(load, CHUNK_MS)
    return () => { alive = false; clearInterval(timer) }
  }, [env, project, run, active, live])

  // Follow the tail while the reader has not scrolled away from it.
  useEffect(() => {
    const el = term.current
    if (el && pinned) el.scrollTop = el.scrollHeight
  }, [text, pinned, active])

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [copied])

  // The compiler cannot prove renderLogLines leaves its inputs alone and warns that the memo cannot be preserved; the
  // memo is sound (every input is a primitive), so keep it and silence that one diagnostic.
  // eslint-disable-next-line react/preserve-manual-memoization
  const lines = useMemo(() => renderLogLines(text, { kind: activeKind, formatted, errorsOnly }), [text, activeKind, formatted, errorsOnly])
  const wrongStream = streams !== undefined && wanted !== active
  const expandable = activeKind === 'agent' || activeKind === 'judge'
  const expandKey = `${active}:${formatted}:${errorsOnly}`
  const expandedSet = expanded.key === expandKey ? expanded.indices : new Set<number>()
  const toggleLine = (i: number) => setExpanded((prev) => ({
    key: expandKey,
    indices: toggleExpanded(prev.key === expandKey ? prev.indices : new Set(), i),
  }))

  const onScroll = () => {
    const el = term.current
    if (!el) return
    const next = el.scrollHeight - el.scrollTop - el.clientHeight < PIN_SLACK
    if (next !== pinned) setPin({ id: active, pinned: next })
  }
  const jump = () => {
    const el = term.current
    setPin({ id: active, pinned: true })
    if (el) el.scrollTop = el.scrollHeight
  }
  const copyLog = async () => {
    if (await copyText(lines.map((l) => l.text).join('\n'))) setCopied(true)
  }

  return (
    <div className="logs-layout">
      <aside className="logs-streams" aria-label="Log streams">
        {groupStreams(streams ?? []).map((group) => (
          <div className="logs-group" key={group.title}>
            <h2>{group.title}</h2>
            {group.items.map((s) => (
              <button
                key={s.id}
                className="logs-item"
                aria-current={s.id === active ? 'true' : undefined}
                onClick={() => onSelectStream(s.id)}
                title={s.id}
              >
                {(s.error || s.live) && <span className="dot" data-state={s.error ? 'failed' : 'running'} aria-hidden="true" />}
                <span className="logs-name">{labelOf(s)}</span>
                <span className="logs-size">{sizeLabel(s.size)}</span>
              </button>
            ))}
          </div>
        ))}
        {!streams && <p className="empty">{streamError ?? 'Loading streams…'}</p>}
        {streams?.length === 0 && <p className="empty">No logs yet.</p>}
      </aside>
      <section className="logs-main" aria-label="Log viewer">
        <div className="logs-bar">
          <span className="logs-title">{activeStream ? labelOf(activeStream) : 'Outer harness'}</span>
          {wrongStream && <span className="logs-wrong" title={wanted}>Stream not found, showing the outer harness</span>}
          {expandable && (
            <div className="logs-seg" role="group" aria-label="Transcript format">
              <button aria-pressed={formatted ? 'true' : 'false'} onClick={() => setFormatted(true)}>Formatted</button>
              <button aria-pressed={formatted ? 'false' : 'true'} onClick={() => setFormatted(false)}>Raw</button>
            </div>
          )}
          <div className="logs-seg" role="group" aria-label="Which lines">
            <button aria-pressed={errorsOnly ? 'false' : 'true'} onClick={() => setErrorsOnly(false)}>All</button>
            <button aria-pressed={errorsOnly ? 'true' : 'false'} onClick={() => setErrorsOnly(true)}>Errors</button>
          </div>
          <span className="grow" />
          {chunkError && <span className="note" data-bad role="alert">{chunkError}</span>}
          <button className="btn err-act" disabled={lines.length === 0} onClick={() => void copyLog()}>{copied ? 'Copied' : 'Copy log'}</button>
        </div>
        {active === 'harness' && system.length > 0 && (
          <ul className="logs-system" aria-label="Run messages">
            {system.slice(-6).map((m, i) => (
              <li key={`${m.at ?? ''}-${i}`} data-level={m.level}>
                {m.code && <code>{m.code}</code>} {m.message}
              </li>
            ))}
          </ul>
        )}
        <div className="logs-term" ref={term} onScroll={onScroll} tabIndex={0}>
          {lines.length === 0
            ? <p className="logs-empty">{chunkError ?? (live ? 'Waiting for output…' : errorsOnly ? 'Nothing that looks like an error.' : 'This stream is empty.')}</p>
            : lines.map((line, i) => {
              if (!isLongLine(line.text)) return <div className="logs-line" data-kind={line.kind} key={i}>{line.text}</div>
              const open = expandedSet.has(i)
              return (
                <div className="logs-line logs-long" data-kind={line.kind} data-expanded={open || undefined} key={i}>
                  <div
                    className="logs-line-text"
                    onClick={!open ? () => { if (!getSelection()?.toString()) toggleLine(i) } : undefined}
                  >
                    {line.text}
                  </div>
                  <button
                    type="button"
                    className="logs-toggle"
                    aria-expanded={open}
                    onClick={() => toggleLine(i)}
                  >
                    {open ? 'Show less' : 'Show more'}
                  </button>
                </div>
              )
            })}
        </div>
        {!pinned && <button className="btn accent logs-jump" onClick={jump}>Jump to live</button>}
      </section>
    </div>
  )
}
