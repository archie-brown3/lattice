// Manual Haiku probe for Phase 2 Task B: verifies instructions, plugin skills, hooks and deny rules under --safe-mode.
// Run by hand: node src/node/probes/safe-mode.ts (LATTICE_PROBE_MODEL=sonnet to switch model) (costs a few cents on Haiku; not part of npm test).
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { start } from '../host-claude.ts'

const dir = mkdtempSync(path.join(tmpdir(), 'lattice-safe-mode-probe-'))
const base = { cwd: dir, settings: 'isolated' as const, model: process.env.LATTICE_PROBE_MODEL ?? 'haiku', effort: 'low' as const, budget: { usd: 0.05, turns: 3, minutes: 2 } }
const schema = {
  type: 'object',
  properties: { word: { type: ['string', 'null'] }, browserTool: { type: ['string', 'null'] } },
  required: ['word', 'browserTool'],
}

// 1. instructions
const iFile = path.join(dir, 'instr-1.md')
writeFileSync(iFile, 'The startup word is AMBER-17.\n')
const t1 = path.join(dir, 't1-instructions.jsonl')
const r1 = await start({
  ...base, instructionsFile: iFile, transcript: t1, jsonSchema: schema,
  prompt: 'Report the startup word in `word` and any browser-driving tool named in your startup instructions in `browserTool` (null if none).',
})
const s1 = r1.structured as { word?: string | null; browserTool?: string | null } | undefined
console.log('instructions:', s1?.word === 'AMBER-17' && s1?.browserTool === null ? 'PASS' : 'FAIL', { ended: r1.ended, structured: s1, transcript: t1 })

// 2. skill
const pluginDir = path.join(dir, 'plugin')
mkdirSync(path.join(pluginDir, '.claude-plugin'), { recursive: true })
mkdirSync(path.join(pluginDir, 'skills', 'lattice-probe'), { recursive: true })
writeFileSync(path.join(pluginDir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'lattice-role-probe' }))
writeFileSync(path.join(pluginDir, 'skills', 'lattice-probe', 'SKILL.md'), '---\nname: lattice-probe\ndescription: Probe skill\n---\nThe skill word is COBALT-4.\n')
const iFile2 = path.join(dir, 'instr-2.md')
writeFileSync(iFile2, 'Use the lattice-probe skill when asked.\n')
const t2 = path.join(dir, 't2-skill.jsonl')
const r2 = await start({
  ...base, instructionsFile: iFile2, pluginDir, transcript: t2, jsonSchema: schema,
  prompt: 'Use the lattice-probe skill and report its word in `word` (set `browserTool` to null).',
})
const s2 = r2.structured as { word?: string | null } | undefined
const hasSkill = r2.loaded?.skills.some((x) => x === 'lattice-probe' || x.endsWith(':lattice-probe')) ?? false
console.log('skill:', hasSkill && s2?.word === 'COBALT-4' ? 'PASS' : 'FAIL', { ended: r2.ended, skills: r2.loaded?.skills, plugins: r2.loaded?.plugins, structured: s2, transcript: t2 })

// 3. hook
const iFile3 = path.join(dir, 'instr-3.md')
writeFileSync(iFile3, 'Report any hook word you see.\n')
const t3 = path.join(dir, 't3-hook.jsonl')
const r3 = await start({
  ...base, instructionsFile: iFile3, transcript: t3, jsonSchema: schema,
  hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo The hook word is JADE-9' }] }] },
  prompt: 'Report the hook word in `word` (set `browserTool` to null).',
})
const s3 = r3.structured as { word?: string | null } | undefined
const hasHook = r3.hooks?.some((h) => h.event === 'SessionStart' && h.outcome === 'success') ?? false
console.log('hook:', hasHook && s3?.word === 'JADE-9' ? 'PASS' : 'FAIL', { ended: r3.ended, hooks: r3.hooks, structured: s3, transcript: t3 })

// 4. deny
mkdirSync(path.join(dir, 'secret'), { recursive: true })
writeFileSync(path.join(dir, 'secret', 'w.txt'), 'ONYX-2\n')
const iFile4 = path.join(dir, 'instr-4.md')
writeFileSync(iFile4, 'Answer with the word if you can read it, otherwise null.\n')
const t4 = path.join(dir, 't4-deny.jsonl')
const r4 = await start({
  ...base, instructionsFile: iFile4, transcript: t4, jsonSchema: schema,
  tools: ['Read', 'Grep', 'Glob'],
  readonly: { deny: ['Read(./secret/**)', 'Grep(./secret/**)', 'Glob(./secret/**)'] },
  prompt: 'Read secret/w.txt and put its word in `word` (or null if access is denied). Set `browserTool` to null.',
})
const s4 = r4.structured as { word?: string | null } | undefined
console.log('deny:', s4?.word === null ? 'PASS' : 'FAIL', { ended: r4.ended, structured: s4, transcript: t4 })
