<script setup lang="ts">
import { Alert, Card, CardBody, CardFooter, CardHeader, EmptyState, Field, Form, Heading, Main, Select, TextArea, Button, Skeleton, Text } from '@fastrd/ui-vue'
import ActionLink from '../components/ui/ActionLink.vue'
import './portal.css'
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
  loading = ref(true),
  needsLogin = ref(false)
const loginURL =
  '/api/auth/fastcas/login?returnTo=' +
  encodeURIComponent(`/request-access/${id}`)
onMounted(async () => {
  try {
    await productAPI('/api/session')
  } catch {
    needsLogin.value = true
    loading.value = false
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
  } finally {
    loading.value = false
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
  <Main class="product-request-page">
    <Card class="product-request-card">
      <CardHeader><Heading as="h1">申请项目访问权限</Heading><Text v-if="access?.projectName">{{ access.projectName }}</Text></CardHeader>
      <CardBody>
        <Skeleton v-if="loading" role="status" aria-label="正在加载项目" />
        <Alert v-if="error" tone="danger">{{ error }}</Alert>
        <ActionLink v-if="needsLogin" variant="primary" :href="loginURL">通过 FastCAS 登录</ActionLink>
        <Alert v-else-if="sent" tone="success" role="status">申请已提交，请等待项目管理员审批。</Alert>
        <Form v-else-if="access?.canRequestAccess" class="product-request-form" @submit.prevent="submit">
          <Field>申请角色<Select :value="role" :options="projectRoles" aria-label="申请角色" @change="role = $event" /></Field>
          <Field>附言<TextArea v-model="message" maxlength="4000" rows="3" /></Field>
          <Button type="submit" variant="primary" :disabled="busy">提交申请</Button>
        </Form>
        <EmptyState v-else-if="access" title="此项目暂不接受访问申请" />
      </CardBody>
      <CardFooter><ActionLink href="/panel" variant="quiet">返回项目面板</ActionLink></CardFooter>
    </Card>
  </Main>
</template>
