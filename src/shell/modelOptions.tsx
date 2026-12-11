// A harness's models as the options of a select, shared by Preflight and the Inspector so a model always reads the same way.
import type { ModelOption } from '../api-types.ts'

/** A harness's models as options, grouped by provider when it names one (pi does). */
export const modelOptions = (models: ModelOption[]) => {
  const option = (m: ModelOption) => <option key={m.id} value={m.id}>{m.label}</option>
  if (!models.some((m) => m.provider)) return models.map(option)
  const byProvider = new Map<string, ModelOption[]>()
  for (const m of models) byProvider.set(m.provider ?? '', [...(byProvider.get(m.provider ?? '') ?? []), m])
  return [...byProvider].map(([provider, list]) => (provider
    ? <optgroup key={provider} label={provider}>{list.map(option)}</optgroup>
    : list.map(option)))
}
