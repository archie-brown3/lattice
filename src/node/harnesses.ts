// Discovers available models and supported reasoning levels for each inner harness.
// Missing or slow CLIs degrade to an empty model list so the UI never blocks or 500s.
import { execFile } from 'node:child_process'
import type { HarnessInfo, ModelOption } from '../api-types.ts'
import type { Effort } from '../core/model.ts'

export function parseCodexModels(stdout: string): ModelOption[] {
  const { models } = JSON.parse(stdout)
  return models.flatMap((m: { slug?: string; visibility?: string; display_name?: string }) =>
    m.visibility === 'list' && typeof m.slug === 'string' ? [{ id: m.slug, label: m.display_name || m.slug }] : [])
}

const CLAUDE_MODELS: ModelOption[] = [
  { id: 'haiku', label: 'Haiku' },
  { id: 'sonnet', label: 'Sonnet' },
  { id: 'opus', label: 'Opus' },
]
const STANDARD_EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max']
const PI_EFFORTS: Effort[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']
const DEFAULT_TTL_MS = 5 * 60_000
const CLI_TIMEOUT_MS = 5_000

export function parsePiModels(stdout: string): ModelOption[] {
  const models: ModelOption[] = []
  for (const raw of stdout.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('provider ')) continue
    const cols = line.split(/\s+/)
    if (cols.length < 2) continue
    const [provider, model, , , thinking] = cols
    if (!provider || !model) continue
    models.push({
      id: `${provider}/${model}`,
      label: model,
      provider,
      ...(thinking === 'yes' || thinking === 'no' ? { thinking: thinking === 'yes' } : {}),
    })
  }
  return models
}

export function parseAgyModels(stdout: string): ModelOption[] {
  const models: ModelOption[] = []
  for (const raw of stdout.split('\n')) {
    const tab = raw.indexOf('\t')
    if (tab === -1) continue
    const id = raw.slice(0, tab).trim()
    const label = raw.slice(tab + 1).trim()
    if (id && label) models.push({ id, label })
  }
  return models
}

function runCli(bin: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { encoding: 'utf8', timeout: CLI_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
      if (err) reject(err)
      else resolve(stdout)
    })
  })
}

let cached: { at: number; value: HarnessInfo[] } | undefined

export async function listHarnesses(o: {
  exec?: (bin: string, args: string[]) => Promise<string>
  now?: () => number
  ttlMs?: number
  bypassCache?: boolean
} = {}): Promise<HarnessInfo[]> {
  const now = o.now ?? Date.now
  const ttlMs = o.ttlMs ?? DEFAULT_TTL_MS
  if (!o.bypassCache && cached && now() - cached.at < ttlMs) return cached.value

  const exec = o.exec ?? runCli
  const [agyModels, piModels, codexModels] = await Promise.all([
    exec('agy', ['models']).then(parseAgyModels).catch(() => [] as ModelOption[]),
    exec('pi', ['--list-models']).then(parsePiModels).catch(() => [] as ModelOption[]),
    exec('codex', ['debug', 'models']).then(parseCodexModels).catch(() => [] as ModelOption[]),
  ])

  const value: HarnessInfo[] = [
    { id: 'claude', label: 'Claude', efforts: STANDARD_EFFORTS, models: CLAUDE_MODELS },
    { id: 'agy', label: 'agy', efforts: STANDARD_EFFORTS, models: agyModels },
    { id: 'pi', label: 'pi', efforts: PI_EFFORTS, models: piModels },
    { id: 'codex', label: 'Codex (Herdr)', efforts: STANDARD_EFFORTS, models: codexModels },
  ]
  if (!o.bypassCache) cached = { at: now(), value }
  return value
}
