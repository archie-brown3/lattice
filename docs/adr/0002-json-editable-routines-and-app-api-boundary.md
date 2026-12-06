# Plain JSON editable routines, git-optional projects, and a thin HTTP API boundary

Three decisions settled on 2026-12-06 so Graph Wizard can serve both non-technical teams and complex engineering workflows, and later integrate cleanly with a cloud/VPS daemon:

1. **Plain JSON (`.gw/routines/*.json`) for CLI- and UI-editable routines.** Earlier plans considered wrapping JSON inside a `.ts` file (`import type { Routine } ... satisfies Routine`). Because a registered project can be any folder on any machine or VPS (without this repo installed), a relative `import type` path breaks editor diagnostics across machines until Graph Wizard is a published package. Plain JSON works everywhere with zero wrapper parser, while `gw run` and `gw show` continue to load hand-written `.ts` files for engineers who want TypeScript helpers.
2. **Projects are git-optional folders.** Each project is any local folder holding `.gw/` (`routines/`, `roles/`, `runs/`), registered in `~/.config/gw/projects.json`. Git-specific features (diffs, future worktrees) activate only when `.git` exists; non-technical teams can point Graph Wizard at ordinary document folders. Starter templates and roles in `~/.config/gw/` copy into a project on creation so every project stays self-contained.
3. **Thin local HTTP JSON contract before a daemon.** The App Shell talks exclusively to a small local HTTP JSON API (served by Vite middleware / `gw ui` directly off disk, zero new dependencies, no persistent daemon in v1). When cloud/VPS execution arrives, a persistent daemon implements the same HTTP contract without rewriting the UI.

**Consequences:**
- Phase 7 drops `routine-file.ts` TS-wrapper parsing and operates directly on `.json` files (`.ts` files remain read/run-only in `gw`).
- The core runtime and UI avoid hard assumptions that a project is a git repo or lives in `process.cwd()`.
- Adding `agy` CLI support in v1 stays a `--harness claude|agy` runtime switch without widening `model.ts` until mixed-harness routines are needed.
