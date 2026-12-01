<script setup lang="ts">
import { AuiProvider, ComposerPrimitiveCancel, ComposerPrimitiveInput, ComposerPrimitiveSend, ThreadPrimitiveMessages, ThreadPrimitiveScrollToBottom, ThreadPrimitiveViewport } from '@assistant-ui/vue'
import { Alert, Badge, Box, Button, EmptyState, Footer, Loading, Panel, TextField } from '@fastrd/ui-vue'
import { defineAsyncComponent, useTemplateRef } from 'vue'
import type { ComponentPublicInstance, DeepReadonly } from 'vue'
import type { ApprovalDecision, ApprovalRequest, FileContent, HarnessKind, RunAuditRecord, SessionSummary, UnifiedAgentEvent, UnifiedMessage, WorkspaceImageAsset } from '@fastppt/protocol'
import { usePptAssistant } from '../../assistant/runtime.js'
import AssistantMessage from './AssistantMessage.vue'
import AssistantRunAudit from './AssistantRunAudit.vue'

const MarkdownEditor = defineAsyncComponent(() => import('../editor/MarkdownEditor.vue'))
const props = withDefaults(defineProps<{
  readOnly?: boolean
  mode: 'chat' | 'files'
  selectedFile: FileContent | undefined
  draft: string
  dirty: boolean
  saving: boolean
  fileError: string | undefined
  externalChange: boolean
  session: DeepReadonly<SessionSummary> | undefined
  messages: readonly UnifiedMessage[]
  agentEvents: readonly UnifiedAgentEvent[]
  runAudit: RunAuditRecord | undefined
  approvals: readonly ApprovalRequest[]
  messageDraft: string
  attachments: readonly WorkspaceImageAsset[]
  attaching: boolean
  sending: boolean
  runActive: boolean
  harnessStatus: 'available' | 'degraded' | 'unavailable'
  harness: HarnessKind
  sendDisabledReason: string | undefined
  agentError: string | undefined
}>(), {readOnly:false})

const emit = defineEmits<{
  updateDraft: [content: string]
  save: []
  format: []
  updateMessageDraft: [content: string]
  attach: [file: File]
  removeAttachment: [path: string]
  createSession: []
  send: [content: string]
  cancel: []
  resolveApproval: [input: { approvalId: string; decision: ApprovalDecision }]
}>()

const config = usePptAssistant({
  get sessionId() { return props.session?.id },
  get messages() { return props.messages },
  get agentEvents() { return props.agentEvents },
  get approvals() { return props.approvals },
  get messageDraft() { return props.messageDraft },
  get runActive() { return props.runActive },
  get sending() { return props.sending },
  get harnessStatus() { return props.harnessStatus },
  get sendDisabledReason() { return props.sendDisabledReason },
}, {
  edit: text => emit('updateMessageDraft', text),
  send: text => emit('send', text),
  cancel: () => emit('cancel'),
})
const picker = useTemplateRef<ComponentPublicInstance>('picker')
function pickImage(): void {
  const parent: unknown = picker.value instanceof HTMLElement ? picker.value : picker.value?.$el
  if (parent instanceof HTMLElement) parent.querySelector('input')?.click()
}
function attachImage(event: Event): void {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (file) emit('attach', file)
  input.value = ''
}
</script>

<template>
  <Panel class="agent-panel panel-surface">
    <template v-if="mode === 'chat'">
      <EmptyState v-if="!session" class="conversation-empty" :title="'创建或选择 ' + (harness === 'claude' ? 'Claude' : 'Codex') + ' 会话'">
        <Button variant="primary" :disabled="Boolean(sendDisabledReason)" @click="emit('createSession')">开始新会话</Button>
      </EmptyState>
      <AuiProvider v-else :config="config">
        <ThreadPrimitiveViewport :key="session.id" class="conversation-stream" role="log" aria-label="演示文稿对话">
          <EmptyState v-if="!messages.length && !runActive" class="conversation-empty" title="开始制作演示文稿" />
          <ThreadPrimitiveMessages>
            <AssistantMessage :harness="harness" :approvals="approvals" @decide="emit('resolveApproval', $event)" />
          </ThreadPrimitiveMessages>
          <AssistantRunAudit v-if="runAudit" :run-audit="runAudit" />
          <Loading v-if="runActive || sending" :label="sending ? '正在启动…' : 'Agent 正在工作'" />
          <ThreadPrimitiveScrollToBottom class="fastui-button fastui-button--secondary fastui-button--sm jump-to-latest">回到最新消息</ThreadPrimitiveScrollToBottom>
        </ThreadPrimitiveViewport>
        <Footer class="composer-shell">
          <Box v-if="attachments.length" class="attachment-list">
            <Badge v-for="attachment in attachments" :key="attachment.path">
              {{ attachment.name }}
              <Button variant="quiet" size="xs" :aria-label="'移除附件 ' + attachment.name" @click="emit('removeAttachment', attachment.path)">×</Button>
            </Badge>
          </Box>
          <ComposerPrimitiveInput id="fastppt-message" name="message" class="composer-input" aria-label="演示文稿需求" placeholder="输入演示文稿需求…" rows="2" title="Enter 发送，Shift + Enter 换行" />
          <Alert v-if="sendDisabledReason" tone="warning">{{ sendDisabledReason }}</Alert>
          <Alert v-if="agentError" tone="danger">{{ agentError }}</Alert>
          <Box class="composer-meta">
            <Box ref="picker" hidden><TextField type="file" accept="image/png,image/jpeg,image/gif,image/webp" :disabled="Boolean(sendDisabledReason) || attaching || attachments.length >= 4" @change="attachImage" /></Box>
            <Button variant="quiet" size="sm" :disabled="Boolean(sendDisabledReason) || attaching || attachments.length >= 4" @click="pickImage">{{ attaching ? '上传中…' : '添加图片' }}</Button>
            <ComposerPrimitiveCancel v-if="runActive" class="fastui-button fastui-button--secondary fastui-button--sm">停止</ComposerPrimitiveCancel>
            <ComposerPrimitiveSend v-else class="fastui-button fastui-button--primary fastui-button--sm">{{ sending ? '启动中…' : '发送' }}</ComposerPrimitiveSend>
          </Box>
        </Footer>
      </AuiProvider>
    </template>
    <MarkdownEditor
      v-else-if="selectedFile"
      :key="selectedFile.path"
      :read-only="readOnly"
      :path="selectedFile.path"
      :content="draft"
      :dirty="dirty"
      :saving="saving"
      :error="fileError"
      :external-change="externalChange"
      @update:content="$emit('updateDraft', $event)"
      @save="$emit('save')"
      @format="$emit('format')"
    />
    <EmptyState v-else class="conversation-empty" title="选择要编辑的文本文件" />
  </Panel>
</template>

<style scoped>
.agent-panel { display:grid; grid-template-rows:minmax(0,1fr) auto; min-height:0; }
.conversation-empty { align-self:center; max-width:420px; margin:auto; }
.conversation-stream { display:flex; flex-direction:column; gap:14px; min-height:0; padding:16px clamp(12px, 2vw, 28px); overflow:auto; overscroll-behavior:contain; }
.jump-to-latest { position:sticky; bottom:0; align-self:center; box-shadow:var(--fastui-shadow-sm); }
.jump-to-latest:disabled { visibility:hidden; }
.composer-shell { width:min(calc(100% - 24px), 820px); margin:8px auto 12px; padding:8px; border:1px solid var(--fastui-border); border-radius:var(--fastui-radius-panel); background:var(--fastui-surface); }
.composer-shell:focus-within { border-color:var(--fastui-focus); }
.composer-input { display:block; width:100%; min-height:44px; max-height:160px; padding:5px 6px; border:0; outline:0; resize:none; field-sizing:content; background:transparent; color:inherit; font:inherit; }
.composer-meta { display:flex; align-items:center; justify-content:space-between; gap:8px; }
.composer-meta > [hidden] { display:none; }
.attachment-list { display:flex; flex-wrap:wrap; gap:6px; padding:3px; }
</style>
