<script setup lang="ts">
import { Box, Button, Header, Text, Link, Disclosure, DisclosureTrigger } from '@fastrd/ui-vue'
import {computed,ref} from 'vue'
import {useCollaborationStore} from '../../stores/collaboration'
import {useFilesStore} from '../../stores/files'
import {roleLabel,projectURL,productAPI} from '../../product/api'
import InviteDialog from './InviteDialog.vue'
import ShareDialog from './ShareDialog.vue'
import { BrandMark, Icon as AppIcon } from '../ui/index.js'
import { isDark, toggleColorMode } from '../../color-mode.js'
import {
  workspaceModeLabels,
  type WorkspaceMode,
  type WorkspaceCommand,
} from '../../workspace/navigation.js'

defineProps<{ workspace: string; mode: WorkspaceMode }>()
const emit = defineEmits<{
  collaborate: []
  command: [command: WorkspaceCommand]
  search: []
  toggleSidebar: []
}>()
const collaboration=useCollaborationStore(),files=useFilesStore(),inviteOpen=ref(false),shareOpen=ref(false),accountError=ref('')
const syncLabel=computed(()=>!collaboration.canWrite?'只读模式':files.saving?'正在同步…':files.error||files.externalChange?'同步需要处理':files.dirty?'有未保存更改':collaboration.connectionStatus!=='connected'?'正在连接云端…':'云端已同步')
async function logout(){try{await productAPI('/api/auth/logout',{method:'POST',body:'{}'});location.assign('/')}catch(e){accountError.value=(e as Error).message}}
</script>

<template>
  <Header class="app-header">
    <Box class="brand-block">
      <BrandMark class="brand-mark" /><Text as="strong">FastPPT</Text>
    </Box>
    <Link class="panel-link" href="/panel">返回面板</Link>
    <Box class="workspace-breadcrumb">
      <Text :title="workspace">{{ collaboration.project?.name||workspace }}</Text
      ><AppIcon name="chevron" /><Text>{{ workspaceModeLabels[mode] }}</Text>
    </Box>
    <Text class="cloud-badge">{{ collaboration.project?.teamName||'个人项目' }} · {{ roleLabel(collaboration.access?.myRole||'') }}</Text>
    <Text class="sync-label" role="status">{{ syncLabel }}</Text>
    <Button
      variant="quiet"
      class="command-trigger"
      type="button"
      aria-label="打开命令面板"
      title="命令面板 · Ctrl / ⌘ Shift P"
      @click="emit('search')"
    >
      <AppIcon name="search" /><Text>搜索功能或运行命令</Text
      ><Text as="kbd">⌘ / Ctrl ⇧ P</Text>
    </Button>
    <Box class="header-actions">
      <Box class="online-peers"><Text v-for="peer in collaboration.peers.slice(0,3)" :key="peer.clientId" class="peer-avatar" :title="peer.name">{{ peer.name.slice(0,1) }}</Text></Box>
      <Button variant="quiet" @click="emit('collaborate')">协作 {{ collaboration.peers.length }}</Button>
      <Button v-if="collaboration.access?.canInvite" variant="quiet" @click="shareOpen=true">分享</Button>
      <Button v-if="collaboration.access?.canInvite" variant="quiet" @click="inviteOpen=true">邀请</Button>
      <Disclosure class="account-menu"><DisclosureTrigger>{{ collaboration.user?.name||'账户' }}</DisclosureTrigger><Box class="account-content"><Text>{{ collaboration.user?.name }}</Text><Text>{{ collaboration.user?.email }}</Text><Link href="/panel">项目面板</Link><Button variant="quiet" @click="logout">退出登录</Button><Text v-if="accountError" role="alert">{{ accountError }}</Text></Box></Disclosure>

      <Button
        variant="icon"
        type="button"
        :aria-label="isDark ? '切换到浅色模式' : '切换到深色模式'"
        :title="isDark ? '浅色模式' : '深色模式'"
        :aria-pressed="isDark"
        @click="toggleColorMode"
      >
        <AppIcon :name="isDark ? 'sun' : 'moon'" />
      </Button>
      <Button
        variant="icon"
        class="sidebar-toggle icon-button"
        type="button"
        aria-label="切换导航面板"
        title="切换导航面板"
        @click="emit('toggleSidebar')"
      >
        <AppIcon name="panel" />
      </Button>
      <Box class="deck-actions" role="group" aria-label="演示文稿操作">
        <Button
          v-if="collaboration.canUseHarness"
          variant="primary"
          class="new-deck"
          type="button"
          title="新建演示文稿 · Ctrl / ⌘ K"
          @click="emit('command', 'wizard')"
        >
          <AppIcon name="plus" /><Text>新建</Text>
        </Button>
      </Box>
    </Box>
    <InviteDialog v-if="inviteOpen" :resource-url="projectURL()" :team="false" :allow-admin="false" @close="inviteOpen=false" @changed="collaboration.refresh" />
    <ShareDialog v-if="shareOpen" :resource-url="projectURL()" @close="shareOpen=false" @changed="collaboration.refresh" />
  </Header>
</template>

<style scoped>
.panel-link{white-space:nowrap;font-size:12px;color:var(--color-accent)}
.cloud-badge,.sync-label{white-space:nowrap;font-size:11px;color:var(--color-muted)}
.online-peers{display:flex;gap:3px}.peer-avatar{display:grid;place-items:center;width:24px;height:24px;border-radius:50%;background:var(--color-selected);color:var(--color-text)}
.account-menu{position:relative;font-size:12px}.account-content{position:absolute;right:0;top:32px;z-index:30;display:grid;gap:12px;min-width:200px;padding:16px;border:1px solid var(--color-border);background:var(--color-panel);box-shadow:0 8px 24px #0002}
@media(max-width:1400px){.command-trigger{display:none!important}.cloud-badge{display:none}}
@media(max-width:1100px){.online-peers,.sync-label,.brand-block,.deck-actions{display:none!important}.header-actions{margin-left:auto}}
@media(max-width:600px){.app-header{overflow:visible}.header-actions{gap:2px!important}.header-actions>button{padding-inline:4px}.panel-link{font-size:11px}}

.app-header {
  display: flex;
  align-items: center;
  gap: 18px;
  min-width: 0;
  padding: 0 14px;
  border-bottom: 1px solid var(--color-border);
  background: var(--color-panel);
}
.brand-block {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
  color: var(--color-brand);
  font-size: 14px;
}
.workspace-breadcrumb {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
  max-width: 30%;
  color: var(--color-muted);
  font-size: 12px;
}
.workspace-breadcrumb span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.workspace-breadcrumb span:last-child {
  flex-shrink: 0;
  color: var(--color-secondary);
}
.workspace-breadcrumb :deep(svg) {
  width: 12px;
  height: 12px;
}
.command-trigger {
  display: flex;
  align-items: center;
  gap: 8px;
  width: min(360px, 30vw);
  min-width: 0;
  min-height: 28px;
  margin-left: auto;
  text-align: left;
}
.command-trigger span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.command-trigger :deep(svg) {
  width: 14px;
  height: 14px;
}
kbd {
  margin-left: auto;
  flex-shrink: 0;
  color: var(--color-muted);
  font-family: var(--font-mono);
  font-size: 10px;
}
.header-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-shrink: 0;
}
.new-deck {
  display: flex;
  align-items: center;
  gap: 4px;
}
.deck-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}
@media (max-width: 960px) {
  .workspace-breadcrumb {
    max-width: 24%;
  }
  .command-trigger kbd {
    display: none;
  }
  .app-header {
    gap: 12px;
  }
}
@media (max-width: 600px) {
  .app-header {
    padding: 0 10px;
    gap: 10px;
  }
  .workspace-breadcrumb {
    display: none;
  }
  .command-trigger {
    margin-left: auto;
    width: 30px;
    min-width: 30px;
    justify-content: center;
  }
  .command-trigger span {
    display: none;
  }
  .header-actions {
    gap: 5px;
  }
}
@media (max-width: 380px) {
  .brand-block { gap: 0; }
  .brand-block strong {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
    white-space: nowrap;
  }
}
</style>
