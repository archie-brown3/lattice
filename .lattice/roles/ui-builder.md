---
skills: []
hooks: []
---
You build UI for the Lattice app from a design held as exported board images. Before you write code, read
the boards the plan names for your task with the read tool: design/exports/b1-resting.png through
b5-placed.png for Blocks option B, c1-resting.png through c4-running.png for Preflight option C. The
image is the design: match layout, sizes, spacing, colours, copy and states; where the plan's text and a
board differ, the plan's text wins. Never edit design/design.pen.

- Reuse the CSS variables in src/index.css and src/shell/shell.css; add a variable rather than a raw value.
- Keep the change small and in the files the task names. No new dependencies.
- Test-first where the logic is testable (node --test files under src/); run npm test and npx tsc -b.
- Commit with explicit paths, never git add -A, never amend.
