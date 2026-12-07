import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { parseRole, snapshotRoles } from './role-kit.ts'

const tmp = () => mkdtempSync(path.join(tmpdir(), 'lattice-role-kit-'))
const put = (file: string, text: string) => {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, text)
}

test('parseRole reads skills and hooks lists', () => {
  const role = parseRole('---\nskills: [tdd, ponytail]\nhooks: [log-start]\n---\n\nWrite clean code.\n', 'builder')
  assert.deepEqual(role, { name: 'builder', rules: 'Write clean code.', skills: ['tdd', 'ponytail'], hooks: ['log-start'] })
  const plain = parseRole('Just rules.\n', 'plain')
  assert.deepEqual(plain, { name: 'plain', rules: 'Just rules.' })
})

test('a role, its skills and hooks land in the run folder', () => {
  const repo = tmp()
  const home = tmp()
  const runDir = tmp()
  put(path.join(repo, '.lattice/roles/builder.md'), '---\nskills: [tdd]\nhooks: [log-start]\n---\nBuild carefully.\n')
  put(path.join(repo, '.lattice/skills/tdd/SKILL.md'), '# TDD\nRed then green.\n')
  put(path.join(repo, '.lattice/hooks/log-start.json'), JSON.stringify({ SessionStart: [{ hooks: [{ type: 'command', command: 'echo start' }] }] }))

  const kits = snapshotRoles({ repo, home, runDir, roles: ['builder'] })
  const kit = kits.builder
  assert.equal(kit.name, 'builder')
  assert.equal(kit.rules, 'Build carefully.')
  assert.ok(existsSync(path.join(runDir, 'roles/builder/role.md')))
  assert.deepEqual(JSON.parse(readFileSync(path.join(kit.pluginDir, '.claude-plugin/plugin.json'), 'utf8')), { name: 'lattice-role-builder' })
  assert.ok(existsSync(path.join(kit.pluginDir, 'skills/tdd/SKILL.md')))
  assert.equal(kit.skills.length, 1)
  assert.match(kit.skills[0].sha256, /^[0-9a-f]{64}$/)
  assert.equal(kit.hooks.length, 1)
  assert.match(kit.hooks[0].sha256, /^[0-9a-f]{64}$/)
  assert.deepEqual(JSON.parse(readFileSync(path.join(runDir, 'roles/builder/hooks.json'), 'utf8')), kit.hooksJson)
})

test('a repo skill wins over a home skill of the same name', () => {
  const repo = tmp()
  const home = tmp()
  const runDir = tmp()
  put(path.join(repo, '.lattice/roles/builder.md'), '---\nskills: [shared]\n---\nRules.\n')
  put(path.join(repo, '.lattice/skills/shared/SKILL.md'), 'repo version\n')
  put(path.join(home, '.claude/skills/shared/SKILL.md'), 'home version\n')

  const { builder } = snapshotRoles({ repo, home, runDir, roles: ['builder'] })
  assert.equal(builder.skills[0].from, path.join(repo, '.lattice/skills/shared'))
  assert.equal(readFileSync(path.join(builder.pluginDir, 'skills/shared/SKILL.md'), 'utf8'), 'repo version\n')
})

test('a home skill is used when the repo does not have one', () => {
  const repo = tmp()
  const home = tmp()
  const runDir = tmp()
  put(path.join(repo, '.lattice/roles/builder.md'), '---\nskills: [home-only]\n---\nRules.\n')
  put(path.join(home, '.claude/skills/home-only/SKILL.md'), 'from home\n')

  const { builder } = snapshotRoles({ repo, home, runDir, roles: ['builder'] })
  assert.equal(builder.skills[0].from, path.join(home, '.claude/skills/home-only'))
})

test('hooks from several files merge by event', () => {
  const repo = tmp()
  const home = tmp()
  const runDir = tmp()
  put(path.join(repo, '.lattice/roles/builder.md'), '---\nhooks: [h1, h2]\n---\nRules.\n')
  put(path.join(repo, '.lattice/hooks/h1.json'), JSON.stringify({ SessionStart: [{ hooks: [{ type: 'command', command: 'echo 1' }] }] }))
  put(path.join(repo, '.lattice/hooks/h2.json'), JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo 2' }] }], Stop: [{ hooks: [{ type: 'command', command: 'echo stop' }] }] } }))

  const { builder } = snapshotRoles({ repo, home, runDir, roles: ['builder'] })
  const merged = builder.hooksJson as Record<string, unknown[]>
  assert.equal(merged.SessionStart.length, 2)
  assert.equal(merged.Stop.length, 1)
  assert.deepEqual(JSON.parse(readFileSync(path.join(runDir, 'roles/builder/hooks.json'), 'utf8')), builder.hooksJson)
})

test('a missing skill fails the snapshot with the paths searched', () => {
  const repo = tmp()
  const home = tmp()
  const runDir = tmp()
  put(path.join(repo, '.lattice/roles/builder.md'), '---\nskills: [nope]\n---\nRules.\n')

  assert.throws(
    () => snapshotRoles({ repo, home, runDir, roles: ['builder'] }),
    /skill "nope".*\.lattice\/skills.*\.claude\/skills/,
  )
})

test('editing the source after the snapshot changes nothing', () => {
  const repo = tmp()
  const home = tmp()
  const runDir = tmp()
  const rolePath = path.join(repo, '.lattice/roles/builder.md')
  put(rolePath, 'Original rules.\n')

  const { builder } = snapshotRoles({ repo, home, runDir, roles: ['builder'] })
  writeFileSync(rolePath, 'Edited mid-run!\n')
  assert.equal(builder.rules, 'Original rules.')
  assert.equal(readFileSync(path.join(runDir, 'roles/builder/role.md'), 'utf8'), 'Original rules.\n')
})

test('a missing role or unsafe name fails the snapshot', () => {
  const repo = tmp()
  const home = tmp()
  const runDir = tmp()
  assert.throws(() => snapshotRoles({ repo, home, runDir, roles: ['missing'] }), /role "missing"/)
  assert.throws(() => snapshotRoles({ repo, home, runDir, roles: ['../escape'] }), /unsafe/)
})
