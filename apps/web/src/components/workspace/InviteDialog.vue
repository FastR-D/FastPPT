<script setup lang="ts">
import {
  Box,
  Button,
  Field,
  Form,
  Heading,
  Modal,
  Select,
  Text,
  TextArea,
  TextField,
} from '@fastrd/ui-vue'
import { ref } from 'vue'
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
async function submit() {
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
  <Modal open label="邀请协作者" @close="emit('close')"
  >
    <Form class="collab-dialog" @submit.prevent="submit"
    >
      <Heading as="h2">邀请协作者</Heading
      ><Field
      >
        受邀邮箱（留空允许持有链接的人加入）<TextField
          v-model="email"
          type="email" />
      </Field
      ><Field
      >
        角色<Select
          :value="role"
          :options="
            team
              ? allowAdmin
                ? [
                  { value: 'member', label: '成员' },
                  { value: 'admin', label: '管理员' },
                ]
                : [{ value: 'member', label: '成员' }]
              : projectRoles
          "
          @change="role = $event" />
      </Field
      ><Field>邀请附言<TextArea v-model="message" maxlength="4000" /></Field
      ><Text as="p">邀请链接 7 天内有效，仅可接受一次。</Text
      ><Text v-if="error" role="alert">{{ error }}</Text
      ><Box v-if="link"
      >
        <TextField :model-value="link" readonly aria-label="邀请链接" /><Button
          variant="secondary"
          @click="copy"
        >
          复制链接
        </Button
        >
      </Box
      ><Box class="collab-actions"
      >
        <Button variant="quiet" @click="emit('close')">关闭</Button
        ><Button type="submit" :disabled="busy" variant="primary"
        >
          生成邀请链接
        </Button
        >
      </Box
      >
    </Form
    >
  </Modal
  >
</template>
