// Role snapshot: copies each role and its declared skills and hooks into `<run>/roles/<name>/` once
// at run start. A run reads only this copy so mid-run edits take effect on the next run.
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Role } from '../core/model.ts'

export type RoleKit = {
  name: string; rules: string
  pluginDir: string
  skills: { name: string; from: string; sha256: string }[]
  hooks: { name: string; sha256: string }[]
  hooksJson: object
}

const SAFE = /^[A-Za-z0-9][\w.-]*$/
function safe(name: string, kind: string) {
  if (!SAFE.test(name) || name.includes('..')) throw new Error(`unsafe ${kind} name "${name}"`)
}

/** Parses `.lattice/roles/<name>.md`: optional YAML-like frontmatter with `skills: [...]` and `hooks: [...]` lines. */
export function parseRole(text: string, name: string): Role {
  const m = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/)
  const role: Role = { name, rules: (m ? m[2] : text).trim() }
  for (const line of (m ? m[1] : '').split('\n')) {
    const kv = line.match(/^(skills|hooks):\s*\[(.*)\]\s*$/)
    if (kv) role[kv[1] as 'skills' | 'hooks'] = kv[2].split(',').map((x) => x.trim()).filter(Boolean)
  }
  return role
}

function hashFile(file: string): string {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

function hashDir(dir: string): string {
  const h = createHash('sha256')
  const walk = (rel: string) => {
    const full = rel ? path.join(dir, rel) : dir
    for (const entry of readdirSync(full).sort()) {
      const next = rel ? `${rel}/${entry}` : entry
      const p = path.join(dir, next)
      if (statSync(p).isDirectory()) walk(next)
      else { h.update(next + '\0'); h.update(readFileSync(p)); h.update('\0') }
    }
  }
  walk('')
  return h.digest('hex')
}

function unwrapHooks(raw: unknown, file: string): Record<string, unknown[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`hook file ${file} must be a JSON object`)
  const o = raw as Record<string, unknown>
  const src = o.hooks && typeof o.hooks === 'object' && !Array.isArray(o.hooks) ? (o.hooks as Record<string, unknown>) : o
  const out: Record<string, unknown[]> = {}
  for (const [event, list] of Object.entries(src)) {
    if (!Array.isArray(list)) throw new Error(`hook file ${file}: "${event}" must be an array`)
    out[event] = list
  }
  return out
}

/** Copies each role and the skills and hooks it names into `<runDir>/roles/<name>/`. Throws on missing files. */
export function snapshotRoles(o: { repo: string; home: string; runDir: string; roles: string[] }): Record<string, RoleKit> {
  const kits: Record<string, RoleKit> = {}
  for (const name of new Set(o.roles)) {
    safe(name, 'role')
    const roleSrc = path.join(o.repo, '.lattice/roles', `${name}.md`)
    if (!existsSync(roleSrc)) throw new Error(`role "${name}" not found at ${roleSrc}`)

    const raw = readFileSync(roleSrc, 'utf8')
    const role = parseRole(raw, name)
    const dest = path.join(o.runDir, 'roles', name)
    const pluginDir = path.join(dest, 'plugin')
    mkdirSync(path.join(pluginDir, '.claude-plugin'), { recursive: true })
    writeFileSync(path.join(dest, 'role.md'), raw)
    writeFileSync(path.join(pluginDir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: `lattice-role-${name}` }, null, 2))

    const skills: RoleKit['skills'] = []
    for (const s of role.skills ?? []) {
      safe(s, 'skill')
      const repoSkill = path.join(o.repo, '.lattice/skills', s)
      const homeSkill = path.join(o.home, '.claude/skills', s)
      const from = existsSync(repoSkill) ? repoSkill : existsSync(homeSkill) ? homeSkill : undefined
      if (!from) throw new Error(`role "${name}": skill "${s}" not found (searched ${repoSkill} and ${homeSkill})`)
      const target = path.join(pluginDir, 'skills', s)
      cpSync(from, target, { recursive: true })
      skills.push({ name: s, from, sha256: hashDir(target) })
    }

    const merged: Record<string, unknown[]> = {}
    const hooks: RoleKit['hooks'] = []
    for (const h of role.hooks ?? []) {
      safe(h, 'hook')
      const hookSrc = path.join(o.repo, '.lattice/hooks', `${h}.json`)
      if (!existsSync(hookSrc)) throw new Error(`role "${name}": hook "${h}" not found at ${hookSrc}`)
      const parsed = unwrapHooks(JSON.parse(readFileSync(hookSrc, 'utf8')), hookSrc)
      for (const [ev, entries] of Object.entries(parsed)) merged[ev] = [...(merged[ev] ?? []), ...entries]
      hooks.push({ name: h, sha256: hashFile(hookSrc) })
    }
    writeFileSync(path.join(dest, 'hooks.json'), JSON.stringify(merged, null, 2))

    kits[name] = { name, rules: role.rules, pluginDir, skills, hooks, hooksJson: merged }
  }
  return kits
}
