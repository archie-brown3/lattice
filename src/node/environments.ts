// Remote environment registry (~/.config/lattice/environments.json, mode 0600 because entries may hold bearer tokens).
// 'local' is always the built-in first entry; remote entries point at another machine's `graph ui` HTTP API.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { hostname, platform } from 'node:os'
import path from 'node:path'
import type { EnvironmentStatus, EnvironmentSummary, ServerInfo } from '../api-types.ts'
import { configDir, safe } from './projects.ts'

export type StoredEnvironment = { id: string; name: string; url: string; token?: string; ssh?: string }

const PING_TIMEOUT_MS = 4_000

const localLabel = () => (platform() === 'darwin' ? 'This Mac' : hostname() || 'This machine')

export function localServerInfo(): ServerInfo {
  return { hostname: hostname(), platform: platform(), canPickFolder: platform() === 'darwin' }
}

/** Validates and normalizes a remote `graph ui` base URL (http/https, no embedded credentials, no trailing slash or /api). */
export function normalizeEnvUrl(raw: string): string {
  let u: URL
  try { u = new URL(raw.trim()) } catch { throw new Error(`"${raw}" is not a valid http or https URL`) }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('environment URL must use http or https')
  if (u.username || u.password) throw new Error('environment URL must not contain embedded credentials; pass token separately')
  if (u.search || u.hash) throw new Error('environment URL must not include a query string or fragment')
  let p = u.pathname.replace(/\/+$/, '')
  if (p === '/api' || p.endsWith('/api')) p = p.slice(0, -4).replace(/\/+$/, '')
  return `${u.origin}${p}`
}

function readStore(dir: string): StoredEnvironment[] {
  const file = path.join(dir, 'environments.json')
  if (!existsSync(file)) return []
  const parsed = JSON.parse(readFileSync(file, 'utf8')) as { environments?: StoredEnvironment[] } | null
  return Array.isArray(parsed?.environments) ? parsed.environments : []
}

function writeStore(dir: string, environments: StoredEnvironment[]) {
  mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'environments.json')
  const tmp = file + '.tmp'
  // A tmp left by a crash may be 0644, and writeFileSync only sets the mode when it creates the file.
  rmSync(tmp, { force: true })
  writeFileSync(tmp, JSON.stringify({ environments }, null, 2), { mode: 0o600 })
  chmodSync(tmp, 0o600)
  renameSync(tmp, file)
}

const toSummary = (e: StoredEnvironment): EnvironmentSummary => ({
  id: e.id,
  name: e.name,
  local: false,
  url: e.url,
  ...(e.ssh ? { ssh: e.ssh } : {}),
  hasToken: Boolean(e.token),
})

export function localEnvironment(): EnvironmentSummary {
  return { id: 'local', name: localLabel(), local: true }
}

export function listEnvironments(dir = configDir()): EnvironmentSummary[] {
  return [localEnvironment(), ...readStore(dir).map(toSummary)]
}

export function getEnvironment(id: string, dir = configDir()): StoredEnvironment | undefined {
  return readStore(dir).find((e) => e.id === id)
}

export function addEnvironment(
  input: { name: string; url: string; token?: string; ssh?: string },
  dir = configDir(),
): EnvironmentSummary {
  const name = input.name.trim()
  if (!name) throw new Error('environment name is required')
  const url = normalizeEnvUrl(input.url)
  const token = input.token?.trim() || undefined
  const ssh = input.ssh?.trim() || undefined

  const existing = readStore(dir)
  const sameUrl = existing.find((e) => e.url === url)
  if (sameUrl) {
    // Re-adding a known URL refreshes it: after a token rotation the entry must not keep authenticating with the old one.
    const updated: StoredEnvironment = { ...sameUrl, name, ...(token ? { token } : {}), ...(ssh ? { ssh } : {}) }
    writeStore(dir, existing.map((e) => (e.id === sameUrl.id ? updated : e)))
    return toSummary(updated)
  }

  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'remote'
  let id = base === 'local' ? 'remote' : base
  for (let n = 2; id === 'local' || existing.some((e) => e.id === id); n++) id = `${base === 'local' ? 'remote' : base}-${n}`
  safe(id)

  const entry: StoredEnvironment = { id, name, url, ...(token ? { token } : {}), ...(ssh ? { ssh } : {}) }
  writeStore(dir, [...existing, entry])
  return toSummary(entry)
}

export function removeEnvironment(id: string, dir = configDir()) {
  if (id === 'local') throw new Error('cannot remove the local environment')
  const list = readStore(dir)
  if (!list.some((e) => e.id === id)) throw new Error(`no environment "${id}"`)
  writeStore(dir, list.filter((e) => e.id !== id))
}

export async function pingEnvironment(
  env: Pick<StoredEnvironment, 'url' | 'token'>,
  fetcher: typeof fetch = fetch,
): Promise<{ online: boolean; info?: ServerInfo; error?: string }> {
  try {
    const res = await fetcher(`${env.url}/api/info`, {
      method: 'GET',
      headers: env.token ? { authorization: `Bearer ${env.token}` } : undefined,
      // A redirect could point the ping (and the bearer token) at any other target, so refuse it.
      redirect: 'manual',
      signal: AbortSignal.timeout(PING_TIMEOUT_MS),
    })
    if (res.status >= 300 && res.status < 400) {
      // Refuse without holding the refused body: parity with the proxy, which cancels before it answers 502.
      await res.body?.cancel()
      return { online: false, error: 'remote redirected; refusing' }
    }
    const text = await res.text()
    let json: unknown
    try { json = JSON.parse(text) } catch { /* handled below */ }
    if (!res.ok) {
      const msg = (json as { error?: string } | undefined)?.error ?? `HTTP ${res.status}`
      return { online: false, error: msg }
    }
    const o = json as Partial<ServerInfo> | undefined
    if (!o || typeof o.hostname !== 'string' || typeof o.platform !== 'string') {
      return { online: false, error: 'server did not return valid Lattice info' }
    }
    return { online: true, info: { hostname: o.hostname, platform: o.platform, canPickFolder: Boolean(o.canPickFolder) } }
  } catch (e) {
    return { online: false, error: (e as Error).message }
  }
}

export async function listEnvironmentStatuses(dir = configDir(), fetcher: typeof fetch = fetch): Promise<EnvironmentStatus[]> {
  const localInfo = localServerInfo()
  const local: EnvironmentStatus = { ...localEnvironment(), online: true, ...localInfo }
  const remotes = readStore(dir)
  const probed = await Promise.all(remotes.map(async (env): Promise<EnvironmentStatus> => {
    const ping = await pingEnvironment(env, fetcher)
    return {
      ...toSummary(env),
      online: ping.online,
      ...(ping.info ?? {}),
      ...(ping.error ? { error: ping.error } : {}),
    }
  }))
  return [local, ...probed]
}
