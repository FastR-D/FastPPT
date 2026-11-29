export let telemetryIdentity = ""
export interface ProductUser {
  id: string
  name: string
  email: string
  role: 'user' | 'admin'
  enabled: boolean
  subject: string
}
export interface ProductProject extends ProjectAccess {
  teamId: string
  teamName: string
  visibility: 'private' | 'team'
  ownerId: string
  ownerName: string
  memberCount: number
  id: string
  name: string
  revision: number
  payload: Record<string, unknown>
  archived: boolean
  updatedAt: string
}
export const projectId = () =>
  new URL(location.href).searchParams.get('project') ?? ''
export function projectURL(path = '') {
  const id = projectId()
  if (!id) throw new Error('请从管理台打开项目')
  return `/api/projects/${encodeURIComponent(id)}${path}`
}
export async function productAPI<T = unknown>(
  path: string,
  init?: RequestInit,
): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  })
  const value: unknown = await response.json()
  if (response.status === 401) telemetryIdentity = ""
  if (!response.ok) {
    const message =
      typeof value === 'object' &&
      value !== null &&
      'error' in value &&
      typeof value.error === 'string'
        ? value.error
        : `请求失败 (${response.status})`
    throw new Error(message)
  }
  if (path === "/api/session" && value && typeof value === "object" && "id" in value) telemetryIdentity = String(value.id)
  if (path === "/api/logout") telemetryIdentity = ""
  return value as T
}
export const putRecord = async (
  kind: string,
  id: string,
  revision: number,
  data: unknown,
) =>
  productAPI<{ revision: number }>(
    projectURL(`/records/${kind}/${encodeURIComponent(id)}`),
    { method: 'PUT', body: JSON.stringify({ revision, data }) },
  )
export const records = async <T>(kind: string) =>
  productAPI<{ id: string; revision: number; data: T }[]>(
    projectURL(`/records/${kind}`),
  )

export type ProjectRole =
  'owner' | 'maintainer' | 'editor' | 'commenter' | 'viewer'
export interface ProjectAccess {
  archived?: boolean
  hasAccess: boolean
  projectId: string
  projectName: string
  myRole: ProjectRole | ''
  canRead: boolean
  canWrite: boolean
  canComment: boolean
  canInvite: boolean
  canManage: boolean
  canUseHarness: boolean
  canRequestAccess: boolean
}
export interface Team {
  id: string
  name: string
  slug: string
  myRole: 'owner' | 'admin' | 'member'
  memberCount: number
  projectCount: number
}
export interface Member {
  userId: string
  name: string
  email: string
  role: string
  inherited?: boolean
}
export interface Invitation {
  id: string
  email: string
  role: string
  message: string
  status: string
  expiresAt: string
}
export interface Share {
  id: string
  permission: 'read' | 'comment'
  label: string
  expiresAt: string | null
  revokedAt: string | null
}
export interface CommentThread {
  id: string
  shareId: string | null
  authorId: string | null
  guestName: string | null
  targetType: string
  targetRef: { path?: string; slideIndex?: number }
  status: 'open' | 'resolved'
  createdAt: string
  messages: {
    id: string
    authorId: string | null
    name: string
    body: string
    createdAt: string
  }[]
}
export interface AccessRequest {
  id: string
  userId: string
  name: string
  requestedRole: ProjectRole
  message: string
  status: string
}
export interface Checkpoint {
  id: string
  label: string
  note: string
  source: string
  summary: { fileCount: number }
  createdAt: string
}
export interface Peer {
  clientId: string
  userId: string
  name: string
  filePath: string
  slideIndex: number
  seenAt: string
}
export const roleLabel = (role: string) =>
  (
    ({
      owner: '所有者',
      maintainer: '维护者',
      editor: '编辑者',
      commenter: '评论者',
      viewer: '查看者',
      admin: '管理员',
      member: '成员',
    }) as Record<string, string>
  )[role] ?? role
export const projectRoles = ['maintainer', 'editor', 'commenter', 'viewer'].map(
  (value) => ({ value, label: roleLabel(value) }),
)
export const jsonRequest = (
  method: string,
  value: unknown = {},
): RequestInit => ({ method, body: JSON.stringify(value) })
