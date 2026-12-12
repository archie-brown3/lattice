import { test } from 'node:test'
import assert from 'node:assert/strict'
import { listHarnesses, parseAgyModels, parsePiModels } from './harnesses.ts'

test('parsePiModels parses tabular pi --list-models output', () => {
  const out = [
    'provider      model                      context  max-out  thinking  images',
    'anthropic     claude-sonnet-4-6          1M       128K     yes       yes   ',
    'openai        gpt-4o                     128K     16.4K    no        yes   ',
    'ollama        qwen3.8:27b                128K     16.4K    yes       yes   ',
  ].join('\n')
  assert.deepEqual(parsePiModels(out), [
    { id: 'anthropic/claude-sonnet-4-6', label: 'claude-sonnet-4-6', provider: 'anthropic', thinking: true },
    { id: 'openai/gpt-4o', label: 'gpt-4o', provider: 'openai', thinking: false },
    { id: 'ollama/qwen3.8:27b', label: 'qwen3.8:27b', provider: 'ollama', thinking: true },
  ])
})

test('parsePiModels handles empty output, CRLF lines, and unknown thinking flags', () => {
  assert.deepEqual(parsePiModels(''), [])
  const out = 'provider  model  context  max-out  thinking  images\r\nxai  grok-3  128K  16K  -  no\r\n\r\n'
  assert.deepEqual(parsePiModels(out), [
    { id: 'xai/grok-3', label: 'grok-3', provider: 'xai' },
  ])
})

test('parseAgyModels parses tab-separated agy models output and skips header lines', () => {
  const out = [
    'Fetching available models...',
    'gemini-4-neon-high\tGemini 4 Neon (High)',
    'claude-sonnet-5-5-medium\tClaude Sonnet 5.5 (Medium)',
  ].join('\n')
  assert.deepEqual(parseAgyModels(out), [
    { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
    { id: 'claude-sonnet-5-5-medium', label: 'Claude Sonnet 5.5 (Medium)' },
  ])
})

test('parseAgyModels ignores blank or malformed tab lines', () => {
  const out = '\n\tMissing Id\nmissing-label\t   \nvalid-id\tValid Label\r\n'
  assert.deepEqual(parseAgyModels(out), [{ id: 'valid-id', label: 'Valid Label' }])
})

test('listHarnesses returns all four harnesses and tolerates missing/failing CLIs', async () => {
  const calls: Array<[string, string[]]> = []
  const list = await listHarnesses({
    bypassCache: true,
    exec: async (bin, args) => {
      calls.push([bin, args])
      if (bin === 'codex') return JSON.stringify({ models: [
        { slug: 'model-a', display_name: 'A', visibility: 'list' }, { slug: 'internal', visibility: 'hide' },
      ] })
      if (bin === 'pi') return 'provider model context max-out thinking images\nopenai gpt-5.4 272K 128K yes yes\n'
      throw new Error('ENOENT')
    },
  })
  assert.deepEqual(list.map((h) => h.id), ['claude', 'agy', 'pi', 'codex'])
  assert.deepEqual(list.map((h) => h.label), ['Claude', 'agy', 'pi', 'Codex (Herdr)'])
  assert.deepEqual(list[0]!.models.map((m) => m.id), ['haiku', 'sonnet', 'opus'])
  assert.deepEqual(list[0]!.models.map((m) => m.label), ['Haiku', 'Sonnet', 'Opus'])
  assert.deepEqual(list[1]!.models, [])
  assert.deepEqual(list[2]!.models, [{ id: 'openai/gpt-5.4', label: 'gpt-5.4', provider: 'openai', thinking: true }])
  assert.deepEqual(list[0]!.efforts, ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(list[1]!.efforts, ['low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(list[2]!.efforts, ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
  assert.deepEqual(list[3]!.models, [{ id: 'model-a', label: 'A' }])
  assert.deepEqual(calls, [
    ['agy', ['models']],
    ['pi', ['--list-models']],
    ['codex', ['debug', 'models']],
  ])
})

test('listHarnesses caches within TTL and refreshes after expiry', async () => {
  let clock = 1_000
  let execCount = 0
  const exec = async (bin: string) => {
    execCount++
    if (bin === 'agy') return `agy-m-${execCount}\tagy model ${execCount}\n`
    return 'provider model\n'
  }

  const first = await listHarnesses({ exec, now: () => clock, ttlMs: 5_000 })
  assert.equal(execCount, 3)
  assert.equal(first[1]!.models[0]?.id, 'agy-m-1')

  clock = 4_000
  const second = await listHarnesses({ exec, now: () => clock, ttlMs: 5_000 })
  assert.equal(execCount, 3)
  assert.equal(second, first)

  // bypassCache ignores and does not overwrite the cached entry
  const bypassed = await listHarnesses({ exec, now: () => clock, ttlMs: 5_000, bypassCache: true })
  assert.equal(execCount, 6)
  assert.equal(bypassed[1]!.models[0]?.id, 'agy-m-4')

  const stillCached = await listHarnesses({ exec, now: () => clock, ttlMs: 5_000 })
  assert.equal(execCount, 6)
  assert.equal(stillCached, first)

  // Advancing past TTL triggers refresh
  clock = 6_000
  const refreshed = await listHarnesses({ exec, now: () => clock, ttlMs: 5_000 })
  assert.equal(execCount, 9)
  assert.equal(refreshed[1]!.models[0]?.id, 'agy-m-7')
})
