<script setup lang="ts">
import { Box, Description, DescriptionList, Disclosure, DisclosureTrigger, Term } from '@fastrd/ui-vue'
import type { RunAuditRecord } from '@fastppt/protocol'
defineProps<{ runAudit: RunAuditRecord }>()
const outcomes = { running: '运行中', completed: '已完成', failed: '失败', cancelled: '已停止' }
const invocations = { 'not-requested': '未调用', requested: '已请求', observed: '已确认', unknown: '未确认', failed: '失败' }
</script>

<template>
  <Disclosure class="run-audit-card">
    <DisclosureTrigger
    >
      本次运行 Skill 审计 · {{ outcomes[runAudit.status] }}
    </DisclosureTrigger
    >
    <DescriptionList>
      <Box>
        <Term>主题</Term>
        <Description>{{ runAudit.themeId ?? '未解析' }}</Description>
      </Box>
      <Box>
        <Term>主题 Skill</Term>
        <Description>
          {{ runAudit.themeSkillId ?? '未解析' }}@{{
            runAudit.themeSkillVersion ?? 'unknown'
          }}
        </Description>
      </Box>
      <Box>
        <Term>解析状态</Term>
        <Description>{{ runAudit.skillResolutionStatus === 'resolved' ? '已解析' : '未解析' }}</Description>
      </Box>
      <Box>
        <Term>调用状态</Term>
        <Description>{{ invocations[runAudit.invocationStatus] }}</Description>
      </Box>
      <Box>
        <Term>调用机制</Term>
        <Description>
          {{
            runAudit.invocationMechanism ?? '尚未记录'
          }}
        </Description>
      </Box>
      <Box>
        <Term>观察证据</Term>
        <Description>
          {{
            runAudit.observationEvidence === null
              ? 'Harness 未提供稳定观察证据'
              : JSON.stringify(runAudit.observationEvidence)
          }}
        </Description>
      </Box>
    </DescriptionList>
  </Disclosure>
</template>

<style scoped>
.run-audit-card { border:1px solid var(--fastui-border); border-radius:var(--fastui-radius-panel); padding:6px 10px; font-size:12px; }
.run-audit-card dl { display:grid; gap:5px; margin:8px 0 0; }
.run-audit-card dl > div { display:grid; grid-template-columns:72px minmax(0,1fr); gap:8px; }
.run-audit-card dd { margin:0; overflow-wrap:anywhere; }
</style>
