<script setup lang="ts">
import ProductIcon from './ProductIcon.vue'
import { Alert, Box, Button, Field, Footer, Form, Header, Heading, Modal, ModalBody, Select, TextField } from '@fastrd/ui-vue'
import { computed, ref } from 'vue'
import { productAPI, jsonRequest } from './api'
import type { ProductProject, Team } from './api'
import InviteDialog from '../components/workspace/InviteDialog.vue'
import ShareDialog from '../components/workspace/ShareDialog.vue'
import './collaboration.css'
const props = defineProps<{ project: ProductProject; teams: Team[] }>(),
  emit = defineEmits<{ close: []; changed: [] }>()
const name = ref(props.project.name),
  team = ref(props.project.teamId),
  visibility = ref(props.project.visibility),
  deleting = ref(false),
  invite = ref(false),
  share = ref(false),
  error = ref(''),
  busy = ref(false)
const teamOptions = computed(() => [
  { value: '', label: '个人项目' },
  ...props.teams
    .filter((t) => t.myRole !== 'member')
    .map((t) => ({ value: t.id, label: t.name })),
])
async function save(mode: 'rename' | 'transfer' | 'archive' | 'delete') {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    const url = `/api/projects/${props.project.id}`
    if (mode === 'delete') {
      await productAPI(url, { method: 'DELETE' })
    } else if (mode === 'transfer') {
      await productAPI(
        `${url}/transfer`,
        jsonRequest('POST', {
          teamId: team.value,
          visibility: visibility.value,
        }),
      )
    } else {
      const current = await productAPI<ProductProject>(url)
      await productAPI(
        url,
        jsonRequest('PUT', {
          name: mode === 'rename' ? name.value.trim() : current.name,
          revision: current.revision,
          payload: current.payload,
          archived:
            mode === 'archive' ? !current.archived : current.archived,
          visibility: current.visibility,
        }),
      )
    }
    emit('changed')
    emit('close')
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <Modal :open="Boolean(project) && !share && !invite" label="管理项目" size="md" @close="emit('close')">
    <Header>
      <Heading as="h2">{{ project?.name }}</Heading>
      <Button variant="icon" aria-label="关闭" @click="emit('close')"><ProductIcon name="close" /></Button>
    </Header>
    <ModalBody v-if="project" class="project-action-body">
      <Alert v-if="error" tone="danger">{{ error }}</Alert>
      <Form v-if="project.canWrite" class="project-action-section" @submit.prevent="save('rename')">
        <Field>项目名称<TextField v-model="name" maxlength="200" /></Field>
        <Button type="submit" variant="secondary" :disabled="busy || !name.trim() || name.trim() === project.name">保存名称</Button>
      </Form>
      <Form v-if="project.canManage" class="project-action-section" @submit.prevent="save('transfer')">
        <Heading as="h3">归属与可见性</Heading>
        <Field>归属<Select :value="team" :options="teamOptions" @change="team = $event" /></Field>
        <Field v-if="team">可见性<Select :value="visibility" :options="[{ value: 'private', label: '仅项目成员' }, { value: 'team', label: '团队成员可查看' }]" @change="visibility = $event as 'private' | 'team'" /></Field>
        <Button type="submit" variant="secondary" :disabled="busy">保存归属与可见性</Button>
      </Form>
      <Box v-if="project.canInvite" class="project-action-section">
        <Heading as="h3">协作</Heading>
        <Box class="project-action-buttons">
          <Button variant="secondary" @click="invite = true">邀请协作者</Button>
          <Button variant="quiet" @click="share = true">分享链接</Button>
        </Box>
      </Box>
      <Box v-if="project.canManage" class="project-action-section">
        <Heading as="h3">危险操作</Heading>
        <Box class="project-action-buttons">
          <Button variant="secondary" :disabled="busy" @click="save('archive')">{{ project.archived ? '恢复项目' : '归档项目' }}</Button>
          <Button variant="danger" :aria-expanded="deleting" :disabled="busy" @click="deleting = !deleting">删除项目…</Button>
        </Box>
        <Alert v-if="deleting" tone="warning">永久删除项目后，其文件、讨论与历史快照也将被删除。</Alert>
        <Button v-if="deleting" variant="danger" :disabled="busy" @click="save('delete')">确认永久删除</Button>
      </Box>
    </ModalBody>
    <Footer><Button variant="primary" @click="emit('close')">完成</Button></Footer>
  </Modal>
  <InviteDialog v-if="invite" :resource-url="'/api/projects/' + project.id" :team="false" :allow-admin="false" @close="invite = false" />
  <ShareDialog v-if="share" :resource-url="'/api/projects/' + project.id" @close="share = false" />
</template>

<style scoped>
.project-action-body, .project-action-section { display:grid; gap:10px; }
.project-action-section > h3 { margin:0; font-size:14px; }
.project-action-section + .project-action-section { border-top:1px solid var(--fastui-border); padding-top:12px; }
.project-action-section > button { justify-self:start; }
.project-action-buttons { display:flex; flex-wrap:wrap; gap:8px; }
</style>
