import { useEffect, useState } from 'react'
import { formatFailureForCopy, type FailureInfo } from '../core/failures.ts'
import { copyText } from './logs-view.ts'

const SOURCE_LABELS: Record<FailureInfo['source'], string> = {
  'outer-harness': 'Outer harness',
  'inner-harness': 'Inner harness',
  'agent-contract': 'Agent',
  command: 'Command',
  guardrail: 'Guardrail',
}

/** The code in words, so the surface reads plain English; the code itself stays in the copied text and the details. */
const CODE_LABELS: Record<FailureInfo['code'], string> = {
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

/**
 * A run's latest failure, in plain English: what broke, what to do, one click to copy it for a bug report, one click
 * to open the exact log stream it came from. The verbatim error and stderr tail stay behind the disclosure.
 */
export function ErrorBanner({ failure, runId, onOpenLog }: {
  failure: FailureInfo; runId?: string; onOpenLog?: (streamId: string) => void
}) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [copied])
  const copy = async () => { if (await copyText(formatFailureForCopy(failure, { runId }))) setCopied(true) }
  const tail = failure.stderrTail && failure.stderrTail !== failure.rawError ? failure.stderrTail : undefined

  return (
    <section className="err-banner" role="alert" aria-label="Run failure">
      <div className="err-top">
        <span className="err-pill">{SOURCE_LABELS[failure.source]} · {CODE_LABELS[failure.code]}</span>
        <p className="err-summary">{failure.summary}</p>
        <span className="grow" />
        {failure.logStream && onOpenLog && (
          <button className="btn err-act" onClick={() => onOpenLog(failure.logStream!)}>Open log</button>
        )}
        <button className="btn err-act" onClick={() => void copy()}>{copied ? 'Copied' : 'Copy error'}</button>
      </div>
      {failure.hint && <p className="err-hint">{failure.hint}</p>}
      <details className="err-detail">
        <summary>Raw error</summary>
        <p className="err-code">Error code: <code>{failure.code}</code></p>
        <pre>{failure.rawError}</pre>
        {tail && <><h3>Stderr tail</h3><pre>{tail}</pre></>}
      </details>
    </section>
  )
}
