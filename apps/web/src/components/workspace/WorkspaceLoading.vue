<script setup lang="ts">
import { Box, Main, Text } from '@fastrd/ui-vue'
import BrandMark from '../ui/BrandMark.vue'
</script>

<template>
  <Main class="workspace-loading" role="status" aria-live="polite">
    <BrandMark />
    <Box class="workspace-loading__copy">
      <Text class="workspace-loading__title">正在打开演示文稿</Text>
      <Text class="workspace-loading__detail">正在加载工作区…</Text>
    </Box>
  </Main>
</template>

<style scoped>
.workspace-loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  min-height: 100dvh;
  background: var(--fastui-page);
  color: var(--fastui-text);
  font-family: system-ui, "PingFang SC", "Microsoft YaHei UI", "Noto Sans CJK SC", sans-serif;
}
.workspace-loading__copy { display: flex; flex-direction: column; gap: 3px; }
.workspace-loading__title { font-size: 13px; font-weight: 700; }
.workspace-loading__detail { color: var(--fastui-muted); font-size: 10px; }
</style>
