import { currentProjectAccess } from '../product/permissions'
import { defineStore } from 'pinia'
import { computed, ref } from 'vue'
import { useEventStream } from '../api/useEventStream'
import { productAPI, projectURL, jsonRequest } from '../product/api'
import type {
  ProjectAccess,
  ProductProject,
  ProductUser,
  Peer,
  CommentThread,
  Member,
  Invitation,
  Share,
  AccessRequest,
  Checkpoint,
} from '../product/api'

export const useCollaborationStore = defineStore('collaboration', () => {
  const access = currentProjectAccess,
    project = ref<ProductProject>(),
    user = ref<ProductUser>()
  const peers = ref<Peer[]>([]),
    comments = ref<CommentThread[]>([]),
    members = ref<Member[]>([]),
    invitations = ref<Invitation[]>([]),
    shares = ref<Share[]>([]),
    requests = ref<AccessRequest[]>([]),
    checkpoints = ref<Checkpoint[]>([])
  const error = ref(''),
    busy = ref(false),
    activeFile = ref(''),
    slideIndex = ref(1)
  const canWrite = computed(() => access.value?.canWrite === true),
    canUseHarness = computed(() => access.value?.canUseHarness === true)
  const clientId = crypto.randomUUID()
  let timer: ReturnType<typeof setInterval> | undefined
  let stopped = true,
    loading: Promise<void> | undefined
  async function refresh(initialAccess?: ProjectAccess) {
    if (loading) return loading
    loading = (async () => {
      try {
        access.value = initialAccess ?? await productAPI<ProjectAccess>(projectURL('/access'))
        if (!access.value.hasAccess) {
          location.assign(
            `/request-access/${encodeURIComponent(access.value.projectId)}`,
          )
          return
        }
        const [p, c, m, h, online] = await Promise.all([
          productAPI<ProductProject>(projectURL()),
          productAPI<CommentThread[]>(projectURL('/comments')),
          productAPI<Member[]>(projectURL('/members')),
          productAPI<Checkpoint[]>(projectURL('/checkpoints')),
          productAPI<Peer[]>(projectURL('/collaboration/presence')),
        ])
        project.value = p
        comments.value = c
        members.value = m
        checkpoints.value = h
        peers.value = online
        if (access.value.canInvite) {
          const [i, s, q] = await Promise.all([
            productAPI<Invitation[]>(projectURL('/invitations')),
            productAPI<Share[]>(projectURL('/shares')),
            productAPI<AccessRequest[]>(projectURL('/access-requests')),
          ])
          invitations.value = i
          shares.value = s
          requests.value = q
        } else {
          invitations.value = []
          shares.value = []
          requests.value = []
        }
        error.value = ''
      } catch (e) {
        access.value = undefined
        error.value = e instanceof Error ? e.message : '协作加载失败'
      }
    })().finally(() => {
      loading = undefined
    })
    return loading
  }
  async function heartbeat() {
    if (stopped) return
    try {
      peers.value = await productAPI<Peer[]>(
        projectURL('/collaboration/presence'),
        jsonRequest('POST', {
          clientId,
          filePath: activeFile.value,
          slideIndex: slideIndex.value,
        }),
      )
    } catch (e) {
      error.value = e instanceof Error ? e.message : '在线状态同步失败'
    }
  }
  const stream = useEventStream({
    topics: ['presence', 'comment', 'checkpoint', 'project', 'workspace'],
    onEvent: (event) => {
      if (event.topic === 'presence') {
        void productAPI<Peer[]>(projectURL('/collaboration/presence'))
          .then((value) => {
            peers.value = value
          })
          .catch(() => {
            error.value = '在线状态同步失败'
          })
      } else {
        void refresh()
      }
    },
    onResync: () => refresh(),
  })
  async function start(entry?: { user: ProductUser; access: ProjectAccess }) {
    stopped = false
    try {
      user.value = entry?.user ?? await productAPI<ProductUser>('/api/session')
      await refresh(entry?.access)
      if (stopped) return
      stream.connect()
      await heartbeat()
      timer = setInterval(() => {
        void refresh().then(heartbeat)
      }, 15000)
    } catch (e) {
      error.value = e instanceof Error ? e.message : '账户读取失败'
    }
  }
  function stop() {
    stopped = true
    if (timer) clearInterval(timer)
    timer = undefined
    stream.disconnect()
    void productAPI(projectURL(`/collaboration/presence/${clientId}`), {
      method: 'DELETE',
      keepalive: true,
    }).catch(() => undefined)
  }
  async function mutate(path: string, method: string, data: unknown = {}) {
    if (busy.value) return false
    busy.value = true
    error.value = ''
    try {
      await productAPI(projectURL(path), jsonRequest(method, data))
      await refresh()
      return true
    } catch (e) {
      error.value = e instanceof Error ? e.message : '操作失败'
      return false
    } finally {
      busy.value = false
    }
  }
  return {
    access,
    project,
    user,
    peers,
    comments,
    members,
    invitations,
    shares,
    requests,
    checkpoints,
    error,
    busy,
    activeFile,
    slideIndex,
    canWrite,
    canUseHarness,
    refresh: () => refresh(),
    start,
    stop,
    mutate,
    connectionStatus: stream.status,
  }
})
