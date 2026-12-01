<script setup lang="ts">
import {
  Alert,
  Badge,
  Box,
  Button,
  EmptyState,
  Field,
  Form,
  Heading,
  Modal,
  SegmentedControl,
  Select,
  Text,
  TextArea,
  TextField,
} from '@fastrd/ui-vue'
import { computed, ref } from 'vue'
import { useCollaborationStore } from '../../stores/collaboration'
import {
  projectURL,
  projectRoles,
  roleLabel,
  productAPI,
  jsonRequest,
} from '../../product/api'
import InviteDialog from './InviteDialog.vue'
import ShareDialog from './ShareDialog.vue'
import '../../product/collaboration.css'
const store = useCollaborationStore(),
  tab = ref('discussion'),
  filter = ref('open'),
  target = ref('project'),
  body = ref(''),
  replies = ref<Record<string, string>>({}),
  label = ref(''),
  note = ref(''),
  restore = ref(''),
  inviteOpen = ref(false),
  shareOpen = ref(false),
  newLink = ref('')
const tabs = [
  { value: 'discussion', label: '讨论' },
  { value: 'external', label: '外部反馈' },
  { value: 'members', label: '成员' },
  { value: 'history', label: '历史' },
]
const invitationStatus: Record<string, string> = { pending: '待接受', expired: '已过期', accepted: '已接受', revoked: '已撤销' }
const threads = computed(() =>
  store.comments.filter(
    (t) =>
      (tab.value === 'external' ? Boolean(t.shareId) : !t.shareId) &&
      (filter.value === 'all' || t.status === filter.value),
  ),
)
async function post() {
  const targetRef =
    target.value === 'file'
      ? { path: store.activeFile }
      : target.value === 'slide'
        ? { path: store.activeFile, slideIndex: store.slideIndex }
        : {}
  if (
    await store.mutate('/comments', 'POST', {
      body: body.value,
      targetType: target.value,
      targetRef,
    })
  )
    body.value = ''
}
async function reply(id: string) {
  if (
    await store.mutate(`/comments/${id}/messages`, 'POST', {
      body: replies.value[id] ?? '',
    })
  )
    replies.value[id] = ''
}
async function checkpoint() {
  if (
    await store.mutate('/checkpoints', 'POST', {
      label: label.value,
      note: note.value,
    })
  ) {
    label.value = ''
    note.value = ''
  }
}
async function confirmRestore() {
  if (await store.mutate(`/checkpoints/${restore.value}/restore`, 'POST'))
    restore.value = ''
}
async function resend(id: string) {
  try {
    const result = await productAPI<{ url: string }>(
      `/api/invitations/${id}/resend`,
      jsonRequest('POST'),
    )
    newLink.value = result.url
    await store.refresh()
  } catch (e) {
    store.error = (e as Error).message
  }
}
async function revoke(id: string) {
  try {
    await productAPI(`/api/invitations/${id}`, { method: 'DELETE' })
    await store.refresh()
  } catch (e) {
    store.error = (e as Error).message
  }
}
</script>
<template>
  <Box class="collab-panel">
    <Alert v-if="store.error" tone="danger" class="collab-error">{{ store.error }}</Alert>
    <SegmentedControl label="协作面板" :options="tabs" :value="tab" @change="tab = $event" />
    <template v-if="tab === 'discussion' || tab === 'external'">
      <Select
        :value="filter"
        :options="[
          { value: 'open', label: '未解决' },
          { value: 'resolved', label: '已解决' },
          { value: 'all', label: '全部' },
        ]"
        aria-label="讨论筛选"
        @change="filter = $event"
      /><Form
        v-if="tab === 'discussion' && store.access?.canComment"
        class="collab-form"
        @submit.prevent="post"
      >
        <Field
        >
          讨论位置<Select
            :value="target"
            :options="[
              { value: 'project', label: '整个项目' },
              { value: 'file', label: '当前文件' },
              { value: 'slide', label: `当前幻灯片（${store.slideIndex}）` },
            ]"
            @change="target = $event" />
        </Field
        ><Text v-if="target !== 'project'" class="collab-muted">
          {{
            store.activeFile || '尚未选择文件'
          }}
        </Text
        ><TextArea
          v-model="body"
          aria-label="讨论内容"
          placeholder="提出问题或建议…"
          maxlength="20000"
        /><Button
          type="submit"
          variant="primary"
          :disabled="
            store.busy ||
              !body.trim() ||
              (target !== 'project' && !store.activeFile)
          "
        >
          发布讨论
        </Button
        >
      </Form
      >
      <Box v-for="thread in threads" :key="thread.id" class="collab-thread"
      >
        <Box class="collab-row"
        >
          <Text class="collab-muted"
          >
            {{
              thread.targetType === 'project'
                ? '整个项目'
                : thread.targetRef.path
            }}
            {{
              thread.targetType === 'slide'
                ? `第 ${thread.targetRef.slideIndex} 页`
                : ''
            }}
          </Text
          ><Badge :tone="thread.status === 'open' ? 'info' : 'success'">{{ thread.status === 'open' ? '未解决' : '已解决' }}</Badge>
          <Button
            v-if="store.access?.canComment"
            variant="quiet"
            :disabled="store.busy"
            @click="
              store.mutate(`/comments/${thread.id}`, 'PATCH', {
                status: thread.status === 'open' ? 'resolved' : 'open',
              })
            "
          >
            {{ thread.status === 'open' ? '解决' : '重新打开' }}
          </Button
          >
        </Box
        ><Box v-for="message in thread.messages" :key="message.id"
        >
          <Text as="strong">{{ message.name || '协作者' }}</Text
          ><Text as="p">{{ message.body }}</Text>
        </Box
        ><Form
          v-if="store.access?.canComment"
          class="collab-form"
          @submit.prevent="reply(thread.id)"
        >
          <TextArea
            v-model="replies[thread.id]"
            aria-label="回复内容"
            maxlength="20000"
          /><Button
            type="submit"
            variant="secondary"
            :disabled="store.busy || !replies[thread.id]?.trim()"
          >
            回复
          </Button
          >
        </Form
        >
      </Box
      ><EmptyState v-if="!threads.length" :title="tab === 'external' ? '暂无外部反馈' : '暂无讨论'" />
    </template>
    <template v-else-if="tab === 'members'"
    >
      <Heading as="h3">在线协作者（{{ store.peers.length }}）</Heading
      ><Box v-for="peer in store.peers" :key="peer.clientId" class="collab-row"
      >
        <Text>{{ peer.name }}</Text
        ><Text class="collab-muted"
        >
          {{ peer.filePath }} · 第 {{ peer.slideIndex }} 页
        </Text
        >
      </Box
      ><Box v-if="store.access?.canInvite" class="collab-actions"
      >
        <Button variant="primary" @click="inviteOpen = true">邀请成员</Button
        ><Button variant="secondary" @click="shareOpen = true"
        >
          分享
        </Button
        >
      </Box
      ><Heading as="h3">项目成员</Heading
      ><Box
        v-for="member in store.members"
        :key="member.userId"
        class="collab-row"
      >
        <Text
        >
          {{ member.name }} · {{ member.email }}
          <Text v-if="member.inherited">（团队继承）</Text>
        </Text
        ><Box class="collab-actions"
        >
          <Select
            v-if="
              store.access?.canInvite &&
                member.role !== 'owner' &&
                !member.inherited
            "
            :value="member.role"
            :options="projectRoles"
            aria-label="项目角色"
            :disabled="store.busy"
            @change="
              store.mutate(`/members/${member.userId}`, 'PATCH', {
                role: $event,
              })
            "
          /><Badge v-else>{{ roleLabel(member.role) }}</Badge
          ><Button
            v-if="
              store.access?.canInvite &&
                member.role !== 'owner' &&
                !member.inherited
            "
            variant="quiet"
            :disabled="store.busy"
            @click="store.mutate(`/members/${member.userId}`, 'DELETE')"
          >
            移除
          </Button
          >
        </Box
        >
      </Box
      ><template v-if="store.access?.canInvite"
      >
        <Heading as="h3">待处理申请</Heading
        ><Box
          v-for="request in store.requests.filter(
            (r) => r.status === 'pending',
          )"
          :key="request.id"
          class="collab-thread"
        >
          <Text
          >
            {{ request.name }} 申请成为{{
              roleLabel(request.requestedRole)
            }}
          </Text
          ><Text>{{ request.message }}</Text
          ><Box class="collab-actions"
          >
            <Button
              variant="primary"
              :disabled="store.busy"
              @click="
                store.mutate(
                  `/access-requests/${request.id}/decision`,
                  'POST',
                  { decision: 'approved' },
                )
              "
            >
              批准
            </Button
            ><Button
              variant="quiet"
              :disabled="store.busy"
              @click="
                store.mutate(
                  `/access-requests/${request.id}/decision`,
                  'POST',
                  { decision: 'rejected' },
                )
              "
            >
              拒绝
            </Button
            >
          </Box
          >
        </Box
        ><Heading as="h3">邀请记录</Heading
        ><TextField
          v-if="newLink"
          :model-value="newLink"
          readonly
          aria-label="重新生成的邀请链接"
        /><Box
          v-for="invitation in store.invitations"
          :key="invitation.id"
          class="collab-row"
        >
          <Text
          >
            {{ invitation.email || '链接邀请' }} ·
            {{ roleLabel(invitation.role) }}
          </Text
          ><Badge :tone="invitation.status === 'accepted' ? 'success' : 'info'">{{ invitationStatus[invitation.status] ?? invitation.status }}</Badge><Box
            v-if="['pending', 'expired'].includes(invitation.status)"
            class="collab-actions"
          >
            <Button variant="quiet" @click="resend(invitation.id)"
            >
              重新生成链接
            </Button
            ><Button variant="quiet" @click="revoke(invitation.id)"
            >
              撤销
            </Button
            >
          </Box
          >
        </Box
        >
      </template
      >
    </template
    >
    <template v-else
    >
      <Form
        v-if="store.canWrite"
        class="collab-form"
        @submit.prevent="checkpoint"
      >
        <Field
        >
          快照名称<TextField
            v-model="label"
            maxlength="200"
            placeholder="例如：评审前版本" />
        </Field
        ><Field>备注<TextArea v-model="note" maxlength="4000" /></Field
        ><Button
          type="submit"
          variant="primary"
          :disabled="store.busy || !label.trim()"
        >
          创建云端快照
        </Button
        >
      </Form
      ><Box
        v-for="item in store.checkpoints"
        :key="item.id"
        class="collab-thread"
      >
        <Heading as="h3">{{ item.label }}</Heading
        ><Text>{{ item.note }}</Text
        ><Text class="collab-muted"
        >
          {{ new Date(item.createdAt).toLocaleString() }} ·
          {{ item.summary.fileCount }} 个文件 ·
          {{
            item.source === 'pre_restore'
              ? '恢复前备份'
              : item.source === 'manual'
                ? '手动快照'
                : '自动快照'
          }}
        </Text
        ><Button
          v-if="store.canWrite"
          variant="secondary"
          :disabled="store.busy"
          @click="restore = item.id"
        >
          恢复此快照
        </Button
        >
      </Box
      ><EmptyState v-if="!store.checkpoints.length" title="暂无快照" />
    </template
    >
    <Modal :open="Boolean(restore)" label="恢复云端快照" @close="restore = ''"
    >
      <Box class="collab-dialog"
      >
        <Heading as="h2">恢复此快照？</Heading
        ><Text
        >
          当前项目文件将被替换。系统会先创建恢复前备份。请先保存或复制未保存的草稿。
        </Text
        ><Box class="collab-actions"
        >
          <Button variant="quiet" @click="restore = ''">取消</Button
          ><Button
            variant="primary"
            :disabled="store.busy"
            @click="confirmRestore"
          >
            确认恢复
          </Button
          >
        </Box
        >
      </Box
      >
    </Modal
    >
    <InviteDialog
      v-if="inviteOpen"
      :resource-url="projectURL()"
      :team="false"
      :allow-admin="false"
      @close="inviteOpen = false"
      @changed="store.refresh"
    /><ShareDialog
      v-if="shareOpen"
      :resource-url="projectURL()"
      @close="shareOpen = false"
      @changed="store.refresh"
    />
  </Box>
</template>
