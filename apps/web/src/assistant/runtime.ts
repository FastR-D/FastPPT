import type { ExternalStoreAdapter, ThreadMessageLike } from '@assistant-ui/core'
import { AssistantRuntimeImpl, ExternalStoreRuntimeCore } from '@assistant-ui/core/internal'
import { RuntimeAdapter } from '@assistant-ui/core/store'
import { AuiConfig } from '@assistant-ui/vue'
import type { ApprovalRequest, UnifiedAgentEvent, UnifiedMessage } from '@fastppt/protocol'
import { computed, onScopeDispose, watch } from 'vue'
import { userFacingContent } from '../workspace/message-markdown.js'

type AssistantPart = Exclude<ThreadMessageLike['content'], string>[number]

interface AssistantSource {
  messages: readonly UnifiedMessage[]
  agentEvents: readonly UnifiedAgentEvent[]
  approvals: readonly ApprovalRequest[]
  sessionId: string | undefined
  messageDraft: string
  runActive: boolean
  sending: boolean
  harnessStatus: 'available' | 'degraded' | 'unavailable'
  sendDisabledReason: string | undefined
}

export function usePptAssistant(source: AssistantSource, actions: {
  edit: (text: string) => void
  send: (text: string) => void
  cancel: () => void
}) {
  const messages = computed(() => conversationMessages(source))
  const adapter = (): ExternalStoreAdapter<ThreadMessageLike> => ({
    messages: messages.value,
    convertMessage: message => message,
    isRunning: source.runActive || source.sending,
    isDisabled: !source.sessionId || source.harnessStatus !== 'available',
    isSendDisabled: Boolean(source.sendDisabledReason),
    onNew: message => {
      actions.send(message.content.flatMap(part => part.type === 'text' ? [part.text] : []).join('\n'))
      return Promise.resolve()
    },
    onCancel: () => {
      actions.cancel()
      return Promise.resolve()
    },
  })
  const core = new ExternalStoreRuntimeCore(adapter())
  const runtime = new AssistantRuntimeImpl(core)
  const composer = runtime.thread.composer
  onScopeDispose(composer.unstable_on('textChange', ({ text, origin }) => {
    if (origin === 'user') actions.edit(text)
  }))
  watch(() => source.messageDraft, text => composer.setText(text), { immediate: true })
  watch(adapter, value => core.setAdapter(value), { flush: 'sync' })
  return AuiConfig({ threads: RuntimeAdapter(runtime) })
}

function conversationMessages(source: AssistantSource): ThreadMessageLike[] {
  if (!source.sessionId) return []
  const messages: ThreadMessageLike[] = source.messages.map(message => ({
    id: message.id,
    role: message.role === 'tool' ? 'assistant' : message.role,
    content: message.role === 'user' ? userFacingContent(message.content) : message.content,
    ...(message.createdAt ? { createdAt: new Date(message.createdAt) } : {}),
  }))
  const runs = new Map<string, UnifiedAgentEvent[]>()
  for (const event of source.agentEvents) {
    const key = event.runId ?? event.sessionId
    const entries = runs.get(key) ?? []
    entries.push(event)
    runs.set(key, entries)
  }
  for (const [id, events] of runs) {
    const parts = activityParts(events)
    if (!parts.length) continue
    const end = events.at(-1)!
    const firstLaterMessage = messages.findIndex(message => message.createdAt && message.createdAt.getTime() > Date.parse(end.timestamp))
    messages.splice(firstLaterMessage < 0 ? messages.length : firstLaterMessage, 0, {
      id: `activity:${id}`,
      role: 'assistant',
      createdAt: new Date(end.timestamp),
      content: parts,
    })
  }
  if (source.approvals.length) {
    messages.push({
      id: `approvals:${source.sessionId}`,
      role: 'assistant',
      content: source.approvals.map(approval => ({
        type: 'tool-call',
        toolName: 'approval',
        toolCallId: approval.id,
        args: {},
        argsText: '',
        approval: { id: approval.id },
      })),
    })
  }
  return messages
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function activityParts(events: UnifiedAgentEvent[]): AssistantPart[] {
  const parts: AssistantPart[] = []
  const reasoning = events.flatMap(event => {
    if (event.type !== 'reasoning.delta') return []
    const data = record(event.data)
    return typeof data.delta === 'string' ? [data.delta] : []
  }).join('')
  if (reasoning) parts.push({ type: 'reasoning', text: reasoning })
  const tools = new Map<string, Extract<AssistantPart, { type: 'tool-call' }>>()
  const files: string[] = []
  for (const event of events) {
    const data = record(event.data)
    if (event.type.startsWith('tool.') || event.type.startsWith('command.')) {
      if (event.type === 'command.output' && typeof data.itemId !== 'string' && typeof data.tool_use_id !== 'string') continue
      const id = [data.tool_use_id, data.itemId, data.id].find((value): value is string => typeof value === 'string')
      const key = id ?? event.eventId
      const previous = tools.get(key)
      const name = [data.name, data.tool, data.tool_name].find(value => typeof value === 'string')
      const command = data.command ?? record(data.input).command
      const ended = event.type.endsWith('.completed')
      const output = data.aggregatedOutput ?? data.content ?? data.result
      tools.set(key, {
        type: 'tool-call',
        toolCallId: key,
        toolName: previous?.toolName ?? (typeof name === 'string' ? name : event.type.startsWith('command.') ? '终端命令' : '工具'),
        args: {},
        argsText: typeof command === 'string' ? command : previous?.argsText ?? '',
        ...((ended || previous?.result !== undefined) ? { result: output ?? previous?.result ?? '' } : {}),
        ...(data.is_error === true || data.status === 'failed' ? { isError: true } : {}),
      })
    }
    if (event.type === 'file.changed' || event.type === 'file.change.proposed') {
      const paths = Array.isArray(data.changes) ? data.changes.map(change => record(change).path) : [data.path ?? record(data.input).file_path]
      files.push(...paths.filter((path): path is string => typeof path === 'string'))
    }
    if (event.type === 'run.failed' || event.type === 'harness.disconnected') {
      const detail = data.message ?? record(data.error).message
      parts.push({ type: 'data', name: 'run-error', data: typeof detail === 'string' ? detail : event.type === 'run.failed' ? '运行失败' : 'Harness 已断开' })
    }
  }
  parts.push(...tools.values())
  if (files.length) parts.push({ type: 'data', name: 'files', data: [...new Set(files)] })
  return parts
}
