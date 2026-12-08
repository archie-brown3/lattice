import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { addEnvironment, getEnvironment, listEnvironments, normalizeEnvUrl, pingEnvironment, removeEnvironment } from './environments.ts'

const tmp = (what: string) => fs.mkdtempSync(path.join(os.tmpdir(), `lattice-env-${what}-`))

test('normalizeEnvUrl accepts http/https URLs, strips trailing slash and /api, and rejects invalid URLs', () => {
  assert.equal(normalizeEnvUrl('http://100.95.96.20:4317/'), 'http://100.95.96.20:4317')
  assert.equal(normalizeEnvUrl('https://vps.tail.ts.net/api/'), 'https://vps.tail.ts.net')
  assert.equal(normalizeEnvUrl('https://vps.tail.ts.net:8443/sub/'), 'https://vps.tail.ts.net:8443/sub')
  assert.throws(() => normalizeEnvUrl('not-a-url'), /valid http/)
  assert.throws(() => normalizeEnvUrl('ftp://example.com'), /http or https/)
  assert.throws(() => normalizeEnvUrl('http://user:pass@host:4317'), /credentials/)
})

test('environments registry starts with local, hides tokens from list, enforces 0600 permissions, and refuses deleting local', () => {
  const cfg = tmp('cfg')
  const initial = listEnvironments(cfg)
  assert.equal(initial.length, 1)
  assert.equal(initial[0]!.id, 'local')
  assert.equal(initial[0]!.local, true)

  const added = addEnvironment({ name: 'VPS (lon1)', url: 'https://vps.tail.ts.net/', token: 'secret-tok', ssh: 'archie@vps.tail.ts.net' }, cfg)
  assert.equal(added.id, 'vps-lon1')
  assert.equal(added.local, false)
  assert.equal(added.url, 'https://vps.tail.ts.net')
  assert.equal(added.ssh, 'archie@vps.tail.ts.net')
  assert.equal(added.hasToken, true)
  assert.equal('token' in added, false, 'summary must never expose the raw token')

  const file = path.join(cfg, 'environments.json')
  assert.equal(fs.statSync(file).mode & 0o777, 0o600, 'environments.json holds tokens and must be owner-only')

  const stored = getEnvironment('vps-lon1', cfg)
  assert.equal(stored?.token, 'secret-tok')

  // Duplicate names get a unique slug; "local" name cannot claim id "local"
  const dup = addEnvironment({ name: 'VPS (lon1)', url: 'http://100.95.96.21:4317' }, cfg)
  assert.equal(dup.id, 'vps-lon1-2')
  const namedLocal = addEnvironment({ name: 'local', url: 'http://100.95.96.22:4317' }, cfg)
  assert.notEqual(namedLocal.id, 'local')

  // Duplicate URL returns existing entry instead of duplicating
  const sameUrl = addEnvironment({ name: 'Other name', url: 'https://vps.tail.ts.net/api' }, cfg)
  assert.equal(sameUrl.id, 'vps-lon1')

  assert.throws(() => removeEnvironment('local', cfg), /local/)
  removeEnvironment('vps-lon1', cfg)
  assert.equal(getEnvironment('vps-lon1', cfg), undefined)
  assert.ok(!listEnvironments(cfg).some((e) => e.id === 'vps-lon1'))
})

test('pingEnvironment sends bearer token to /api/info and reports online/offline cleanly', async () => {
  let seenAuth: string | null = null
  let seenUrl = ''
  const okFetch = (async (url: string | URL, init?: RequestInit) => {
    seenUrl = String(url)
    seenAuth = new Headers(init?.headers).get('authorization')
    return new Response(JSON.stringify({ hostname: 'lon1', platform: 'linux', canPickFolder: false }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch

  const ok = await pingEnvironment({ url: 'https://vps.tail.ts.net', token: 'abc' }, okFetch)
  assert.equal(seenUrl, 'https://vps.tail.ts.net/api/info')
  assert.equal(seenAuth, 'Bearer abc')
  assert.equal(ok.online, true)
  assert.equal(ok.info?.hostname, 'lon1')
  assert.equal(ok.info?.canPickFolder, false)

  const unauthFetch = (async () => new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 })) as typeof fetch
  const unauth = await pingEnvironment({ url: 'https://vps.tail.ts.net', token: 'bad' }, unauthFetch)
  assert.equal(unauth.online, false)
  assert.match(unauth.error ?? '', /unauthorized|401/i)

  const downFetch = (async () => { throw new Error('ECONNREFUSED') }) as typeof fetch
  const down = await pingEnvironment({ url: 'http://100.95.96.20:4317' }, downFetch)
  assert.equal(down.online, false)
  assert.match(down.error ?? '', /ECONNREFUSED/)
})
