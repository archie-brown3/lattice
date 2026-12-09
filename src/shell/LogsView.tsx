import { useEffect, useMemo, useRef, useState } from 'react'
import type { LogStream } from '../api-types.ts'
import { endedOf, type Live } from '../demo.ts'
import { forEnv } from './client.ts'
import { buildTree, checkText, copyText, timingText, mergeChunk, renderLogLines, TAB_LABEL, type LogBuffer, type LogUnit } from './logs-view.ts'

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
export function LogsView({ env, project, run, live, selectedStream, onSelectStream, system, commandLogs, rounds, attempts, timing }: {
  env?: string; project: string; run: string; live: boolean
  selectedStream?: string; onSelectStream: (id: string) => void
  system: Live['system']; commandLogs?: Live['commandLogs']; rounds?: Live['rounds']; attempts?: Live['attempts']; timing?: Live['timing']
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
  // Iterations the reader opened or closed by hand; the rest follow the default (the live and latest ones are open).
  const [folded, setFolded] = useState<Record<string, boolean>>({})
  const term = useRef<HTMLDivElement>(null)
  // The byte offset to resume from, kept per stream: ending a run must not reread the whole tail and double the text.
  const read = useRef<{ id?: string; offset?: number }>({})

  const tree = useMemo(
    () => buildTree(streams ?? [], rounds ?? [], (step, n) => endedIn(rounds, step, n) ?? (attempts?.[step]?.n === n ? endedOf(attempts[step]!) : undefined)),
    [streams, rounds, attempts],
  )
  // With no stream chosen, follow the attempt that is running now; a finished run opens on its run log.
  const running = [...tree.steps, ...tree.rounds.flatMap((r) => r.units)].filter((u) => u.state === 'running').at(-1)
  // Elapsed time on a running attempt ticks once a second, and only while one runs.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [running])
  const timeOf = (u: LogUnit) => (u.judge ? '' : timingText(timing?.[`${u.step}#${u.n}`], u.state === 'running', now))
  const wanted = selectedStream || running?.files[0]?.id || 'harness'
  const active = streams && !streams.some((s) => s.id === wanted) ? 'harness' : wanted
  const activeStream = streams?.find((s) => s.id === active)
  const activeKind = activeStream?.kind ?? 'harness'
  const text = buf.id === active ? buf.text : ''
  const chunkError = chunk?.id === active ? chunk.error : undefined
  const pinned = pin.id === active ? pin.pinned : true
  // A command's stream is named after its slug; the command-log event carries the label the person knows it by.
  const commandLabels = useMemo(() => new Map((commandLogs ?? []).map((c) => [c.stream, c.label])), [commandLogs])
  const activeUnit = [...tree.steps, ...tree.judges, ...tree.rounds.flatMap((r) => r.units)].find((u) => u.files.some((f) => f.id === active))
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
  // A session that ended without a usable result: mark the end of its transcript, which is where to look.
  const stopped = activeKind === 'agent' && activeUnit ? timing?.[`${activeUnit.step}#${activeUnit.n}`]?.failure?.code : undefined
  const endMark = stopped === 'result-missing' ? 'The session stopped here, without writing result.json.'
    : stopped === 'result-invalid' ? 'The session stopped here; its result.json could not be read.' : undefined
  const loops = new Set((rounds ?? []).map((r) => r.loop))
  const wrongStream = streams !== undefined && wanted !== active
  const transcript = activeKind === 'agent' || activeKind === 'judge'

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
        {tree.harness && <StreamRow id="harness" name="Run log" size={tree.harness.size} live={tree.harness.live} active={active === 'harness'} onSelect={onSelectStream} />}
        {tree.commands.length > 0 && (
          <div className="logs-group">
            <h2>Commands</h2>
            {tree.commands.map((c) => <StreamRow key={c.id} id={c.id} name={labelOf(c)} size={c.size} active={active === c.id} onSelect={onSelectStream} />)}
          </div>
        )}
        {tree.steps.length > 0 && (
          <div className="logs-group">
            <h2>Steps</h2>
            {tree.steps.map((u) => <UnitRow key={u.key} unit={u} time={timeOf(u)} active={u === activeUnit} onSelect={onSelectStream} />)}
          </div>
        )}
        {tree.rounds.length > 0 && (
          <div className="logs-group">
            <h2>{loops.size === 1 ? `Loop · ${[...loops][0]}` : 'Loops'}</h2>
            {tree.rounds.map(({ round, units }, i) => {
              const key = `${round.loop}/${round.n}`
              const live = units.some((u) => u.state === 'running')
              const open = folded[key] ?? (live || units.includes(activeUnit as LogUnit) || i >= tree.rounds.length - 2)
              const text = live ? 'running' : round.check ? checkText(round.check) : units.some((u) => u.state === 'failed') ? 'failed' : ''
              const label = `${loops.size > 1 ? `${round.loop} ` : 'Iteration '}${round.n}: ${text || 'no result'}. ${units.map((u) => `${u.label} ${WORD[u.state]}`).join(', ')}`
              return (
                <div key={key}>
                  <button className="logs-round" aria-expanded={open} aria-label={label} title={round.check?.detail} onClick={() => setFolded({ ...folded, [key]: !open })}>
                    <span className="chev" aria-hidden="true" />
                    <span className="logs-rn">{loops.size > 1 ? `${round.loop} ${round.n}` : round.n}</span>
                    <span className="logs-sqs" aria-hidden="true">{units.map((u) => <span key={u.key} className="logs-sq" data-s={u.state} />)}</span>
                    <span className="logs-check" data-s={live ? 'running' : text === 'failed' || (round.check && !round.check.pass && /not verified|fail/i.test(round.check.detail)) ? 'failed' : undefined}>{text}</span>
                  </button>
                  {open && units.map((u) => <UnitRow key={u.key} unit={u} time={timeOf(u)} nested active={u === activeUnit} onSelect={onSelectStream} />)}
                </div>
              )
            })}
          </div>
        )}
        {tree.judges.length > 0 && (
          <div className="logs-group">
            <h2>Judges</h2>
            {tree.judges.map((u) => <UnitRow key={u.key} unit={u} time={timeOf(u)} active={u === activeUnit} onSelect={onSelectStream} />)}
          </div>
        )}
        {!streams && <p className="empty">{streamError ?? 'Loading streams…'}</p>}
        {streams?.length === 0 && <p className="empty">No logs yet.</p>}
      </aside>
      <section className="logs-main" aria-label="Log viewer">
        <div className="logs-bar">
          <span className="logs-title">{activeUnit ? <>{activeUnit.label}{activeUnit.state !== 'idle' && <span className="logs-state" data-s={activeUnit.state}>{WORD[activeUnit.state]}</span>}</> : activeStream && active !== 'harness' ? labelOf(activeStream) : 'Run log'}</span>
          {activeUnit && <span className="logs-meta">{activeUnit.judge ? '' : `attempt ${activeUnit.n}`}</span>}
          {wrongStream && <span className="logs-wrong" title={wanted}>Stream not found, showing the outer harness</span>}
          {transcript && (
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
        {activeUnit && (
          <div className="logs-tabs" role="tablist" aria-label="Files of this attempt">
            {activeUnit.files.map((f) => (
              <button key={f.id} role="tab" aria-selected={f.id === active} onClick={() => onSelectStream(f.id)}>{TAB_LABEL[f.tab]} <small>{sizeLabel(f.size)}</small></button>
            ))}
          </div>
        )}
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
            : lines.map((line, i) => <div className="logs-line" data-kind={line.kind} key={i}>{line.text}</div>)}
          {endMark && lines.length > 0 && <p className="logs-end">{endMark}</p>}
        </div>
        {!pinned && <button className="btn accent logs-jump" onClick={jump}>Jump to live</button>}
      </section>
    </div>
  )
}

const WORD = { running: 'running', failed: 'failed', done: 'done', idle: '' } as const

/** How an attempt ended, from the iterations the run log recorded (the latest attempt per step is in `attempts`). */
function endedIn(rounds: Live['rounds'] | undefined, step: string, n: number): string | undefined {
  for (const r of rounds ?? []) for (const a of r.attempts) if (a.step === step && a.n === n) return a.ended
  return undefined
}

function StreamRow({ id, name, size, live, active, onSelect }: { id: string; name: string; size: number; live?: boolean; active: boolean; onSelect: (id: string) => void }) {
  return (
    <button className="logs-item" aria-current={active ? 'true' : undefined} onClick={() => onSelect(id)} title={id}>
      {live && <span className="dot" data-state="running" aria-hidden="true" />}
      <span className="logs-name">{name}</span>
      <span className="logs-size">{sizeLabel(size)}</span>
    </button>
  )
}

/** One attempt or judge: a row that opens its transcript, with the other files as tabs once it is open. */
function UnitRow({ unit, time, nested, active, onSelect }: { unit: LogUnit; time: string; nested?: boolean; active: boolean; onSelect: (id: string) => void }) {
  return (
    <button className="logs-item" data-nested={nested ? '' : undefined} aria-current={active ? 'true' : undefined} onClick={() => onSelect(unit.files[0]!.id)} title={unit.key}>
      <span className="logs-sq" data-s={unit.state} aria-hidden="true" />
      <span className="logs-name">{unit.label}</span>
      {unit.state === 'failed' && <span className="logs-fail">failed</span>}
      <span className="logs-size">{unit.judge ? '' : time || `#${unit.n}`}</span>
    </button>
  )
}
