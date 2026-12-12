// The HTTP JSON contract between the app and whatever serves it (ADR 0002). Types, plus the harness list re-exported from the model, so both sides import it
// and a future daemon implements exactly this. No UI module imports `src/node/*`.
import { HARNESSES, type Effort, type SessionHost, type Escalation, type Harness, type Routine, type RunState } from './core/model.ts'
import type { FailureInfo } from './core/failures.ts'
import type { Issue } from './core/validate.ts'

export type GitInfo = {
  remote?: string // normalized e.g. 'github.com/owner/repo'
  head?: string   // short commit hash
  branch?: string // current branch name (omitted when detached)
  dirty?: boolean // true when working tree has uncommitted/untracked changes
}
export type ProjectSummary = { id: string; name: string; path: string; missing: boolean; git: boolean; gitInfo?: GitInfo }
export type ServerInfo = { hostname: string; platform: string; canPickFolder: boolean }
export type AuthStatus = { authRequired: boolean; authenticated: boolean }
export type EnvironmentSummary = { id: string; name: string; local: boolean; url?: string; ssh?: string; hasToken?: boolean }
export type EnvironmentStatus = EnvironmentSummary & {
  online: boolean
  hostname?: string
  platform?: string
  canPickFolder?: boolean
  error?: string
}
export type RoutineSummary = { file: string; name: string; editable: boolean; errors: number; warnings: number; loadError?: string }
export type RoutineDetail = RoutineSummary & {
  routine?: Routine
  issues: Issue[]
  ceiling?: { usd: number | null; unbounded: string[] }
  version?: string
  roles?: string[]
}
export type RunStatus = 'running' | 'waiting-on-you' | 'done' | 'limit' | 'failed' | 'waiting' | 'paused' | 'stopped'
export type RunSummary = { id: string; routine: string; status: RunStatus; started: string; ended?: string; usd: number; partialSpend?: boolean; questions: number; failure?: FailureInfo }
/** One block in one run, for its history. `dry` is absent on runs from before they were marked: neither dry nor real. */
export type BlockRun = { run: string; started: string; state: RunState; attempts: number; failed: number; dry?: boolean; failure?: FailureInfo }
/** One readable stream inside a run folder: the outer harness, an agent transcript or its stderr, a command's output, a judge. */
export type LogStreamKind = 'harness' | 'agent' | 'stderr' | 'command' | 'judge' | 'document'
export type LogStream = { id: string; label: string; kind: LogStreamKind; step?: string; attempt?: number; size: number; live: boolean; error?: boolean }
/** A byte range of one stream, decoded as text. `nextOffset` is where the next poll starts. */
export type LogChunk = { id: string; offset: number; nextOffset: number; size: number; text: string; truncated: boolean }
export type QuestionItem =
  | { id: string; kind: 'approve'; at: string; text: string }
  | { id: string; kind: 'escalation'; at: string; reason: string; to: Escalation['to'] }
export type Reply =
  | { id: string; kind: 'approve'; approved: boolean }
  | { id: string; kind: 'escalation'; decision: 'continue' | 'stop' | 'later'; note?: string; by: string } // 'later': no answer, so the run pauses
export type AttemptDetail = { step: string; n: number; manifest?: unknown; result?: unknown; transcriptPath: string }
export type ApiError = { error: string }

export { HARNESSES, type Harness }
export type ModelOption = { id: string; label: string; provider?: string; thinking?: boolean }
export type HarnessInfo = { id: Harness; label: string; efforts: Effort[]; models: ModelOption[] }
export type StartOptions = { harness: Harness; host?: SessionHost; model?: string; effort?: Effort }

/** What the server needs to start, stop and prompt. Server-side only; here so the handler and the launcher share it without importing each other. */
export type Launcher = {
  start(project: string, file: string, o: StartOptions): Promise<{ run: string }>
  stop(project: string, run: string): { stopped: boolean; reason?: string }
  prompt(project: string, text: string, file?: string): Promise<{ ok: boolean; summary: string; file?: string; usd: number }>
}
