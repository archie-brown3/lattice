import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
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
  let seenRedirect: RequestRedirect | undefined
  const okFetch = (async (url: string | URL, init?: RequestInit) => {
    seenUrl = String(url)
    seenAuth = new Headers(init?.headers).get('authorization')
    seenRedirect = init?.redirect
    return new Response(JSON.stringify({ hostname: 'lon1', platform: 'linux', canPickFolder: false }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch

  const ok = await pingEnvironment({ url: 'https://vps.tail.ts.net', token: 'abc' }, okFetch)
  assert.equal(seenUrl, 'https://vps.tail.ts.net/api/info')
  assert.equal(seenAuth, 'Bearer abc')
  assert.equal(seenRedirect, 'manual', 'a remote must not be able to redirect the ping to another target')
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

test('a stale tmp file cannot loosen the registry to 0644', () => {
  const cfg = tmp('stale')
  fs.writeFileSync(path.join(cfg, 'environments.json.tmp'), 'left by a crash', { mode: 0o644 })
  addEnvironment({ name: 'VPS', url: 'https://vps.tail.ts.net', token: 'secret-tok' }, cfg)
  assert.equal(fs.statSync(path.join(cfg, 'environments.json')).mode & 0o777, 0o600)
})

test('re-adding an existing URL updates its name, token and ssh target instead of keeping the old ones', () => {
  const cfg = tmp('readd')
  const first = addEnvironment({ name: 'VPS', url: 'https://vps.tail.ts.net', token: 'old-tok', ssh: 'archie@old' }, cfg)
  const again = addEnvironment({ name: 'VPS (lon1)', url: 'https://vps.tail.ts.net/', token: 'new-tok', ssh: 'archie@new' }, cfg)
  assert.equal(again.id, first.id, 'the same URL stays one environment')
  assert.equal(again.name, 'VPS (lon1)')
  assert.equal(again.ssh, 'archie@new')
  assert.equal(getEnvironment(first.id, cfg)?.token, 'new-tok', 'a rotated token must replace the old one')

  // Omitting the token keeps the stored one, so re-adding for a name change cannot silently drop auth.
  addEnvironment({ name: 'VPS (lon1)', url: 'https://vps.tail.ts.net' }, cfg)
  assert.equal(getEnvironment(first.id, cfg)?.token, 'new-tok')
  assert.equal(listEnvironments(cfg).length, 2)
})

test('pingEnvironment cancels the body of a refused redirect instead of holding it open', async () => {
  let cancelled = false
  const body = new ReadableStream<Uint8Array>({ pull() { /* stays open until cancelled */ }, cancel() { cancelled = true } })
  const redirectFetch = (async () => new Response(body, { status: 307, headers: { location: 'http://evil.invalid/api/info' } })) as typeof fetch
  const out = await pingEnvironment({ url: 'https://vps.tail.ts.net' }, redirectFetch)
  assert.equal(out.online, false)
  assert.match(out.error ?? '', /redirect/i)
  assert.equal(cancelled, true, 'the refused body is cancelled, not left pending')
})

test('pingEnvironment refuses a redirect instead of following it to another target', async () => {
  let hits = 0
  const catcher = http.createServer((_req, res) => { hits++; res.end(JSON.stringify({ hostname: 'inner', platform: 'linux' })) })
  await new Promise<void>((r) => catcher.listen(0, '127.0.0.1', r))
  const catcherUrl = `http://127.0.0.1:${(catcher.address() as AddressInfo).port}`
  const redirector = http.createServer((_req, res) => {
    res.statusCode = 307
    res.setHeader('location', `${catcherUrl}/api/info`)
    res.end()
  })
  await new Promise<void>((r) => redirector.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(redirector.address() as AddressInfo).port}`
  try {
    const out = await pingEnvironment({ url })
    assert.equal(out.online, false)
    assert.match(out.error ?? '', /redirect/i)
    assert.equal(hits, 0, 'the redirect target must never be fetched')
  } finally {
    catcher.close()
    redirector.close()
  }
})
