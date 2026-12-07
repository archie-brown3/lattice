# Lattice Routine Patterns

Map spec wording to a validated starter routine in `examples/starter/.lattice/routines/`. Copy the shape with `graph new` + `graph add` and adapt roles, prompts, globs, and budgets.

| When the spec says… | Pattern | Starter routine |
| --- | --- | --- |
| "Keep fixing until tests pass, don't let it edit the tests, then ask me to approve" | **Loop until pinned tests + approval gate** | [fix-the-tests.json](../../examples/starter/.lattice/routines/fix-the-tests.json) |
| "Write something once, then have a judge check the files" | **Step + judge gate** | [write-and-check.json](../../examples/starter/.lattice/routines/write-and-check.json) |
| "Keep revising until a judge reading the files says it meets the bar, then ask me" | **Loop until judge + approval gate** | [judge-review.json](../../examples/starter/.lattice/routines/judge-review.json) |
| "If you aren't sure, ask me instead of guessing, then apply my answer" | **Escalation + follow-up step** | [ask-when-unsure.json](../../examples/starter/.lattice/routines/ask-when-unsure.json) |
| "Try two approaches in parallel and pick the best one" | **Parallel explore + best join** | [explore-and-pick.json](../../examples/starter/.lattice/routines/explore-and-pick.json) |
| "Classify the task first, then take different paths for each kind" | **Triage step + value branch** | [triage-and-route.json](../../examples/starter/.lattice/routines/triage-and-route.json) |

## Pattern recipes (CLI commands)

All examples below assume a project at `$PROJ` (any folder, git optional). `graph new` creates `<project>/.lattice/routines/<name>.json` and seeds starter roles (`builder`, `writer`, `judge`) into `<project>/.lattice/roles/`.

### 1. Loop until pinned tests + approval

Use when a deterministic command can verify the work (`node --test`, `npm run lint`, a check script).

- **Blocks:** `loop` (`until: tests`, `pin: ["tests/**"]`, `limits: { iterations: 3, usd: 0.4 }`) containing `step` (`in: ["fix.feedback"]`, `turns >= 6`), followed by `gate` (`pass: approval`, `onFail: "stop"`).
- **Reference:** `examples/starter/.lattice/routines/fix-the-tests.json`.

### 2. Loop until judge + approval

Use when quality requires reading files (docs, prose, README alignment) rather than running a test suite.

- **Blocks:** `loop` (`until: { kind: "judge", criteria: [...], inspects: ["files"], sees: ["write"], threshold: 0.8, role: "judge", model: "haiku" }`, `pin: [...]` for any source files the writer must not alter, `limits: { iterations: 3, usd: 0.3 }`) containing `step` (`in: ["revise.feedback"]`, `out: ["file"]`), followed by `gate` (`pass: approval`, `onFail: "stop"`).
- **Tip:** If you want zero `back-pressure` warnings on a judge loop, combine a cheap deterministic check with the judge using `{ "kind": "all", "of": [ { "kind": "tests", ... }, { "kind": "judge", ... } ] }` (evaluated cheapest first).
- **Reference:** `examples/starter/.lattice/routines/judge-review.json`.

### 3. Escalation + follow-up step

Use when the agent must hand a decision to a person instead of guessing.

- **Routine level:** `"escalation": { "to": { "person": "you" } }` (set via `graph set <file> @routine escalation '{"to":{"person":"you"}}'`).
- **Step 1 (`ask`):** prompt instructs the agent to report `status: "escalate"` with `escalate.reason` when unsure.
- **Step 2 (`apply`):** `"in": ["ask.answer"]` receives the person's note.
- **Reference:** `examples/starter/.lattice/routines/ask-when-unsure.json`.

### 4. Parallel explore + `best` join

Use when you want multiple independent candidates ranked by a `check` or `judge`.

- **Blocks:** `parallel` with `"join": { "best": { "kind": "check", "ref": "candidate.score", "op": ">=", "value": 1 } }` (or a `judge` condition reading `candidate`).
- **Rules:** Mark exploratory branches `"readonly": true` to avoid `parallel-writers`, and ensure every branch ends in a `step` with non-empty `"out"`. Read the winning output later via `"<parallelId>.result"`.
- **Reference:** `examples/starter/.lattice/routines/explore-and-pick.json`.

### 5. Triage + value `branch`

Use when an upfront step classifies the work and downstream steps differ by category.

- **Blocks:** readonly `step` (`id: "triage"`, `out: ["kind"]`) followed by `branch` (`on: "triage.kind"`, `cases: { "bug": [...], "docs": [...] }`, `else: [...]`).
- **Adding into cases via CLI:**
  ```bash
  npm run graph -- add <file> '<step-json>' --in route --case bug
  npm run graph -- add <file> '<step-json>' --in route --case else
  ```
- **Reference:** `examples/starter/.lattice/routines/triage-and-route.json`.

### 6. Fan-out over a list (`map`) and sub-routines (`call`)

- **`map`:** `{ "kind": "map", "id": "each", "over": "plan.files", "as": "file", "max": 5, "concurrency": 1, "body": [...] }`. Add steps inside with `--in each`. Read results outside as `"each.results"`.
- **`call`:** `{ "kind": "call", "id": "sub", "routine": ".lattice/routines/child.json", "with": { "topic": "plan.kind" } }`. The callee declares `"inputs": ["topic"]`, and its cost ceiling is added to the caller's.
- **Full field shapes:** see `README.md` → *Routine reference* (*Blocks* and *Conditions*).
