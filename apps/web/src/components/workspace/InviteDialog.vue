<script setup lang="ts">
import {
  Alert,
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
  TextArea,
  TextField,
} from '@fastrd/ui-vue'
import { computed, ref } from 'vue'
import { Icon } from '../ui/index.js'
import { jsonRequest, productAPI, projectRoles } from '../../product/api'
import '../../product/collaboration.css'
const props = defineProps<{
  resourceUrl: string
  team: boolean
  allowAdmin: boolean
}>()
const emit = defineEmits<{ close: []; changed: [] }>()
const email = ref(''),
  role = ref(props.team ? 'member' : 'editor'),
  message = ref(''),
  link = ref(''),
  error = ref(''),
  busy = ref(false)
const roles = computed(() => props.team
  ? [{ value: 'member', label: '成员' }, ...(props.allowAdmin ? [{ value: 'admin', label: '管理员' }] : [])]
  : projectRoles)
async function submit() {
  if (busy.value || link.value) return
  busy.value = true
  error.value = ''
  try {
    const result = await productAPI<{ url: string }>(
      `${props.resourceUrl}/invitations`,
      jsonRequest('POST', {
        email: email.value,
        role: role.value,
        message: message.value,
      }),
    )
    link.value = result.url
    emit('changed')
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}
async function copy() {
  try {
    await navigator.clipboard.writeText(link.value)
  } catch {
    error.value = '请选中链接手动复制'
  }
}
</script>

<template>
  <Modal open :label="team ? '邀请团队成员' : '邀请协作者'" @close="emit('close')">
    <Form @submit.prevent="submit">
      <Header>
        <Heading as="h2">{{ team ? '邀请团队成员' : '邀请协作者' }}</Heading>
        <Button variant="icon" aria-label="关闭" @click="emit('close')"><Icon name="close" /></Button>
      </Header>
      <ModalBody class="collab-form">
        <template v-if="link">
          <Alert tone="success">邀请已创建，链接仅可使用一次，7 天后到期。</Alert>
          <Box class="collab-actions">
            <TextField :model-value="link" readonly aria-label="邀请链接" />
            <Button variant="secondary" @click="copy">复制链接</Button>
          </Box>
        </template>
        <template v-else>
          <Field>受邀邮箱（可选）<TextField v-model="email" type="email" maxlength="320" /></Field>
          <Field>角色<Select :value="role" :options="roles" @change="role = $event" /></Field>
          <Field>邀请附言<TextArea v-model="message" maxlength="4000" rows="2" /></Field>
          <Text>不填邮箱时，持有链接的人可加入。</Text>
        </template>
        <Alert v-if="error" tone="danger">{{ error }}</Alert>
      </ModalBody>
      <Footer>
        <Button variant="quiet" @click="emit('close')">{{ link ? '完成' : '取消' }}</Button>
        <Button v-if="!link" type="submit" :disabled="busy" variant="primary">生成邀请链接</Button>
      </Footer>
    </Form>
  </Modal>
</template>
