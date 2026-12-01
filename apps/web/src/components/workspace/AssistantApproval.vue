<script setup lang="ts">
import { useAuiState } from '@assistant-ui/vue'
import { Box, Button, Card, Description, DescriptionList, Term, Text } from '@fastrd/ui-vue'
import type { ApprovalDecision, ApprovalRequest } from '@fastppt/protocol'
import { computed } from 'vue'

const props = defineProps<{ approvals: readonly ApprovalRequest[] }>()
const emit = defineEmits<{ decide: [input: { approvalId: string; decision: ApprovalDecision }] }>()
const id = useAuiState(state => state.part.type === 'tool-call' ? state.part.toolCallId : null)
const approval = computed(() => props.approvals.find(item => item.id === id.value))
</script>

<template>
  <Card v-if="approval" class="approval-card">
    <Text as="strong">{{ approval.title }}</Text>
    <DescriptionList class="approval-context">
      <Box>
        <Term>Harness</Term>
        <Description>{{ approval.harness }}</Description>
      </Box>
      <Box>
        <Term>工作目录</Term>
        <Description>{{ approval.cwd ?? '未提供' }}</Description>
      </Box>
      <Box>
        <Term>影响文件</Term>
        <Description>
          {{
            approval.affectedFiles.length
              ? approval.affectedFiles.join(', ')
              : '未提供'
          }}
        </Description>
      </Box>
      <Box>
        <Term>风险说明</Term>
        <Description>{{ approval.reason || '请核对操作内容后决定。' }}</Description>
      </Box>
    </DescriptionList>
    <Text v-if="approval.command" as="code">{{ approval.command }}</Text>
    <Box>
      <Button
        variant="secondary"
        type="button"
        @click="
          emit('decide', {
            approvalId: approval!.id,
            decision: 'reject',
          })
        "
      >
        拒绝
      </Button>
      <Button
        variant="primary"
        type="button"
        @click="
          emit('decide', {
            approvalId: approval!.id,
            decision: 'approve',
          })
        "
      >
        允许一次
      </Button>
      <Button
        variant="secondary"
        type="button"
        @click="
          emit('decide', {
            approvalId: approval!.id,
            decision: 'approve-for-session',
          })
        "
      >
        本会话允许
      </Button>
    </Box>
  </Card>
</template>

<style scoped>
.approval-card { display:grid; gap:8px; overflow-wrap:anywhere; }
.approval-card code { white-space:pre-wrap; font-size:12px; }
.approval-context { display:grid; gap:5px; margin:0; font-size:12px; }
.approval-context > div { display:grid; grid-template-columns:64px minmax(0, 1fr); gap:8px; }
.approval-context dt { color:var(--fastui-muted); }
.approval-context dd { margin:0; }
.approval-card > div:last-child { display:flex; flex-wrap:wrap; gap:6px; }
</style>
