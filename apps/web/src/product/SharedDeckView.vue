<script setup lang="ts">
import {
  Aside,
  Box,
  Button,
  Field,
  Form,
  Heading,
  Main,
  Select,
  Text,
  TextArea,
  TextField,
} from '@fastrd/ui-vue'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRoute } from 'vue-router'
import { parseSlidevDocument } from '@fastppt/markdown/parser'
import ActionLink from '../components/ui/ActionLink.vue'
import { productAPI, jsonRequest } from './api'
import type { CommentThread } from './api'
import './collaboration.css'
interface SharedDeck {
  share: { permission: 'read' | 'comment'; label: string }
  project: { id: string; name: string; updatedAt: string }
  files: {
    path: string
    content: string
    isBinary: boolean
    sizeBytes: number
  }[]
  comments: CommentThread[]
}
const route = useRoute(),
  url = `/api/shared/${encodeURIComponent(String(route.params.token))}`,
  deck = ref<SharedDeck>(),
  selected = ref(''),
  guestName = ref(''),
  body = ref(''),
  replyTo = ref(''),
  error = ref(''),
  busy = ref(false)
const file = computed(() =>
    deck.value?.files.find((f) => f.path === selected.value),
  ),
  slides = computed(() => {
    if (!file.value || file.value.isBinary || !file.value.path.endsWith('.md'))
      return []
    try {
      return parseSlidevDocument(file.value.content).map((s) => s.raw)
    } catch {
      return []
    }
  })
let timer: ReturnType<typeof setInterval> | undefined
async function load() {
  try {
    deck.value = await productAPI<SharedDeck>(url)
    if (!selected.value)
      selected.value =
        deck.value.files.find((f) => f.path === 'slides.md')?.path ??
        deck.value.files[0]?.path ??
        ''
    error.value = ''
  } catch (e) {
    error.value = (e as Error).message
    deck.value = undefined
  }
}
async function post() {
  busy.value = true
  try {
    await productAPI(
      `${url}/comments`,
      jsonRequest('POST', {
        guestName: guestName.value,
        body: body.value,
        threadId: replyTo.value,
        targetType: selected.value ? 'file' : 'project',
        targetRef: selected.value ? { path: selected.value } : {},
      }),
    )
    body.value = ''
    replyTo.value = ''
    await load()
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}
onMounted(async () => {
  await load()
  timer = setInterval(() => {
    void load()
  }, 15000)
})
onUnmounted(() => {
  if (timer) clearInterval(timer)
})
</script>
<template>
  <Main class="collab-public"
  >
    <ActionLink variant="quiet" href="/">FastPPT</ActionLink
    ><Text v-if="error" as="p" role="alert" class="collab-error">
      {{
        error
      }}
    </Text
    ><template v-if="deck"
    >
      <Heading as="h1">{{ deck.project.name }}</Heading
      ><Text
      >
        {{ deck.share.label }} · 更新于
        {{ new Date(deck.project.updatedAt).toLocaleString() }}
      </Text
      ><Box class="collab-public-grid"
      >
        <Box
        >
          <Select
            :value="selected"
            :options="deck.files.map((f) => ({ value: f.path, label: f.path }))"
            aria-label="项目文件"
            @change="selected = $event"
          /><template v-if="slides.length"
          >
            <Box
              v-for="(slide, index) in slides"
              :key="index"
              class="collab-slide"
            >
              <Heading as="h2">第 {{ index + 1 }} 页</Heading
              ><Text class="collab-code">{{ slide }}</Text>
            </Box
            >
          </template
          ><Box
            v-else-if="file && !file.isBinary"
            as="pre"
            class="collab-slide"
          >
            {{ file.content }}
          </Box
          ><Text v-else-if="file" as="p"
          >
            二进制资源：{{ file.path }}（{{ file.sizeBytes }} 字节）
          </Text
          ><Text v-else as="p">项目暂无文件。</Text>
        </Box
        ><Aside
        >
          <Heading as="h2">外部反馈</Heading
          ><Box
            v-for="thread in deck.comments"
            :key="thread.id"
            class="collab-thread"
          >
            <Text class="collab-muted"
            >
              {{ thread.targetRef.path || '整个项目' }} ·
              {{ thread.status === 'resolved' ? '已解决' : '未解决' }}
            </Text
            ><Box v-for="message in thread.messages" :key="message.id"
            >
              <Text as="strong">{{ message.name || '协作者' }}</Text
              ><Text as="p">{{ message.body }}</Text>
            </Box
            ><Button
              v-if="deck.share.permission === 'comment'"
              variant="quiet"
              @click="replyTo = thread.id"
            >
              回复此讨论
            </Button
            >
          </Box
          ><Form
            v-if="deck.share.permission === 'comment'"
            class="collab-form"
            @submit.prevent="post"
          >
            <Heading as="h3">{{ replyTo ? '回复讨论' : '添加反馈' }}</Heading
            ><Button v-if="replyTo" variant="quiet" @click="replyTo = ''"
            >
              改为新讨论
            </Button
            ><Field
            >
              访客姓名<TextField v-model="guestName" maxlength="100" />
            </Field
            ><Field>反馈内容<TextArea v-model="body" maxlength="20000" /></Field
            ><Button
              type="submit"
              variant="primary"
              :disabled="busy || !body.trim() || !guestName.trim()"
            >
              提交反馈
            </Button
            >
          </Form
          ><Text v-else>此链接仅允许查看。</Text>
        </Aside
        >
      </Box
      >
    </template
    >
  </Main
  >
</template>
