<script setup lang="ts">
import {
  Alert,
  Badge,
  Box,
  Button,
  Field,
  Form,
  Footer,
  Header,
  Heading,
  Modal,
  ModalBody,
  Select,
  Text,
  TextField,
} from '@fastrd/ui-vue'
import { onMounted, ref } from 'vue'
import { Icon } from '../ui/index.js'
import { jsonRequest, productAPI } from '../../product/api'
import type { Share } from '../../product/api'
import '../../product/collaboration.css'
const props = defineProps<{ resourceUrl: string }>(),
  emit = defineEmits<{ close: []; changed: [] }>()
const permission = ref('read'),
  label = ref(''),
  days = ref('7'),
  link = ref(''),
  error = ref(''),
  busy = ref(false),
  shares = ref<Share[]>([])
async function load() {
  try {
    shares.value = await productAPI<Share[]>(`${props.resourceUrl}/shares`)
  } catch (e) {
    error.value = (e as Error).message
  }
}
async function create() {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    const value = await productAPI<{ url: string }>(
      `${props.resourceUrl}/shares`,
      jsonRequest('POST', {
        permission: permission.value,
        label: label.value,
        expiresAt:
          days.value === '0'
            ? null
            : new Date(
                Date.now() + Number(days.value) * 86400000,
              ).toISOString(),
      }),
    )
    link.value = value.url
    await load()
    emit('changed')
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}
async function revoke(id: string) {
  try {
    await productAPI(`${props.resourceUrl}/shares/${id}`, { method: 'DELETE' })
    await load()
    emit('changed')
  } catch (e) {
    error.value = (e as Error).message
  }
}
async function copy() {
  try {
    await navigator.clipboard.writeText(link.value)
  } catch {
    error.value = '请选中链接手动复制'
  }
}
onMounted(load)
</script>

<template>
  <Modal open label="分享项目" @close="emit('close')">
    <Form @submit.prevent="create">
      <Header><Heading as="h2">分享项目</Heading><Button variant="icon" aria-label="关闭" @click="emit('close')"><Icon name="close" /></Button></Header>
      <ModalBody class="collab-form">
        <Alert tone="info">持有链接的访客可查看项目文件。</Alert>
        <Field>标签<TextField v-model="label" maxlength="200" /></Field>
        <Field>权限<Select :value="permission" :options="[{ value: 'read', label: '只读' }, { value: 'comment', label: '查看并评论' }]" @change="permission = $event" /></Field>
        <Field>有效期<Select :value="days" :options="[{ value: '7', label: '7 天' }, { value: '30', label: '30 天' }, { value: '0', label: '长期有效' }]" @change="days = $event" /></Field>
        <Alert v-if="error" tone="danger">{{ error }}</Alert>
        <Box v-if="link" class="collab-actions">
          <TextField :model-value="link" readonly aria-label="分享链接" />
          <Button variant="secondary" @click="copy">复制链接</Button>
        </Box>
        <Box v-for="share in shares" :key="share.id" class="collab-row">
          <Box><Text>{{ share.label || '分享链接' }}</Text> <Badge>{{ share.permission === 'comment' ? '可评论' : '只读' }}</Badge></Box>
          <Badge :tone="share.revokedAt ? 'warning' : 'info'">{{ share.revokedAt ? '已撤销' : share.expiresAt ? new Date(share.expiresAt).toLocaleDateString() : '长期有效' }}</Badge>
          <Button v-if="!share.revokedAt" variant="quiet" @click="revoke(share.id)">撤销</Button>
        </Box>
      </ModalBody>
      <Footer>
        <Button variant="quiet" @click="emit('close')">完成</Button>
        <Button type="submit" variant="primary" :disabled="busy">创建分享链接</Button>
      </Footer>
    </Form>
  </Modal>
</template>
