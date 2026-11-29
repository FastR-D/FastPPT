import { afterEach, describe, expect, it } from 'vitest'
import {
  allowsWorkspaceRequest,
  currentProjectAccess,
} from '../../src/product/permissions'
import type { ProjectAccess } from '../../src/product/api'
const viewer: ProjectAccess = {
  hasAccess: true,
  projectId: 'p',
  projectName: 'Deck',
  myRole: 'viewer',
  canRead: true,
  canWrite: false,
  canComment: false,
  canInvite: false,
  canManage: false,
  canUseHarness: false,
  canRequestAccess: false,
}
afterEach(() => {
  currentProjectAccess.value = undefined
})
describe('cloud workspace permissions', () => {
  it('allows read and preview but rejects every editing surface for viewers', () => {
    currentProjectAccess.value = viewer
    expect(allowsWorkspaceRequest('GET', '/api/v1/workspace/files')).toBe(true)
    expect(
      allowsWorkspaceRequest('POST', '/api/v1/decks/demo/preview/start'),
    ).toBe(true)
    expect(allowsWorkspaceRequest('POST', '/api/v1/decks/demo/validate')).toBe(
      true,
    )
    for (const path of [
      '/api/v1/workspace/files/content',
      '/api/v1/decks/demo/notes',
      '/api/v1/decks/demo/animations',
      '/api/v1/sessions',
      '/api/v1/approvals/a/resolve',
      '/api/v1/workspace/assets/images',
      '/api/v1/decks/demo/identities',
    ])
      expect(allowsWorkspaceRequest('POST', path)).toBe(false)
  })
  it('applies live revocation to subsequent requests', () => {
    currentProjectAccess.value = {
      ...viewer,
      myRole: 'editor',
      canWrite: true,
      canUseHarness: true,
    }
    expect(
      allowsWorkspaceRequest('PUT', '/api/v1/workspace/files/content'),
    ).toBe(true)
    currentProjectAccess.value = {
      ...viewer,
      myRole: 'commenter',
      canComment: true,
    }
    expect(
      allowsWorkspaceRequest('PUT', '/api/v1/workspace/files/content'),
    ).toBe(false)
    expect(
      allowsWorkspaceRequest('POST', '/api/v1/sessions/codex/session/messages'),
    ).toBe(false)
  })
})
