<script setup lang="ts">
import ProductIcon from './ProductIcon.vue'
import {
  Alert, Avatar, Badge, Box, Button, EmptyState, Field, Footer, Form, Header, Heading, Modal, ModalBody, SegmentedControl, Select, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Text, TextField,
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
const statusLabel: Record<string, string> = { pending:'待接受', accepted:'已接受', revoked:'已撤销', expired:'已过期' }
const tabs = [{ value: 'members', label: '成员' }, { value: 'invitations', label: '邀请记录' }]
</script>

<template>
  <Box>
    <Header class="product-toolbar">
      <Button variant="primary" @click="openCreate"><ProductIcon name="plus" :size="16" />创建团队</Button>
    </Header>
    <Alert v-if="error && !creating && !selected" tone="danger" class="product-error">{{ error }}</Alert>
    <Box v-if="teams.length" class="fastui-table-scroll product-table-wrap">
      <Table>
        <TableHead><TableRow><TableHeader>团队名称</TableHeader><TableHeader>人数</TableHeader><TableHeader>关联项目</TableHeader><TableHeader>我的角色</TableHeader><TableHeader>操作</TableHeader></TableRow></TableHead>
        <TableBody>
          <TableRow v-for="team in teams" :key="team.id">
            <TableCell>{{ team.name }}</TableCell>
            <TableCell>{{ team.memberCount }}</TableCell>
            <TableCell>{{ team.projectCount }}</TableCell>
            <TableCell><Badge>{{ roleLabel(team.myRole) }}</Badge></TableCell>
            <TableCell class="product-row-actions">
              <template v-if="team.myRole !== 'member'">
                <Button variant="quiet" size="sm" @click="inviting = team">邀请</Button>
                <Button variant="secondary" size="sm" @click="manage(team)">管理</Button>
              </template>
            </TableCell>
          </TableRow>
        </TableBody>
      </Table>
    </Box>
    <EmptyState v-else title="暂无团队" />
  </Box>
  <Modal :open="creating" label="创建团队" @close="creating = false">
    <Form @submit.prevent="create">
      <Header><Heading as="h2">创建团队</Heading><Button variant="icon" aria-label="关闭" @click="creating = false"><ProductIcon name="close" /></Button></Header>
      <ModalBody class="collab-form">
        <Field>团队名称<TextField v-model="name" maxlength="100" /></Field>
        <Alert v-if="error" tone="danger">{{ error }}</Alert>
      </ModalBody>
      <Footer><Button variant="quiet" @click="creating = false">取消</Button><Button type="submit" variant="primary" :disabled="busy || !name.trim()">创建团队</Button></Footer>
    </Form>
  </Modal>
  <Modal :open="Boolean(selected)" label="管理团队" size="lg" @close="selected = undefined">
    <Header><Heading as="h2">{{ selected?.name }}</Heading><Button variant="icon" aria-label="关闭" @click="selected = undefined"><ProductIcon name="close" /></Button></Header>
    <ModalBody v-if="selected" class="collab-form">
      <Alert v-if="error" tone="danger">{{ error }}</Alert>
      <Form class="team-rename" @submit.prevent="rename">
        <Field>团队名称<TextField v-model="name" maxlength="100" /></Field>
        <Button type="submit" variant="secondary" :disabled="busy || !name.trim()">重命名</Button>
      </Form>
      <SegmentedControl label="团队管理" :options="tabs" :value="tab" @change="tab = $event as 'members' | 'invitations'" />
      <template v-if="tab === 'members'">
        <EmptyState v-if="!members.length" title="暂无成员" />
        <Box v-for="item in members" :key="item.userId" class="team-member">
          <Avatar :name="item.name || item.email || '成员'" size="sm" />
          <Box class="team-member-identity"><Text as="strong">{{ item.name }}</Text><Text>{{ item.email }}</Text></Box>
          <Box v-if="item.role !== 'owner' && (selected.myRole === 'owner' || item.role === 'member')" class="team-actions">
            <Select :value="item.role" :options="selected.myRole === 'owner' ? [{ value: 'admin', label: '管理员' }, { value: 'member', label: '成员' }] : [{ value: 'member', label: '成员' }]" :disabled="busy" :aria-label="'团队角色 ' + item.name" @change="member(item.userId, $event)" />
            <Button variant="quiet" :disabled="busy" @click="member(item.userId)">移除成员</Button>
          </Box>
          <Badge v-else>{{ roleLabel(item.role) }}</Badge>
        </Box>
      </template>
      <template v-else>
        <TextField v-if="link" :model-value="link" readonly aria-label="新的邀请链接" />
        <EmptyState v-if="!invitations.length" title="暂无邀请记录" />
        <Box v-for="item in invitations" :key="item.id" class="team-member">
          <Box class="team-member-identity"><Text as="strong">{{ item.email || '链接邀请' }}</Text><Text>{{ roleLabel(item.role) }}</Text></Box>
          <Badge :tone="item.status === 'accepted' ? 'success' : item.status === 'pending' ? 'info' : 'warning'">{{ statusLabel[item.status] ?? item.status }}</Badge>
          <Box v-if="['pending', 'expired'].includes(item.status)" class="team-actions">
            <Button variant="quiet" size="sm" :disabled="busy" @click="invitation(item.id, true)">重新生成</Button>
            <Button variant="quiet" size="sm" :disabled="busy" @click="invitation(item.id, false)">撤销</Button>
          </Box>
        </Box>
      </template>
      <Box v-if="selected.myRole === 'owner'" class="team-danger">
        <Heading as="h3">危险操作</Heading>
        <Button variant="danger" @click="deleteOpen = true">删除团队</Button>
      </Box>
    </ModalBody>
    <Footer><Button variant="primary" @click="selected = undefined">完成</Button></Footer>
  </Modal>
  <Modal :open="deleteOpen" label="删除团队" @close="deleteOpen = false">
    <Header><Heading as="h2">删除团队？</Heading></Header>
    <ModalBody><Text>团队成员与邀请将移除，项目将转为其所有者的私人项目。</Text></ModalBody>
    <Footer><Button variant="quiet" @click="deleteOpen = false">取消</Button><Button variant="danger" :disabled="busy" @click="removeTeam">确认删除</Button></Footer>
  </Modal>
  <InviteDialog v-if="inviting" :resource-url="'/api/teams/' + inviting.id" team :allow-admin="inviting.myRole === 'owner'" @close="inviting = undefined" @changed="load" />
</template>

<style scoped>
.team-rename { display:flex; align-items:end; flex-wrap:wrap; gap:10px; }
.team-rename > :first-child { flex:1 1 220px; }
.team-member { display:flex; align-items:center; gap:10px; padding-block:6px; min-width:0; border-bottom:1px solid var(--fastui-border); }
.team-member-identity { flex:1; min-width:0; display:grid; overflow-wrap:anywhere; }
.team-member-identity > :last-child { color:var(--fastui-muted); font-size:12px; }
.team-actions { display:flex; align-items:center; flex-wrap:wrap; gap:6px; }
.team-danger { display:grid; justify-items:start; gap:8px; border-top:1px solid var(--fastui-border); padding-top:12px; }
.team-danger h3 { margin:0; }
</style>
