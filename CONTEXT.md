# Lattice

An outer harness: users compose loops of agent sessions from a small set of blocks, and Lattice steers those sessions within guardrails while inner harnesses (Claude Code, Codex) do the work.

## Routines

**Project**:
Any local folder (git optional) registered with Lattice, holding its own `.lattice/` directory (`routines/`, `roles/`, `runs/`). Listed in `~/.config/lattice/projects.json`; starter templates and shared roles copy in from `~/.config/lattice/`.
_Avoid_: repo (when a non-technical folder works too), workspace (reserve for Herdr)

**Routine**:
A loop design: a nested tree of blocks, stored as a file (`.json` for CLI- and UI-editable routines; `.ts` also runnable), that Lattice runs.
_Avoid_: workflow, pipeline, graph (for the stored design)

**Edit**:
One validated change to a routine file, made through the CLI, the in-app NL prompt bar or the canvas: add, wrap, set or remove. Refuses new validator errors unless forced, and applies from the next run.
_Avoid_: patch, mutation, change (too general)

**Block**:
One unit of a routine: a step, loop, gate, branch, parallel, map or call. Order inside a block is the edge between its children.
_Avoid_: node (reserve for the canvas), stage

**Insert point**:
The `+` the canvas shows where a block can go: before or after a block, at the end of a loop or map body, or in an empty branch case. Opens the insert menu (or `/` from the selected block).
_Avoid_: drop zone, slot

**Condition**:
An entity a loop or gate is judged against: tests, a check on an output, a judge, a turn count or an approval.
_Avoid_: criterion, stop rule

**Machinery**:
The parts of Lattice itself: blocks, conditions, limits, pinning, sessions, the runner, the run log, proposals, the CLI and the canvas.
_Avoid_: engine, platform

**Content**:
The user's versioned material that drives the work: roles, rubrics, templates, the wiki and skills.
_Avoid_: config, assets

## Runs

**Run**:
One execution of a routine, from start to finish or pause, with its own id and folder.
_Avoid_: job, execution, instance

**Preflight**:
The review sheet shown before a run starts: where the run goes (the environment and its copy of the routine), which harness and model each step will use, and the cost ceiling with its rounds. Starting from it is the confirmation; it also reopens from **Run again**, where the steps are read-only.
_Avoid_: confirm dialog, start prompt

**Runner**:
The part of Lattice that walks a routine during a run, starts sessions, evaluates conditions and writes the run log.
_Avoid_: engine, executor; never the inner harness

**Dry run**:
A run with an agent binary swapped for a stand-in (`--claude-bin`, `--agy-bin`, `--pi-bin`). Its run log says so, and it never counts in a block's history.
_Avoid_: test run, mock run

**Run log**:
The append-only record of everything that happened in a run. It is the run's checkpoint and the canvas's only source.
_Avoid_: history, trace

**Result**:
What a step reports back, written to a file the runner names. The runner reads results, never terminal text.
_Avoid_: output (reserve for a step's named fields), response

**Verdict**:
The outcome of evaluating a condition: pass or fail, who decided it, and why.
_Avoid_: score, grade

**Citation**:
A quote a judge gives for its verdict, with the file or transcript it came from. The runner checks that the quote is there before the verdict counts.
_Avoid_: evidence (reserve for what a judge inspects), source

**Manifest**:
The record of exactly what a step's session was given and loaded: its instructions, tools, skills, plugins and servers.
_Avoid_: context dump

## Agents

**Inner harness**:
The agent program a session runs in, such as Claude Code or Codex. Lattice wraps it and never reimplements it.
_Avoid_: runner, agent runtime

**Global layer**:
Instructions and context a routine adds to every agent step after its role.
_Avoid_: system prompt, preamble

**Role**:
A reusable, named set of instructions an agent takes on for its part in a routine: operating rules, skills and hooks. Steps reference roles; a role can serve several steps and routines, so it says nothing about who it may message.
_Avoid_: persona, agent type, AGENTS.md (the repo's own file, which Lattice never edits)

**Session**:
One conversation with an inner harness, with a recorded id. A step's attempt runs in a session; a resumed attempt continues one.
_Avoid_: agent (for the running thing), thread, chat

**Session host**:
Where a step's agent session runs. Claude Code, agy, pi and Codex can each run headlessly or interactively in a Herdr tab. The run defaults to headless. A step can override its host independently of its harness.
_Avoid_: runner (the core component), backend, environment

**Orchestrator**:
A step whose agent controls other sessions in the run: it starts, messages, reads and hands off workers. Optional in any routine.
_Avoid_: manager, conductor, supervisor

**Worker**:
A step declared in the routine whose sessions an orchestrator controls. The orchestrator decides when a worker runs and what it is told, never whether it exists.
_Avoid_: sub-agent, spawned agent

**Message channel**:
A declared permission, set by the routine, for one step's agent to message another's. Hub (workers and orchestrator) and mesh (everyone) are presets.
_Avoid_: link, connection

## Memory between attempts

**Attempt**:
One try at a step. A loop's next iteration or a retry is a new attempt, which resumes the previous session or starts fresh with a handoff.
_Avoid_: iteration (reserve for one pass of a loop's body), try

**Handoff**:
What one attempt of a step passes to the next when the next starts in a fresh session: the runner's facts (verdict, changed files, failing output) and the agent's own note, labelled as its claim.
_Avoid_: summary (too general), memory (reserve for knowledge that outlives a run)

**Handoff threshold**:
The share of a session's context window at which the runner hands it off to a fresh session, whether or not an orchestrator is present.
_Avoid_: context limit, compaction point

## Guardrails

**Limit**:
A cap on a loop: iterations, minutes or dollars. Hitting one is flagged, never reported as done.
_Avoid_: budget (reserve for a step's caps)

**Cost ceiling**:
The worst-case spend of a run, computed before it starts as the sum of every cap: each step's budget times the iterations that can reach it.
_Avoid_: estimate, forecast

**Budget**:
A cap on one step's session: agent turns, minutes or dollars.
_Avoid_: limit (reserve for loops), quota

**Pinned**:
Fixed for the duration of a loop and checked at every exit of that loop. By default the routine's snapshot, the loop's conditions and its limits are pinned when it starts, along with the paths the author lists; the author adds paths, since what a command reads can't be seen.
_Avoid_: locked, frozen, read-only

**Snapshot**:
The run's own copy of its routine and roles (with their skills and hooks), taken when the run starts. A run reads only its snapshot, so edits made during a run take effect from the next one.
_Avoid_: freeze, cache

**Escalation**:
An agent or gate handing a decision it can't make to a person, another agent or a routine, with a fallback (pause, by default) if no one answers.
_Avoid_: alert, interrupt

**Question**:
A decision a run is waiting on from a person: an approval, or an escalation's answer. It waits in the run's folder until it is answered, or until the run is stopped or paused.
_Avoid_: prompt (reserve for what an agent is told), notification

**Join**:
The rule that settles a parallel or a map once its candidates finish: all, any, first, or best by a condition.
_Avoid_: merge, reduce

**Candidate**:
One branch of a parallel or one item of a map, as its join sees it. Its result is the output of its last step.
_Avoid_: worker (reserve for orchestrated steps), fork

**Scope**:
What one stretch of a run can read and what can stop it. Each map item gets its own, so concurrent items never overwrite each other.
_Avoid_: context (reserve for an agent's sources)

**Cancelled**:
A candidate stopped because a `first` join already had its winner. It is not a failure.
_Avoid_: aborted, killed

**Proposal**:
A suggested change to a routine's building blocks or content (blocks, limits, conditions, instructions, rubrics, templates, a step's skills and hooks), carrying its evidence. It waits in a queue until approved by someone outside the routine it changes, and takes effect from the next run; a run in progress keeps the version it started with.
_Avoid_: patch, suggestion, self-edit
