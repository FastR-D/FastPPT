<script setup lang="ts">
import { ActionBarPrimitiveCopy, MessagePrimitiveParts, MessagePrimitiveRoot, useAuiState } from '@assistant-ui/vue'
import { Header, Text } from '@fastrd/ui-vue'
import type { ApprovalDecision, ApprovalRequest, HarnessKind } from '@fastppt/protocol'
import { BrandMark } from '../ui/index.js'
import AssistantMessagePart from './AssistantMessagePart.vue'

defineProps<{ harness: HarnessKind; approvals: readonly ApprovalRequest[] }>()
const emit = defineEmits<{ decide: [input: { approvalId: string; decision: ApprovalDecision }] }>()
const role = useAuiState(state => state.message.role)
const id = useAuiState(state => state.message.id)
const copied = useAuiState(state => state.message.isCopied)
const hasText = useAuiState(state => state.message.parts.some(part => part.type === 'text' && Boolean(part.text)))
const hasParts = useAuiState(state => state.message.parts.length > 0)
</script>

<template>
  <MessagePrimitiveRoot v-if="hasParts" class="message-card" :class="`message-${role}`">
    <Header v-if="role === 'assistant' && !id.startsWith('activity:') && !id.startsWith('approvals:')" class="message-meta">
      <BrandMark /><Text>{{ harness === 'claude' ? 'Claude' : 'Codex' }}</Text>
    </Header>
    <MessagePrimitiveParts>
      <template #default>
        <AssistantMessagePart :approvals="approvals" @decide="emit('decide', $event)" />
      </template>
      <template #text><AssistantMessagePart /></template>
    </MessagePrimitiveParts>
    <ActionBarPrimitiveCopy v-if="hasText" class="fastui-button fastui-button--quiet fastui-button--xs message-copy" aria-label="复制消息">
      {{ copied ? '已复制' : '复制' }}
    </ActionBarPrimitiveCopy>
  </MessagePrimitiveRoot>
</template>

<style scoped>
.message-card { position:relative; display:flex; flex-direction:column; gap:6px; min-width:0; width:min(100%, 760px); }
.message-user { align-self:flex-end; width:fit-content; max-width:min(85%,760px); padding:8px 12px; border-radius:var(--fastui-radius-panel); background:var(--fastui-raised); }
.message-system { color:var(--fastui-muted); }
.message-copy { position:absolute; inset-inline-end:0; bottom:0; z-index:1; transform:translateY(60%); opacity:0; background:var(--fastui-surface); }
.message-card:hover .message-copy,.message-card:focus-within .message-copy { opacity:1; }
@media (hover:none) { .message-copy { position:static; transform:none; align-self:flex-start; opacity:1; } }
.message-meta { display:flex; align-items:center; gap:6px; color:var(--fastui-muted); font-size:12px; }
.message-meta > :first-child { width:18px; height:18px; }
</style>
