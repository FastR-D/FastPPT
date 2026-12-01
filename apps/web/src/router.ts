import { createRouter, createWebHistory } from 'vue-router'
import { computed, shallowRef } from 'vue'
import { productAPI, type ProjectAccess, type ProductUser } from './product/api'

const WorkspaceView = () => import('./views/WorkspaceView.vue')
const ProductView = () => import('./product/ProductView.vue')

export interface WorkspaceEntry {
  projectId: string
  user: ProductUser
  access: ProjectAccess
}

export const workspaceEntry = shallowRef<WorkspaceEntry>()
const pendingPath = shallowRef<string>()
export const workspacePending = computed(() => pendingPath.value !== undefined)

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: '/shared/:token', component: () => import('./product/SharedDeckView.vue') },
    { path: '/request-access/:projectId', component: () => import('./product/AccessRequestView.vue') },
    { path: '/', component: ProductView },
    { path: '/login', component: ProductView },
    { path: '/panel', component: ProductView },
    { path: '/workspace', name: 'workspace', component: WorkspaceView },
  ],
})

router.beforeEach(async to => {
  if (to.path !== '/workspace') return true
  const id = typeof to.query.project === 'string' ? to.query.project : ''
  if (!id) return '/panel'
  pendingPath.value = to.fullPath
  // Start the route code while the server authorizes access to project data.
  void WorkspaceView().catch(() => {})
  const [user, access] = await Promise.allSettled([
    productAPI<ProductUser>('/api/session'),
    productAPI<ProjectAccess>(`/api/projects/${encodeURIComponent(id)}/access`),
  ])
  if (pendingPath.value !== to.fullPath) return false
  if (user.status === 'rejected') return '/login?returnTo=' + encodeURIComponent(to.fullPath)
  if (access.status === 'rejected' || access.value.archived) return '/panel'
  if (!access.value.hasAccess) return `/request-access/${encodeURIComponent(id)}`
  workspaceEntry.value = { projectId: id, user: user.value, access: access.value }
  return true
})

router.afterEach((to, _from, failure) => {
  if (!failure || pendingPath.value === to.fullPath) pendingPath.value = undefined
})
router.onError((_error, to) => {
  if (pendingPath.value === to.fullPath) pendingPath.value = undefined
})
