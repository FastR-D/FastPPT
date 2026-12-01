<script setup lang="ts">
import { useAuiState } from '@assistant-ui/vue'
import { Alert, Badge, Disclosure, DisclosureTrigger, Text } from '@fastrd/ui-vue'
import type { ApprovalDecision, ApprovalRequest } from '@fastppt/protocol'
import AssistantApproval from './AssistantApproval.vue'
import ConversationMessage from './ConversationMessage.vue'

withDefaults(defineProps<{ approvals?: readonly ApprovalRequest[] }>(), { approvals: () => [] })
const emit = defineEmits<{ decide: [input: { approvalId: string; decision: ApprovalDecision }] }>()
const part = useAuiState(state => state.part)
</script>

<template>
  <ConversationMessage v-if="part.type === 'text' && part.text" :content="part.text" />
  <Disclosure v-else-if="part.type === 'reasoning'" class="activity-part">
    <DisclosureTrigger size="xs">推理过程</DisclosureTrigger>
    <Text as="p">{{ part.text }}</Text>
  </Disclosure>
  <AssistantApproval v-else-if="part.type === 'tool-call' && part.toolName === 'approval'" :approvals="approvals" @decide="emit('decide', $event)" />
  <Disclosure v-else-if="part.type === 'tool-call'" class="activity-part">
    <DisclosureTrigger size="xs">
      {{ part.toolName }}
      <Badge :tone="part.isError ? 'danger' : 'info'">{{ part.isError ? '失败' : part.result === undefined ? '已调用' : '已完成' }}</Badge>
    </DisclosureTrigger>
    <Text v-if="part.argsText" as="pre">{{ part.argsText }}</Text>
    <Text v-if="part.result" as="pre">{{ typeof part.result === 'string' ? part.result : JSON.stringify(part.result, null, 2) }}</Text>
  </Disclosure>
  <Alert v-else-if="part.type === 'data' && part.name === 'run-error'" tone="danger">{{ part.data }}</Alert>
  <Disclosure v-else-if="part.type === 'data' && part.name === 'files' && Array.isArray(part.data)" class="activity-part">
    <DisclosureTrigger size="xs">相关文件（{{ part.data.length }}）</DisclosureTrigger>
    <Text v-for="file in part.data" :key="String(file)" as="p">{{ file }}</Text>
  </Disclosure>
</template>

<style scoped>
.activity-part { border:1px solid var(--fastui-border); border-radius:var(--fastui-radius-panel); padding:4px 8px; font-size:12px; }
.activity-part p,.activity-part pre { margin:6px 0; white-space:pre-wrap; overflow-wrap:anywhere; max-height:18rem; overflow:auto; }
</style>
