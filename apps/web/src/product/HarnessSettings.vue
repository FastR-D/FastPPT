<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { Alert, Box, Button, Card, CardBody, Field, Select, Text } from '@fastrd/ui-vue'
import { productAPI } from './api'
import { connectLocalHarness, requiresLocalBridge } from './local-harness'
import { harnessPreference, saveHarnessPreference, type HarnessOption, type HarnessProvider, type HarnessSource } from './harness-preference'

const emit = defineEmits<{ saved: [] }>()
const source = ref(harnessPreference.value.source), provider = ref<HarnessProvider>(harnessPreference.value.provider ?? 'codex')
const profileId = ref(harnessPreference.value.profileId ?? ''), effort = ref(harnessPreference.value.effort ?? '')
const profiles = ref<HarnessOption[]>([]), pending = ref(false), error = ref(''), saved = ref(false)
const localConnected = ref(false)
const hosted = requiresLocalBridge()
const visible = computed(() => profiles.value.filter(profile => profile.provider === provider.value))
const profile = computed(() => visible.value.find(option => option.id === profileId.value))
const effortLabels: Record<string, string> = { low: '低', medium: '中', high: '高', xhigh: '很高' }
let inFlight: AbortController | undefined

async function refreshProfiles(interactive = false) {
  inFlight?.abort()
  const controller = new AbortController()
  inFlight = controller
  pending.value = true
  profiles.value = []
  error.value = ''
  try {
    if (source.value === 'local') { await connectLocalHarness(interactive); localConnected.value = true }
    const list = await productAPI<HarnessOption[]>('/api/harness-options?source=' + source.value, { signal: controller.signal })
    if (!controller.signal.aborted) {
      profiles.value = list
      if (!visible.value.length && list.length && list[0]) provider.value = list[0].provider
      if (!visible.value.some(option => option.id === profileId.value)) profileId.value = visible.value[0]?.id ?? ''
      if (effort.value && !profile.value?.allowedReasoningEfforts?.includes(effort.value)) effort.value = ''
    }
  } catch (failure) {
    if (!controller.signal.aborted) error.value = failure instanceof Error ? failure.message : '无法读取 Harness 配置'
  } finally {
    if (!controller.signal.aborted) pending.value = false
  }
}

function selectSource(value: string) {
  source.value = value as HarnessSource
  saved.value = false
  profileId.value = ''
  effort.value = ''
  localConnected.value = false
  void refreshProfiles(value === 'local')
}
function selectProvider(value: string) {
  provider.value = value as HarnessProvider
  profileId.value = visible.value[0]?.id ?? ''
  effort.value = ''
  saved.value = false
}
function save() {
  const selected = profile.value
  saveHarnessPreference({ source: source.value, provider: provider.value,
    ...(selected ? { profileId: selected.id } : {}),
    ...(selected?.allowedReasoningEfforts?.includes(effort.value) ? { effort: effort.value } : {}),
  })
  saved.value = true
  emit('saved')
}
onMounted(() => { void refreshProfiles() })
onUnmounted(() => { inFlight?.abort() })
</script>

<template>
  <Card class="harness-settings">
    <CardBody class="harness-settings__body">
      <Field><Text>执行环境</Text><Select :value="source" :options="[{value:'cloud',label:'AgentHosts（FastCAS）'},{value:'local',label:'本机 FastHarness'}]" aria-label="执行环境" @change="selectSource" /></Field>
      <Box v-if="source==='local' && hosted" class="harness-settings__connection">
        <Text role="status">{{ localConnected ? '本机已连接' : pending ? '正在连接本机…' : '本机 FastHarness 尚未连接' }}</Text>
        <Button v-if="!localConnected && !pending" variant="secondary" size="sm" @click="refreshProfiles(true)">连接本机</Button>
      </Box>
      <Field><Text>Harness</Text><Select :value="provider" :options="[{value:'codex',label:'Codex'},{value:'claude',label:'Claude'}]" aria-label="Harness 类型" @change="selectProvider" /></Field>
      <Field><Text>模型与配置</Text><Select :value="profileId" :options="visible.map(option=>({value:option.id,label:option.model+' · '+option.name}))" placeholder="服务默认配置" aria-label="模型与配置" :disabled="pending || !visible.length" @change="profileId=$event; effort=''; saved=false" /></Field>
      <Field><Text>思考等级</Text><Select :value="effort" :options="[{value:'',label:profile?.reasoningEffort ? '配置默认 · '+(effortLabels[profile.reasoningEffort] ?? profile.reasoningEffort) : '配置默认'}, ...(profile?.allowedReasoningEfforts ?? []).map(value=>({value,label:effortLabels[value] ?? value}))]" aria-label="思考等级" :disabled="!profile?.allowedReasoningEfforts?.length" @change="effort=$event; saved=false" /></Field>
      <Text v-if="pending" role="status">正在读取 Harness 配置…</Text>
      <Alert v-if="error" tone="danger">{{ error }}</Alert>
      <Box class="harness-settings__buttons">
        <Button variant="primary" :disabled="pending" @click="save">保存 Harness 设置</Button>
        <Text v-if="saved" role="status">已保存，应用于新会话。</Text>
      </Box>
    </CardBody>
  </Card>
</template>

<style scoped>
.harness-settings { max-width: 34rem; }
.harness-settings__body, .harness-settings__connection { display: grid; gap: 12px; }
.harness-settings__buttons { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
</style>
