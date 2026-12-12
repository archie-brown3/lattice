// src/core/model.ts for v3: the whole vocabulary, typed up front.
// Phase 1 runs step, loop, gate and parallel (join 'all'); the validator
// rejects the rest with "arrives in phase N" until the runner supports them.

export type Routine = {
  name: string
  /** Names a called routine expects in a call's `with`. */
  inputs?: string[]
  trigger: Trigger
  /** The global layer: added to every agent step after its role. */
  global?: { instructions?: string; context?: Context }
  /** Who may message whom. Belongs to the routine, not the role. Default 'hub'. */
  channels?: 'hub' | 'mesh' | [from: string, to: string][]
  /** Where an escalation goes when its block names no target. */
  escalation?: Escalation
  blocks: Block[]
}

export type Trigger =
  | { kind: 'manual' }
  | { kind: 'cron'; schedule: string }
  | { kind: 'event'; source: string; filter?: string }

export type Block = Step | Loop | Gate | Branch | Parallel | MapBlock | Call
type Base = { id: string; title?: string }

// ── step ──────────────────────────────────────────────────────────
export type Step = Base & {
  kind: 'step'
  run: AgentRun | CommandRun | HumanRun
  /** Outputs of earlier steps this step reads, as "stepId" or "stepId.field". */
  in?: string[]
  /** Named fields of its result that other blocks may read. */
  out?: string[]
}

export const HARNESSES = ['claude', 'agy', 'pi', 'codex'] as const
export type SessionHost = 'headless' | 'herdr'
export type Harness = (typeof HARNESSES)[number]

export const EFFORTS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type Effort = (typeof EFFORTS)[number]

export type AgentRun = {
  kind: 'agent'
  /** A role file in .lattice/roles/: operating rules, skills, hooks. */
  role: string
  prompt?: string
  /** Optional inner harness for this step; omits to use the run's default harness. */
  harness?: Harness
  host?: SessionHost
  model?: string
  effort?: Effort
  /** Sources beyond the role, within a token budget. */
  context?: Context
  /** Next attempt: fresh with a handoff (default) or resume the session. */
  session?: 'fresh' | 'resume'
  budget?: Budget
  /** 'isolated' (default): the user's plugins, hooks and MCP plus the role's skills and hooks, without the personal ~/.claude/CLAUDE.md. 'inherit': the user's setup as is. Real isolation is on the guardrails backlog. */
  settings?: 'isolated' | 'inherit'
  /** Read-only agents report; their work is never "claimed". */
  readonly?: boolean
  /** Makes this step an orchestrator over these declared steps (ADR 0001). */
  workers?: string[]
}
export type CommandRun = { kind: 'command'; command: string }
export type HumanRun = { kind: 'human'; who: string; ask: string }

export type Context = { sources: Source[]; maxTokens?: number }
export type Source =
  | { kind: 'file'; path: string }
  | { kind: 'output'; ref: string }
  | { kind: 'command'; command: string }

/** Caps on one step's session. */
export type Budget = { turns?: number; usd?: number; minutes?: number }

// ── loop ──────────────────────────────────────────────────────────
export type Loop = Base & {
  kind: 'loop'
  body: Block[]
  until: Condition
  /** Check the exit right after this step instead of at the end of the body. */
  checkAfter?: string
  limits: Limits
  onLimit?: 'flag' | 'fail'
  /** Extra paths to pin. The routine, `until`, `limits` and every file they read are always pinned. */
  pin?: string[]
  backpressure?: { maxOpen: number }
}
/** Caps on a loop. Hitting one is flagged, never reported as done. */
export type Limits = { iterations: number; minutes?: number; usd?: number }

// ── gate ──────────────────────────────────────────────────────────
export type Gate = Base & {
  kind: 'gate'
  pass: Condition
  onFail?: 'retry' | 'stop' | Escalation
}

// ── branch ────────────────────────────────────────────────────────
export type Branch = Base & {
  kind: 'branch'
  /** A condition (cases 'pass' | 'fail') or a ref to a value (cases are its values). */
  on: Condition | string
  cases: Record<string, Block[]>
  else?: Block[]
}

// ── parallel and map ──────────────────────────────────────────────
export type Parallel = Base & { kind: 'parallel'; branches: Block[][]; join?: Join }

export type MapBlock = Base & {
  kind: 'map'
  /** Ref to a list produced at run time. */
  over: string
  /** Name each item is bound to inside the body. */
  as: string
  body: Block[]
  /** Hard cap on items, so the cost ceiling is computable before the run. */
  max: number
  concurrency?: number
  join?: Join
}

export type Join = 'all' | 'any' | 'first' | { best: Condition }

// ── call ──────────────────────────────────────────────────────────
export type Call = Base & {
  kind: 'call'
  /** Another routine file; its cost ceiling is added to this one's. */
  routine: string
  with?: Record<string, string>
}

// ── conditions and verdicts ───────────────────────────────────────
export type Condition =
  | { kind: 'tests'; command: string; label?: string }
  | { kind: 'check'; ref: string; op: Op; value: number | string | boolean; label?: string }
  | { kind: 'judge'; criteria: string[]; inspects: Evidence[]; sees?: string[]; threshold?: number; role?: string; model?: string; label?: string }
  | { kind: 'iterations'; n: number; label?: string }
  | { kind: 'approval'; who: string; label?: string }
  | { kind: 'all'; of: Condition[]; label?: string }
  | { kind: 'any'; of: Condition[]; label?: string }

export type Evidence = 'transcript' | 'files' | 'app'
export type Op = '==' | '!=' | '<' | '<=' | '>' | '>='
export type Authority = 'deterministic' | 'llm' | 'human' | 'count'
/** A judge's verdict also says what it was allowed to inspect and what it cited. */
export type Verdict = { label?: string; pass: boolean; authority: Authority; detail: string; inspects?: Evidence[]; citations?: Citation[]; /** What a `best` join ranks passing candidates by: a judge's score, or a check's numeric value. */ score?: number; children?: Verdict[]; /** The judge session behind an llm verdict: its files are in judges/<n>/. */ judge?: { n: number; usd: number; session?: string; ended?: string } }
/** A quote a judge gives for its verdict. The runner checks the quote is there before the verdict counts. */
export type Citation = { source: 'file' | 'transcript'; path: string; line?: number; quote: string }
/** What a person (or later an agent) answered to an escalation. */
export type Answer = { decision: 'continue' | 'stop'; note?: string; by: string }

// ── escalation ────────────────────────────────────────────────────
export type Escalation = {
  to: { person: string } | { step: string } | { routine: string }
  /** If no one answers. Default 'pause'. */
  fallback?: 'pause' | 'stop'
}

// ── what a step writes back (result.json) ─────────────────────────
export type Result = {
  status: 'done' | 'blocked' | 'escalate'
  summary: string
  /** The fields named in the step's `out`. */
  outputs?: Record<string, unknown>
  escalate?: { reason: string; to?: Escalation['to'] }
}

// ── roles (a markdown file with frontmatter, parsed to this) ──────
export type Role = { name: string; rules: string; skills?: string[]; hooks?: string[] }

export type RunState = 'idle' | 'running' | 'waiting' | 'claimed' | 'verified' | 'done' | 'limit' | 'failed' | 'paused' | 'cancelled'
