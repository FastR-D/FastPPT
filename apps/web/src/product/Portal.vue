<script setup lang="ts">
import {Aside,Box,Button,Description,DescriptionList,Field,Footer,Form,Header,Heading,Link,List,ListItem,Main,Modal,Nav,Select,Table,TableBody,TableCell,TableHead,TableHeader,TableRow,Term,Text,TextField} from '@fastrd/ui-vue'
import {computed,onMounted,ref} from 'vue'
import {productAPI,type ProductUser,type ProductProject} from './api'
import ProductIcon from './ProductIcon.vue'
import './portal.css'
import './product-font'
import {isDark as dark,toggleColorMode} from '../color-mode'
const props=defineProps<{name:string;description:string;kind:'figure'|'ppt'}>()
type Tab='projects'|'archive'|'account'|'users'|'settings'|'audit'
const user=ref<ProductUser|null>(null),projects=ref<ProductProject[]>([]),users=ref<ProductUser[]>([]),audit=ref<{id:number;action:string;target:string;createdAt:string}[]>([])
const registration=ref(true),error=ref(''),notice=ref(''),loading=ref(true),busy=ref(false),projectName=ref(''),tab=ref<Tab>('projects'),search=ref(''),sort=ref('recent'),createOpen=ref(false)
const landing=computed(()=>location.pathname==='/'),login=computed(()=>location.pathname==='/login')
const loginURL='/api/auth/fastcas/login?returnTo='+encodeURIComponent('/panel')
const noun=computed(()=>props.kind==='figure'?'图件':'演示文稿')
const title=computed(()=>({projects:'我的项目',archive:'已归档',account:'账户信息',users:'用户与权限',settings:'站点设置',audit:'管理审计'})[tab.value])
const activeCount=computed(()=>projects.value.filter(p=>!p.archived).length),archivedCount=computed(()=>projects.value.filter(p=>p.archived).length)
const visibleProjects=computed(()=>projects.value.filter(p=>p.archived===(tab.value==='archive')&&p.name.toLowerCase().includes(search.value.trim().toLowerCase())).sort((a,b)=>sort.value==='name'?a.name.localeCompare(b.name,'zh-CN'):Date.parse(b.updatedAt)-Date.parse(a.updatedAt)))
const visibleUsers=computed(()=>users.value.filter(u=>(u.name+' '+u.email).toLowerCase().includes(search.value.trim().toLowerCase())))
const features=computed(()=>props.kind==='figure'?[
 {icon:'figure',title:'图形编辑',text:'组合结构、连线与标注，精细调整论文图件。'},
 {icon:'spark',title:'AI 绘图',text:'描述研究思路，预览生成结果，再确认采用。'},
 {icon:'layout',title:'素材与样式',text:'复用图形素材，让一组图保持一致的表达。'},
 {icon:'download',title:'导出与保存',text:'导出 SVG、PNG，随时回到项目继续编辑。'},
]:[
 {icon:'ppt',title:'内容与预览',text:'编辑演示内容，同步查看每一页的效果。'},
 {icon:'spark',title:'AI 创作',text:'梳理研究材料，生成初稿，逐页审阅与修改。'},
 {icon:'layout',title:'主题与版式',text:'选择合适的主题，保持整份演示的一致风格。'},
 {icon:'download',title:'可编辑导出',text:'导出可继续编辑的 PPTX，用于下一次汇报。'},
])
const date=(value:string)=>new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}).format(new Date(value))
function changeTab(value:Tab){tab.value=value;search.value='';notice.value='';error.value=''}
async function loadAdmin(){if(user.value?.role!=='admin')return;const [u,s,a]=await Promise.all([productAPI<ProductUser[]>('/api/admin/users'),productAPI<{registration:boolean}>('/api/admin/settings'),productAPI<typeof audit.value>('/api/admin/audit')]);users.value=u;registration.value=s.registration;audit.value=a}
async function refresh(){try{user.value=await productAPI<ProductUser>('/api/session');if(!landing.value&&!login.value){projects.value=await productAPI<ProductProject[]>('/api/projects');await loadAdmin()}}catch(e){if(user.value)error.value=(e as Error).message}finally{loading.value=false}}
async function action(work:()=>Promise<void>){if(busy.value)return;busy.value=true;error.value='';notice.value='';try{await work()}catch(e){error.value=(e as Error).message}finally{busy.value=false}}
function create(){void action(async()=>{const p=await productAPI<ProductProject>('/api/projects',{method:'POST',body:JSON.stringify({name:projectName.value.trim()||`未命名${noun.value}`})});location.assign(`/workspace?project=${encodeURIComponent(p.id)}`)})}
function archive(project:ProductProject){void action(async()=>{const current=await productAPI<ProductProject>(`/api/projects/${project.id}`);await productAPI(`/api/projects/${project.id}`,{method:'PUT',body:JSON.stringify({name:current.name,revision:current.revision,payload:current.payload,archived:!current.archived})});projects.value=await productAPI<ProductProject[]>('/api/projects');notice.value=project.archived?'项目已恢复':'项目已归档'})}
function updateUser(item:ProductUser,role:ProductUser['role'],enabled:boolean){void action(async()=>{await productAPI(`/api/admin/users/${item.id}`,{method:'PATCH',body:JSON.stringify({role,enabled})});await loadAdmin();notice.value='用户权限已更新'})}
function saveSettings(){void action(async()=>{await productAPI('/api/admin/settings',{method:'PUT',body:JSON.stringify({registration:registration.value})});await loadAdmin();notice.value='设置已保存'})}
function logout(){void action(async()=>{await productAPI('/api/auth/logout',{method:'POST',body:'{}'});location.assign('/')})}
function auditLabel(action:string){return ({'user.update':'更新用户权限','settings.update':'更新站点设置','user.disable':'停用用户','user.role':'调整用户角色'} as Record<string,string>)[action]||action}
onMounted(refresh)
</script>
<template>
  <Box class="product-shell" :class="{'product-public':landing||login}">
    <Header class="product-header">
      <Link class="product-wordmark" href="/"><Text class="product-brand-symbol"><ProductIcon :name="kind" :size="20" /></Text><Text>{{ name }}</Text></Link>
      <Nav aria-label="产品导航" class="product-header-actions">
        <Link class="product-family-link" href="https://fastrd.io">FastResearch <Text aria-hidden="true">↗</Text></Link>
        <Button variant="quiet" size="sm" class="product-icon-button" :aria-label="dark?'切换浅色模式':'切换深色模式'" :aria-pressed="dark" @click="toggleColorMode"><ProductIcon :name="dark?'sun':'moon'" :size="17" /></Button>
        <Link v-if="landing||login" class="product-header-login" :href="user?'/panel':'/login'">{{ user?'我的项目':'登录' }}</Link>
        <Button v-else-if="user" variant="quiet" size="sm" class="product-account-button" @click="changeTab('account')"><Text class="product-avatar">{{ (user.name||'U').slice(0,1) }}</Text><Text>{{ user.name||'我的账户' }}</Text></Button>
      </Nav>
    </Header>
    <Main v-if="landing" class="product-landing">
      <Box as="section" class="product-introduction">
        <Text as="p" class="product-category">{{ kind==='figure'?'科研绘图工作区':'研究演示工作区' }}</Text>
        <Heading as="h1">{{ kind==='figure'?'把研究想法，':'把研究成果，' }}<Box as="br" />{{ kind==='figure'?'画清楚。':'讲清楚。' }}</Heading>
        <Text as="p" class="product-description">{{ kind==='figure'?'将科研图形、素材与 AI 绘图放在同一个工作区。':'将内容编辑、主题预览与 AI 创作放在同一个工作区。' }}</Text>
        <Box class="product-start"><Link class="product-primary-link" :href="user?'/panel':'/login'">进入工作区 <ProductIcon name="arrow" :size="17" /></Link><Text>登录后创建项目，或继续上一次的创作。</Text></Box>
        <Box class="product-formats"><Text><ProductIcon :name="kind==='figure'?'figure':'file'" :size="16" />{{ kind==='figure'?'可编辑图形':'Slidev 内容' }}</Text><Text><ProductIcon name="download" :size="16" />{{ kind==='figure'?'SVG · PNG':'可编辑 PPTX' }}</Text></Box>
      </Box>
      <Aside class="product-tools" aria-label="产品功能"><Header><Text class="product-dot" /><Heading as="h2">{{ kind==='figure'?'绘图工具':'演示工具' }}</Heading><Text>同一个工作区</Text></Header><List><ListItem v-for="feature in features" :key="feature.title"><ProductIcon :name="feature.icon" :size="21" /><Box><Heading as="h3">{{ feature.title }}</Heading><Text as="p">{{ feature.text }}</Text></Box></ListItem></List><Text as="p" class="product-review-note"><ProductIcon name="check" :size="15" />AI 生成结果由你审阅，再用于研究表达。</Text></Aside>
    </Main>
    <Main v-else-if="login||(!loading&&!user)" class="product-auth">
      <Box as="section" class="product-auth-card"><Text class="product-auth-mark"><ProductIcon :name="kind" :size="28" /></Text><Heading as="h1">{{ user?'继续你的创作':`登录 ${name}` }}</Heading><Text as="p">{{ user?'你的项目已经准备好了。':'一个 FastCAS 账户，连接你的研究工具。' }}</Text><Link class="product-primary-link" :href="user?'/panel':loginURL"><ProductIcon :name="user?'arrow':'shield'" :size="18" />{{ user?'进入我的项目':'通过 FastCAS 登录' }}</Link><Box class="product-auth-note"><ProductIcon name="shield" :size="15" /><Text>首次登录将为你创建本站账户<Box as="br" />项目随账户保存，仅对你授权的用户开放。</Text></Box><Link class="product-back-link" href="/">返回产品首页</Link></Box>
    </Main>
    <Main v-else class="product-panel">
      <Aside class="product-sidebar">
        <Box class="product-create-action"><Button variant="primary" :disabled="loading" @click="createOpen=true"><ProductIcon name="plus" :size="17" />新建项目</Button></Box>
        <Text as="p" class="product-nav-label">项目</Text><Nav class="product-side-nav" aria-label="管理台导航">
          <Button variant="quiet" :aria-current="tab==='projects'?'page':undefined" @click="changeTab('projects')"><ProductIcon name="folder" /><Text>我的项目</Text><Text as="small">{{ activeCount }}</Text></Button>
          <Button variant="quiet" :aria-current="tab==='archive'?'page':undefined" @click="changeTab('archive')"><ProductIcon name="archive" /><Text>已归档</Text><Text as="small">{{ archivedCount }}</Text></Button>
          <template v-if="user?.role==='admin'"><Box class="product-nav-divider" /><Text as="p" class="product-nav-label">管理</Text><Button variant="quiet" :aria-current="tab==='users'?'page':undefined" @click="changeTab('users')"><ProductIcon name="users" /><Text>用户与权限</Text></Button><Button variant="quiet" :aria-current="tab==='settings'?'page':undefined" @click="changeTab('settings')"><ProductIcon name="settings" /><Text>站点设置</Text></Button><Button variant="quiet" :aria-current="tab==='audit'?'page':undefined" @click="changeTab('audit')"><ProductIcon name="clock" /><Text>管理审计</Text></Button></template>
        </Nav>
        <Box class="product-sidebar-bottom"><Button variant="quiet" :aria-current="tab==='account'?'page':undefined" @click="changeTab('account')"><ProductIcon name="user" />账户信息</Button><Text>{{ name }} <Text>FastResearch</Text></Text></Box>
      </Aside>
      <Box as="section" class="product-content">
        <Header class="product-section-title"><Box><Heading as="h1">{{ title }}</Heading><Text v-if="tab==='projects'||tab==='archive'" class="product-count">{{ tab==='archive'?archivedCount:activeCount }}</Text></Box><Text as="p">{{ tab==='projects'?`管理与继续你的${noun}`:tab==='archive'?'已归档项目可以随时恢复':tab==='users'?'管理本站账户的访问权限':tab==='settings'?'管理产品的登录与注册方式':tab==='audit'?'查看本站管理员的操作记录':'管理你的账户与登录信息' }}</Text></Header>
        <Text v-if="error" as="p" role="alert" class="product-error">{{ error }}</Text><Text v-if="notice" as="p" role="status" class="product-notice"><ProductIcon name="check" :size="16" />{{ notice }}</Text>
        <Box v-if="loading" class="product-skeleton" role="status" aria-label="正在加载账户"><Box as="i" /><Box as="i" /><Box as="i" /><Text>正在加载…</Text></Box>
        <template v-else-if="user">
          <template v-if="tab==='projects'||tab==='archive'">
            <Box class="product-toolbar"><Field class="product-search"><ProductIcon name="search" :size="16" /><TextField v-model="search" aria-label="搜索项目" placeholder="搜索项目" /></Field><Select :value="sort" :options="[{value:'recent',label:'最近更新'},{value:'name',label:'名称排序'}]" aria-label="项目排序" @change="sort=$event" /></Box>
            <Box class="product-table-wrap"><Table class="product-project-table"><TableHead><TableRow><TableHeader>项目名称</TableHeader><TableHeader>类型</TableHeader><TableHeader>最近更新</TableHeader><TableHeader><Text class="product-sr-only">项目操作</Text></TableHeader></TableRow></TableHead><TableBody><TableRow v-for="project in visibleProjects" :key="project.id"><TableCell><Link v-if="!project.archived" class="product-project-link" :href="`/workspace?project=${project.id}`"><Text class="product-file-icon"><ProductIcon :name="kind" :size="21" /></Text><Text><Text as="strong">{{ project.name }}</Text><Text as="small">个人项目</Text></Text></Link><Box v-else class="product-project-link"><Text class="product-file-icon"><ProductIcon name="archive" :size="21" /></Text><Text><Text as="strong">{{ project.name }}</Text><Text as="small">已归档</Text></Text></Box></TableCell><TableCell><Text class="product-type-label">{{ noun }}</Text></TableCell><TableCell class="product-date">{{ date(project.updatedAt) }}</TableCell><TableCell class="product-row-actions"><Button variant="quiet" size="sm" :disabled="busy" @click="archive(project)"><ProductIcon :name="project.archived?'folder':'archive'" :size="15" />{{ project.archived?'恢复项目':'归档' }}</Button><Link v-if="!project.archived" class="product-open-link" :href="`/workspace?project=${project.id}`" :aria-label="`打开 ${project.name}`"><ProductIcon name="arrow" :size="17" /></Link></TableCell></TableRow></TableBody></Table></Box>
            <Box v-if="!visibleProjects.length" class="product-empty"><Text><ProductIcon :name="tab==='archive'?'archive':'folder'" :size="30" /></Text><Heading as="h2">{{ search?'没有匹配的项目':tab==='archive'?'暂无归档项目':'从第一个项目开始' }}</Heading><Text as="p">{{ search?'试试其他关键词。':tab==='archive'?'归档后的项目会显示在这里。':`新建一个项目，开始你的${noun}创作。` }}</Text><Button v-if="search" variant="quiet" @click="search=''">清除搜索</Button><Button v-else-if="tab==='projects'" variant="primary" @click="createOpen=true"><ProductIcon name="plus" :size="16" />新建项目</Button></Box>
            <Box v-else class="product-list-footer">共 {{ visibleProjects.length }} 个项目</Box>
          </template>
          <template v-else-if="tab==='account'"><Box as="section" class="product-account-card"><Header><Text class="product-avatar product-avatar-large">{{ (user.name||'U').slice(0,1) }}</Text><Box><Heading as="h2">{{ user.name||'研究者' }}</Heading><Text class="product-badge">{{ user.role==='admin'?'站点管理员':'用户' }}</Text></Box></Header><DescriptionList><Box><Term>邮箱</Term><Description>{{ user.email||'未提供' }}</Description></Box><Box><Term>登录方式</Term><Description><ProductIcon name="shield" :size="16" />FastCAS</Description></Box><Box><Term>账户状态</Term><Description><Text class="product-status-dot" />正常</Description></Box></DescriptionList><Footer><Button variant="quiet" :disabled="busy" @click="logout"><ProductIcon name="logout" :size="16" />退出登录</Button></Footer></Box></template>
          <template v-else-if="tab==='users'&&user.role==='admin'"><Box class="product-toolbar"><Field class="product-search"><ProductIcon name="search" :size="16" /><TextField v-model="search" aria-label="搜索用户" placeholder="搜索姓名或邮箱" /></Field><Text class="product-total-label">{{ users.length }} 位用户</Text></Box><Box class="product-table-wrap"><Table><TableHead><TableRow><TableHeader>用户</TableHeader><TableHeader>角色</TableHeader><TableHeader>状态</TableHeader><TableHeader>管理操作</TableHeader></TableRow></TableHead><TableBody><TableRow v-for="item in visibleUsers" :key="item.id"><TableCell><Box class="product-user-cell"><Text class="product-avatar">{{ (item.name||'U').slice(0,1) }}</Text><Box><Text as="strong">{{ item.name||'未填写姓名' }}<Text v-if="item.id===user.id" class="product-self">你</Text></Text><Text as="small">{{ item.email||'未提供邮箱' }}</Text></Box></Box></TableCell><TableCell><Text class="product-badge" :class="{'product-badge-admin':item.role==='admin'}">{{ item.role==='admin'?'管理员':'用户' }}</Text></TableCell><TableCell><Text class="product-status" :class="{'product-disabled':!item.enabled}"><Box as="i" />{{ item.enabled?'正常':'已停用' }}</Text></TableCell><TableCell class="product-user-actions"><Button size="sm" variant="quiet" :disabled="busy||item.id===user.id" @click="updateUser(item,item.role==='admin'?'user':'admin',item.enabled)">{{ item.role==='admin'?'设为用户':'设为管理员' }}</Button><Button size="sm" variant="quiet" :disabled="busy||item.id===user.id" @click="updateUser(item,item.role,!item.enabled)">{{ item.enabled?'停用':'启用' }}</Button></TableCell></TableRow></TableBody></Table></Box><Text v-if="!visibleUsers.length" as="p" class="product-small-empty">没有匹配的用户。</Text><Text as="p" class="product-help">停用账户会撤销其当前会话。当前账户的权限需要由其他管理员调整。</Text></template>
          <template v-else-if="tab==='settings'&&user.role==='admin'"><Form class="product-settings-card" @submit.prevent="saveSettings"><Header><ProductIcon name="shield" :size="20" /><Box><Heading as="h2">登录与注册</Heading><Text as="p">使用 FastCAS 统一身份认证。</Text></Box></Header><Field class="product-setting-row"><Text><Text as="strong">允许新用户加入</Text><Text as="small">新的 FastCAS 用户首次登录时，可以创建本站账户。</Text></Text><TextField v-model="registration" type="checkbox" aria-label="允许新 FastCAS 用户注册本站账户" /></Field><Footer><Button type="submit" variant="primary" :disabled="busy">保存设置</Button></Footer></Form></template>
          <template v-else-if="tab==='audit'&&user.role==='admin'"><Box v-if="!audit.length" class="product-empty"><Text><ProductIcon name="clock" :size="30" /></Text><Heading as="h2">暂无管理记录</Heading><Text as="p">账户权限和站点设置的变更会记录在这里。</Text></Box><Box v-else class="product-table-wrap"><Table><TableHead><TableRow><TableHeader>时间</TableHeader><TableHeader>操作</TableHeader><TableHeader>目标</TableHeader></TableRow></TableHead><TableBody><TableRow v-for="row in audit" :key="row.id"><TableCell class="product-date">{{ date(row.createdAt) }}</TableCell><TableCell>{{ auditLabel(row.action) }}</TableCell><TableCell class="product-audit-target" :title="row.target">{{ row.target }}</TableCell></TableRow></TableBody></Table></Box></template>
        </template>
      </Box>
    </Main>
    <Footer v-if="landing||login" class="product-footer"><Text>{{ name }}</Text><Text>{{ kind==='figure'?'Figure · SVG · AI':'Slidev · PPTX · AI' }}</Text></Footer>
    <Modal :open="createOpen" label="新建项目" @close="createOpen=false"><Form class="product-create-dialog" @submit.prevent="create"><Header><Box><ProductIcon :name="kind" :size="22" /><Heading as="h2">新建项目</Heading></Box><Button variant="quiet" size="sm" class="product-icon-button" aria-label="关闭" @click="createOpen=false"><ProductIcon name="close" /></Button></Header><Text as="p">给你的{{ noun }}项目起个名字。</Text><Field for="project-name">新项目</Field><TextField id="project-name" v-model="projectName" maxlength="100" placeholder="例如：课题进展汇报" autofocus /><Text v-if="error" as="p" role="alert" class="product-error">{{ error }}</Text><Footer><Button variant="quiet" :disabled="busy" @click="createOpen=false">取消</Button><Button type="submit" variant="primary" :disabled="busy">{{ busy?'正在创建…':'创建项目' }}</Button></Footer></Form></Modal>
  </Box>
</template>
