// The routine model: what a routine file holds. Plain, serialisable data, so the
// canvas, the CLI and agents all read and write the same thing.
//
// A routine is a structured program, not a free graph: four block types nest,
// and order inside a block is the edge.

export type Routine = {
  name: string
  trigger: Trigger
  blocks: Block[]
}

export type Trigger =
  | { kind: 'manual' }
  | { kind: 'cron'; schedule: string }
  | { kind: 'event'; source: string; filter?: string } // tracker issue, PR comment, webhook, incident

export type Block = Step | Loop | Gate | Parallel

/** Does one thing: an agent works, a command runs, or a person acts. */
export type Step = {
  kind: 'step'
  id: string
  title?: string
  run: AgentRun | CommandRun | HumanRun
  /** Outputs of earlier steps this step reads, as "stepId" or "stepId.field". */
  in?: string[]
  /** Named outputs other steps and conditions can refer to. */
  out?: string[]
}

export type AgentRun = {
  kind: 'agent'
  runner: string // claude-code, codex, pi, opencode
  skill?: string
  prompt?: string
  model?: string
  /** Fresh context per iteration, or carry the previous one. */
  context?: 'fresh' | 'carry'
  readonly?: boolean
  budget?: { usd?: number; turns?: number }
}
export type CommandRun = { kind: 'command'; command: string }
export type HumanRun = { kind: 'human'; who: string; ask: string }

/** Repeats its body until a condition holds, within hard limits. */
export type Loop = {
  kind: 'loop'
  id: string
  title?: string
  body: Block[]
  /** The exit: an entity the loop is judged against, never the agent's own say-so. */
  until: Condition
  /** Check the exit right after this step instead of at the end of the body. */
  checkAfter?: string
  limits: Limits
  /** What hitting a limit means. Default: stop and flag it, never a silent finish. */
  onLimit?: 'flag' | 'fail'
  /** Flow control: stop starting iterations while this many outputs await review. */
  backpressure?: { maxOpen: number }
}

export type Limits = {
  iterations: number
  minutes?: number
  usd?: number
}

/** Checks a condition mid-flow. Failing ends the current iteration (the return edge) or fails the run. */
export type Gate = {
  kind: 'gate'
  id: string
  title?: string
  pass: Condition
  onFail?: 'retry' | 'fail'
}

export type Parallel = {
  kind: 'parallel'
  id: string
  title?: string
  branches: Block[][]
  join?: 'all' | 'any'
}

// Conditions are entities a loop or gate is judged against. Each one points at
// other parts of the routine (a step's output, a command, a reviewer), which is
// what lets the canvas draw a loop's exit as links to the things it depends on.
export type Condition =
  | { kind: 'tests'; command: string; label?: string }
  | { kind: 'check'; ref: string; op: Op; value: number | string | boolean; label?: string }
  | { kind: 'judge'; criteria: string[]; sees: string[]; threshold?: number; model?: string; label?: string }
  | { kind: 'turns'; n: number; label?: string }
  | { kind: 'approval'; who: string; label?: string }
  | { kind: 'all'; of: Condition[]; label?: string }
  | { kind: 'any'; of: Condition[]; label?: string }

export type Op = '==' | '!=' | '<' | '<=' | '>' | '>='

/** Who decided a verdict. Deterministic beats LLM beats nothing; human approval is its own kind. */
export type Authority = 'deterministic' | 'llm' | 'human' | 'count'

export type Verdict = {
  /** The condition this verdict is for, as `describe` words it. */
  label?: string
  pass: boolean
  authority: Authority
  detail: string
  children?: Verdict[]
}

/** Every state a step, loop or run can be in, shared by the canvas, CLI output and the inbox. */
export type RunState = 'idle' | 'running' | 'waiting' | 'claimed' | 'verified' | 'done' | 'limit' | 'failed'
