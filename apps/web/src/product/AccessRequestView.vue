<script setup lang="ts">
import {
  Box,
  Button,
  Field,
  Form,
  Heading,
  Link,
  Main,
  Select,
  Text,
  TextArea,
} from '@fastrd/ui-vue'
import { onMounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { productAPI, jsonRequest, projectRoles } from './api'
import type { ProjectAccess } from './api'
import './collaboration.css'
const route = useRoute(),
  id = String(route.params.projectId),
  access = ref<ProjectAccess>(),
  role = ref('viewer'),
  message = ref(''),
  error = ref(''),
  sent = ref(false),
  busy = ref(false),
  needsLogin = ref(false)
const loginURL =
  '/api/auth/fastcas/login?returnTo=' +
  encodeURIComponent(`/request-access/${id}`)
onMounted(async () => {
  try {
    await productAPI('/api/session')
  } catch {
    needsLogin.value = true
    return
  }
  try {
    access.value = await productAPI<ProjectAccess>(
      `/api/projects/${encodeURIComponent(id)}/access`,
    )
    if (access.value.hasAccess)
      location.replace(`/workspace?project=${encodeURIComponent(id)}`)
  } catch (e) {
    error.value = (e as Error).message
  }
})
async function submit() {
  busy.value = true
  error.value = ''
  try {
    await productAPI(
      `/api/projects/${encodeURIComponent(id)}/access-requests`,
      jsonRequest('POST', {
        requestedRole: role.value,
        message: message.value,
      }),
    )
    sent.value = true
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <Main class="collab-public"
  >
    <Link href="/panel">返回项目面板</Link
    ><Box class="collab-dialog"
    >
      <Heading as="h1">申请项目访问权限</Heading
      ><Text v-if="error" role="alert">{{ error }}</Text
      ><Link v-if="needsLogin" :href="loginURL">通过 FastCAS 登录后申请</Link
      ><template v-else-if="access"
      >
        <Heading as="h2">{{ access.projectName }}</Heading
        ><Text v-if="sent" role="status"
        >
          申请已提交，请等待项目管理员审批。
        </Text
        ><Form
          v-else-if="access.canRequestAccess"
          class="collab-form"
          @submit.prevent="submit"
        >
          <Field
          >
            申请角色<Select
              :value="role"
              :options="projectRoles"
              @change="role = $event" />
          </Field
          ><Field>附言<TextArea v-model="message" maxlength="4000" /></Field
          ><Button type="submit" variant="primary" :disabled="busy"
          >
            提交申请
          </Button
          >
        </Form
        ><Text v-else>此项目暂不接受访问申请。</Text>
      </template
      >
    </Box
    >
  </Main
  >
</template>
