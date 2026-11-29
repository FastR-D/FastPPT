<script setup lang="ts">
import AppErrorBoundary from './components/AppErrorBoundary.vue'
import { onMounted, onUnmounted } from 'vue'
import { startActivityTracking } from './product/activity-tracker'
import { telemetryIdentity, productAPI, projectId } from './product/api'
let stop: (() => void) | undefined
onMounted(() => {
  void productAPI('/api/session').catch(() => {})
  stop = startActivityTracking({
  context: () => telemetryIdentity ? { identity: telemetryIdentity, module: location.pathname === '/workspace' ? 'editor' : 'portal', resourceId: projectId() } : null,
  report: delta => productAPI('/api/telemetry/activity', { method: 'POST', body: JSON.stringify(delta), keepalive: true }),
}) })
onUnmounted(() => stop?.())
</script>

<template>
  <AppErrorBoundary>
    <RouterView />
  </AppErrorBoundary>
</template>
