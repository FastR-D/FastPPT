import { shallowRef } from 'vue'
import type { ProjectAccess } from './api'

// Shared by API and editors so a live role change immediately affects every mutation.
export const currentProjectAccess = shallowRef<ProjectAccess>()
export function allowsWorkspaceRequest(method: string, path: string): boolean {
  const access = currentProjectAccess.value
  if (!access) return true // The route guard/backend still authorize requests during initialization.
  if (method === 'GET' || method === 'HEAD') return access.canRead
  if (
    method === 'POST' &&
    /^\/api\/v1\/decks\/[^/]+\/(preview\/(start|stop|restart)|validate)$/.test(
      path,
    )
  )
    return access.canRead
  if (/^\/api\/v1\/(sessions|approvals|harnesses)/.test(path))
    return access.canUseHarness
  return access.canWrite
}
