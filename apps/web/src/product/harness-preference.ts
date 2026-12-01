import { shallowRef } from 'vue'

export type HarnessSource = 'cloud' | 'local'
export type HarnessProvider = 'codex' | 'claude'
export type HarnessPreference = { source: HarnessSource; provider?: HarnessProvider; profileId?: string; effort?: string }
export type HarnessOption = {
  id: string; name: string; provider: HarnessProvider; model: string; policy: string
  reasoningEffort?: string; allowedReasoningEfforts?: string[]
}

function load(): HarnessPreference {
  try {
    const saved = JSON.parse(localStorage.getItem('fastppt.harness.execution') ?? 'null') as HarnessPreference | null
    if (saved?.source === 'cloud' || saved?.source === 'local') return saved
  } catch { /* A browser can disable persistent storage. */ }
  return { source: 'cloud' }
}

export const harnessPreference = shallowRef(load())

export function saveHarnessPreference(value: HarnessPreference) {
  harnessPreference.value = value
  try { localStorage.setItem('fastppt.harness.execution', JSON.stringify(value)) } catch { /* Keep the current tab usable. */ }
}

export function harnessHeaders(preference = harnessPreference.value): Record<string, string> {
  const headers: Record<string, string> = { 'X-FastRD-Harness-Source': preference.source }
  if (preference.provider) headers['X-FastRD-Harness-Provider'] = preference.provider
  if (preference.profileId) headers['X-FastRD-Harness-Profile'] = preference.profileId
  if (preference.effort) headers['X-FastRD-Harness-Effort'] = preference.effort
  return headers
}
