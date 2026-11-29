<script setup lang="ts">
import {
  Box,
  Button,
  Field,
  Form,
  Heading,
  Modal,
  Nav,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Text,
  TextField,
} from '@fastrd/ui-vue'
import { onMounted, ref } from 'vue'
import { productAPI, jsonRequest, roleLabel } from './api'
import type { Team, Member, Invitation } from './api'
import InviteDialog from '../components/workspace/InviteDialog.vue'
import './collaboration.css'
const emit = defineEmits<{ changed: [] }>()
const teams = ref<Team[]>([]),
  members = ref<Member[]>([]),
  invitations = ref<Invitation[]>([]),
  selected = ref<Team>(),
  inviting = ref<Team>(),
  creating = ref(false),
  name = ref(''),
  error = ref(''),
  busy = ref(false),
  tab = ref('members'),
  link = ref(''),
  deleteOpen = ref(false)
async function load() {
  try {
    teams.value = await productAPI<Team[]>('/api/teams')
  } catch (e) {
    error.value = (e as Error).message
  }
}
async function work(task: () => Promise<void>) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await task()
    emit('changed')
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}
async function create() {
  await work(async () => {
    await productAPI('/api/teams', jsonRequest('POST', { name: name.value }))
    creating.value = false
    name.value = ''
    await load()
  })
}
async function manage(team: Team) {
  selected.value = team
  name.value = team.name
  tab.value = 'members'
  await reload()
}
async function reload() {
  if (!selected.value) return
  try {
    members.value = await productAPI<Member[]>(
      `/api/teams/${selected.value.id}/members`,
    )
    invitations.value = await productAPI<Invitation[]>(
      `/api/teams/${selected.value.id}/invitations`,
    )
  } catch (e) {
    error.value = (e as Error).message
  }
}
async function member(userId: string, role?: string) {
  await work(async () => {
    await productAPI(
      `/api/teams/${selected.value!.id}/members/${userId}`,
      role ? jsonRequest('PATCH', { role }) : { method: 'DELETE' },
    )
    await reload()
    await load()
  })
}
async function invitation(id: string, resend: boolean) {
  await work(async () => {
    const result = await productAPI<{ url?: string }>(
      `/api/invitations/${id}${resend ? '/resend' : ''}`,
      resend ? jsonRequest('POST') : { method: 'DELETE' },
    )
    link.value = result.url ?? ''
    await reload()
  })
}
async function rename() {
  await work(async () => {
    await productAPI(
      `/api/teams/${selected.value!.id}`,
      jsonRequest('PATCH', { name: name.value }),
    )
    await load()
  })
}
async function removeTeam() {
  await work(async () => {
    await productAPI(`/api/teams/${selected.value!.id}`, { method: 'DELETE' })
    selected.value = undefined
    deleteOpen.value = false
    await load()
  })
}
function openCreate(){creating.value=true;name.value=''}
onMounted(load)
</script>
<template>
  <Box>
    <Box class="collab-row"
    >
      <Heading as="h2">团队与协作</Heading
      ><Button
        variant="primary"
        @click="openCreate"
      >
        创建团队
      </Button
      >
    </Box
    ><Text v-if="error" role="alert" class="collab-error">{{ error }}</Text
    ><Table
    >
      <TableHead
      >
        <TableRow
        >
          <TableHeader>团队名称</TableHeader><TableHeader>人数</TableHeader
          ><TableHeader>关联项目</TableHeader><TableHeader>我的角色</TableHeader
          ><TableHeader>操作</TableHeader>
        </TableRow
        >
      </TableHead
      ><TableBody
      >
        <TableRow v-for="team in teams" :key="team.id"
        >
          <TableCell>{{ team.name }}</TableCell
          ><TableCell>{{ team.memberCount }}</TableCell
          ><TableCell>{{ team.projectCount }}</TableCell
          ><TableCell>{{ roleLabel(team.myRole) }}</TableCell
          ><TableCell
          >
            <Box v-if="team.myRole !== 'member'" class="collab-actions"
            >
              <Button variant="quiet" @click="inviting = team">邀请</Button
              ><Button variant="quiet" @click="manage(team)">管理</Button>
            </Box
            >
          </TableCell
          >
        </TableRow
        >
      </TableBody
      >
    </Table
    ><Text v-if="!teams.length" as="p"
    >
      暂无团队。创建团队后，可一起管理演示项目。
    </Text
    >
    <Modal :open="creating" label="创建团队" @close="creating = false"
    >
      <Form class="collab-dialog" @submit.prevent="create"
      >
        <Heading as="h2">创建团队</Heading
        ><Field>团队名称<TextField v-model="name" maxlength="200" /></Field
        ><Text v-if="error" role="alert">{{ error }}</Text
        ><Button
          type="submit"
          variant="primary"
          :disabled="busy || !name.trim()"
        >
          创建
        </Button
        >
      </Form
      >
    </Modal
    >
    <Modal
      :open="Boolean(selected)"
      label="管理团队"
      @close="selected = undefined"
    >
      <Box v-if="selected" class="collab-dialog"
      >
        <Heading as="h2">管理 {{ selected.name }}</Heading
        ><Text v-if="error" role="alert">{{ error }}</Text
        ><Form class="collab-row" @submit.prevent="rename"
        >
          <TextField v-model="name" aria-label="团队名称" /><Button
            type="submit"
            variant="secondary"
            :disabled="busy"
          >
            重命名
          </Button
          >
        </Form
        ><Nav class="collab-tabs"
        >
          <Button variant="secondary" @click="tab = 'members'">成员</Button
          ><Button variant="secondary" @click="tab = 'invitations'"
          >
            邀请记录
          </Button
          >
        </Nav
        ><template v-if="tab === 'members'"
        >
          <Box v-for="item in members" :key="item.userId" class="collab-row"
          >
            <Text>{{ item.name }} · {{ item.email }}</Text
            ><Box
              v-if="
                item.role !== 'owner' &&
                  (selected.myRole === 'owner' || item.role === 'member')
              "
              class="collab-actions"
            >
              <Select
                :value="item.role"
                :options="
                  selected.myRole === 'owner'
                    ? [
                      { value: 'admin', label: '管理员' },
                      { value: 'member', label: '成员' },
                    ]
                    : [{ value: 'member', label: '成员' }]
                "
                :disabled="busy"
                aria-label="团队角色"
                @change="member(item.userId, $event)"
              /><Button
                variant="quiet"
                :disabled="busy"
                @click="member(item.userId)"
              >
                移除
              </Button
              >
            </Box
            ><Text v-else>{{ roleLabel(item.role) }}</Text>
          </Box
          >
        </template
        ><template v-else
        >
          <TextField
            v-if="link"
            :model-value="link"
            readonly
            aria-label="新的邀请链接"
          /><Box v-for="item in invitations" :key="item.id" class="collab-row"
          >
            <Text
            >
              {{ item.email || '链接邀请' }} · {{ roleLabel(item.role) }} ·
              {{ item.status }}
            </Text
            ><Box
              v-if="['pending', 'expired'].includes(item.status)"
              class="collab-actions"
            >
              <Button
                variant="quiet"
                :disabled="busy"
                @click="invitation(item.id, true)"
              >
                重新生成
              </Button
              ><Button
                variant="quiet"
                :disabled="busy"
                @click="invitation(item.id, false)"
              >
                撤销
              </Button
              >
            </Box
            >
          </Box
          >
        </template
        ><Button
          v-if="selected.myRole === 'owner'"
          variant="quiet"
          @click="deleteOpen = true"
        >
          删除团队
        </Button
        >
      </Box
      >
    </Modal
    >
    <Modal :open="deleteOpen" label="删除团队" @close="deleteOpen = false"
    >
      <Box class="collab-dialog"
      >
        <Heading as="h2">删除团队？</Heading
        ><Text>团队成员与邀请将移除，项目将转为其所有者的私人项目。</Text
        ><Button variant="primary" :disabled="busy" @click="removeTeam"
        >
          确认删除
        </Button
        >
      </Box
      >
    </Modal
    >
    <InviteDialog
      v-if="inviting"
      :resource-url="`/api/teams/${inviting.id}`"
      team
      :allow-admin="inviting.myRole === 'owner'"
      @close="inviting = undefined"
      @changed="load"
    />
  </Box>
</template>
