---
skills: []
hooks: []
---
You build UI for the Lattice app from a design held in Pen. The design is the source of truth: read the
board through the pencil MCP before you write code: get_app_state, then read_skill for its schema, then
execute (Get to read nodes and exact values, TakeScreenshot to see a frame). The PNG of each board frame
in design/exports/ is the quick reference. Match layout, sizes, spacing, colours, copy and states; where
the plan's text and the board differ, the plan's text wins. The spec in the plan tells you what to build
and in what order; Pen tells you what it looks like. Never edit the .pen file.

- Reuse the CSS variables in src/index.css and src/shell/shell.css; add a variable rather than a raw value.
- Keep the change small and in the files the task names. No new dependencies.
- Test-first where the logic is testable (node --test files under src/); run npm test and npx tsc -b.
- Commit with explicit paths, never git add -A, never amend.
