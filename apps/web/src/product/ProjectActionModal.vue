<script setup lang="ts">
import {
  Box,
  Button,
  Field,
  Form,
  Heading,
  Modal,
  Select,
  Text,
  TextField,
} from '@fastrd/ui-vue'
import { computed, ref } from 'vue'
import { productAPI, jsonRequest } from './api'
import type { ProductProject, Team } from './api'
import InviteDialog from '../components/workspace/InviteDialog.vue'
import ShareDialog from '../components/workspace/ShareDialog.vue'
import './collaboration.css'
const props = defineProps<{ project: ProductProject; teams: Team[] }>(),
  emit = defineEmits<{ close: []; changed: [] }>()
const name = ref(props.project.name),
  team = ref(props.project.teamId),
  visibility = ref(props.project.visibility),
  mode = ref('rename'),
  invite = ref(false),
  share = ref(false),
  error = ref(''),
  busy = ref(false)
const actionOptions=computed(()=>[{value:'rename',label:'重命名'},...(props.project.canManage?[{value:'transfer',label:'转移归属'},{value:'archive',label:props.project.archived?'恢复项目':'归档项目'},{value:'delete',label:'删除项目'}]:[])])
const teamOptions = computed(() => [
  { value: '', label: '个人项目' },
  ...props.teams
    .filter((t) => t.myRole !== 'member')
    .map((t) => ({ value: t.id, label: t.name })),
])
async function save() {
  busy.value = true
  error.value = ''
  try {
    const url = `/api/projects/${props.project.id}`
    if (mode.value === 'delete') {
      await productAPI(url, { method: 'DELETE' })
    } else if (mode.value === 'transfer') {
      await productAPI(
        `${url}/transfer`,
        jsonRequest('POST', {
          teamId: team.value,
          visibility: visibility.value,
        }),
      )
    } else {
      const current = await productAPI<ProductProject>(url)
      await productAPI(
        url,
        jsonRequest('PUT', {
          name: mode.value === 'rename' ? name.value : current.name,
          revision: current.revision,
          payload: current.payload,
          archived:
            mode.value === 'archive' ? !current.archived : current.archived,
          visibility: current.visibility,
        }),
      )
    }
    emit('changed')
    emit('close')
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <Modal open label="项目操作" @close="emit('close')"
  >
    <Form class="collab-dialog" @submit.prevent="save"
    >
      <Heading as="h2">{{ project.name }}</Heading
      ><Box v-if="project.canInvite" class="collab-actions"
      >
        <Button variant="secondary" @click="invite = true">邀请协作者</Button
        ><Button variant="secondary" @click="share = true"
        >
          分享链接
        </Button
        >
      </Box
      ><template v-if="project.canWrite"
      >
        <Select
          :value="mode"
          :options="actionOptions"
          aria-label="项目操作"
          @change="mode = $event"
        /><Field v-if="mode === 'rename'"
        >
          项目名称<TextField v-model="name" maxlength="200" />
        </Field
        ><template v-else-if="mode === 'transfer'"
        >
          <Field
          >
            归属<Select
              :value="team"
              :options="teamOptions"
              @change="team = $event" />
          </Field
          ><Field v-if="team"
          >
            可见性<Select
              :value="visibility"
              :options="[
                { value: 'private', label: '仅项目成员' },
                { value: 'team', label: '团队成员可查看' },
              ]"
              @change="
                visibility = $event as 'private' | 'team'
              " />
          </Field>
        </template
        ><Text v-else-if="mode === 'delete'"
        >
          确认永久删除此项目及全部文件、评论和快照？此操作无法撤销。
        </Text
        ><Text v-else>
          {{
            project.archived
              ? '恢复后可以继续编辑。'
              : '归档后项目将暂停协作与外部分享。'
          }}
        </Text
        ><Button type="submit" variant="primary" :disabled="busy">
          {{
            mode === 'delete' ? '确认永久删除' : '确认'
          }}
        </Button>
      </template
      ><Text v-if="error" role="alert">{{ error }}</Text
      ><Button variant="quiet" @click="emit('close')">关闭</Button>
    </Form
    >
  </Modal
  ><InviteDialog
    v-if="invite"
    :resource-url="`/api/projects/${project.id}`"
    :team="false"
    :allow-admin="false"
    @close="invite = false"
  /><ShareDialog
    v-if="share"
    :resource-url="`/api/projects/${project.id}`"
    @close="share = false"
  />
</template>
