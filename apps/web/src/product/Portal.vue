<script setup lang="ts">
import {Alert,Aside,Avatar,Badge,Box,Button,Card,CardBody,CardFooter,CardHeader,Description,Divider,EmptyState,DescriptionList,Field,Footer,Form,Header,Heading,Link,List,ListItem,Main,Modal,ModalBody,Nav,Select,Skeleton,Switch,Table,TableBody,TableCell,TableHead,TableHeader,TableRow,Term,Text,TextField} from '@fastrd/ui-vue'
import {computed,onMounted,ref} from 'vue'
import {productAPI,type ProductUser,type ProductProject} from './api'
import ActionLink from '../components/ui/ActionLink.vue'
import ProductIcon from './ProductIcon.vue'
import TeamsPanel from './TeamsPanel.vue'
import ProjectActionModal from './ProjectActionModal.vue'
import {roleLabel} from './api'
import type {Team} from './api'
import HarnessSettings from './HarnessSettings.vue'
import './portal.css'
import {loadProductFont} from './product-font'
import {isDark as dark,toggleColorMode} from '../color-mode'
const props=defineProps<{name:string;description:string;kind:'figure'|'ppt'}>()
type Tab='projects'|'archive'|'personal'|'team'|'shared'|'site'|'teams'|'account'|'users'|'settings'|'audit'|'harness'
const teams=ref<Team[]>([]),teamId=ref(''),visibility=ref('private'),selectedProject=ref<ProductProject>()
const projectTabs=[{id:'projects' as const,label:'全部项目'},{id:'personal' as const,label:'个人项目'},{id:'team' as const,label:'团队项目'},{id:'shared' as const,label:'共享给我'},{id:'archive' as const,label:'已归档'},{id:'site' as const,label:'全站项目'}]
const isProjectTab=computed(()=>projectTabs.some(t=>t.id===tab.value))
function inScope(p:ProductProject,scope:string){if(scope==='site')return true;if(scope==='archive')return p.archived;if(p.archived)return false;return scope==='projects'||scope==='personal'&&p.ownerId===user.value?.id&&!p.teamId||scope==='team'&&Boolean(p.teamId)||scope==='shared'&&p.ownerId!==user.value?.id}
const teamOptions=computed(()=>[{value:'',label:'个人项目'},...teams.value.filter(t=>t.myRole!=='member').map(t=>({value:t.id,label:t.name}))])
async function refreshProjects(){projects.value=await productAPI<ProductProject[]>('/api/projects?scope=all');teams.value=await productAPI<Team[]>('/api/teams')}
const user=ref<ProductUser|null>(null),projects=ref<ProductProject[]>([]),users=ref<ProductUser[]>([]),audit=ref<{id:number;action:string;target:string;createdAt:string}[]>([])
const registration=ref(true),error=ref(''),notice=ref(''),loading=ref(true),busy=ref(false),projectName=ref(''),tab=ref<Tab>('projects'),search=ref(''),sort=ref('recent'),createOpen=ref(false)
const landing=computed(()=>location.pathname==='/'),login=computed(()=>location.pathname==='/login')
const loginURL='/api/auth/fastcas/login?returnTo='+encodeURIComponent(location.pathname==='/panel'?location.pathname+location.search:new URL(location.href).searchParams.get('returnTo')||'/panel')
const noun=computed(()=>props.kind==='figure'?'图件':'演示文稿')
const title=computed(()=>({projects:'全部项目',personal:'个人项目',team:'团队项目',shared:'共享给我',site:'全站项目',teams:'团队与协作',archive:'已归档',account:'账户信息',users:'用户与权限',settings:'站点设置',audit:'管理审计',harness:'Harness'})[tab.value])
const visibleProjects=computed(()=>projects.value.filter(p=>inScope(p,tab.value)&&p.name.toLowerCase().includes(search.value.trim().toLowerCase())).sort((a,b)=>sort.value==='name'?a.name.localeCompare(b.name,'zh-CN'):Date.parse(b.updatedAt)-Date.parse(a.updatedAt)))
const visibleUsers=computed(()=>users.value.filter(u=>(u.name+' '+u.email).toLowerCase().includes(search.value.trim().toLowerCase())))
const features=computed(()=>props.kind==='figure'?[
 {icon:'figure',title:'图形编辑'},
 {icon:'spark',title:'AI 绘图'},
 {icon:'layout',title:'素材与样式'},
 {icon:'download',title:'导出与保存'},
]:[
 {icon:'ppt',title:'内容与预览'},
 {icon:'spark',title:'AI 创作'},
 {icon:'layout',title:'主题与版式'},
 {icon:'download',title:'可编辑导出'},
])
const dateFormat = new Intl.DateTimeFormat('zh-CN', { year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit' })
const date = (value: string) => dateFormat.format(new Date(value))
function changeTab(value:Tab){tab.value=value;search.value='';notice.value='';error.value=''}
async function loadAdmin(){if(user.value?.role!=='admin')return;const [u,s,a]=await Promise.all([productAPI<ProductUser[]>('/api/admin/users'),productAPI<{registration:boolean}>('/api/admin/settings'),productAPI<typeof audit.value>('/api/admin/audit')]);users.value=u;registration.value=s.registration;audit.value=a}
async function refresh(){try{user.value=await productAPI<ProductUser>('/api/session');if(!landing.value&&!login.value){const invite=new URL(location.href).searchParams.get('invite');if(invite){await productAPI(`/api/invitations/${encodeURIComponent(invite)}/accept`,{method:'POST',body:'{}'});notice.value='已接受邀请';history.replaceState(null,'','/panel')}await refreshProjects();await loadAdmin()}}catch(e){if(user.value)error.value=(e as Error).message}finally{loading.value=false}}
async function action(work:()=>Promise<void>){if(busy.value)return;busy.value=true;error.value='';notice.value='';try{await work()}catch(e){error.value=(e as Error).message}finally{busy.value=false}}
function create(){void action(async()=>{const p=await productAPI<ProductProject>('/api/projects',{method:'POST',body:JSON.stringify({name:projectName.value.trim()||`未命名${noun.value}`,teamId:teamId.value,visibility:visibility.value})});location.assign(`/workspace?project=${encodeURIComponent(p.id)}`)})}
function updateUser(item:ProductUser,role:ProductUser['role'],enabled:boolean){void action(async()=>{await productAPI(`/api/admin/users/${item.id}`,{method:'PATCH',body:JSON.stringify({role,enabled})});await loadAdmin();notice.value='用户权限已更新'})}
function saveSettings(){void action(async()=>{await productAPI('/api/admin/settings',{method:'PUT',body:JSON.stringify({registration:registration.value})});await loadAdmin();notice.value='设置已保存'})}
function logout(){void action(async()=>{await productAPI('/api/auth/logout',{method:'POST',body:'{}'});location.assign('/')})}
function auditLabel(action:string){return ({'user.update':'更新用户权限','settings.update':'更新站点设置','user.disable':'停用用户','user.role':'调整用户角色'} as Record<string,string>)[action]||action}
onMounted(() => { loadProductFont(); void refresh() })
</script>
<template>
  <Box class="product-shell" :class="{'product-public':landing||login}">
    <Header class="product-header">
      <Link class="product-wordmark" href="/"><Text class="product-brand-symbol"><ProductIcon :name="kind" :size="20" /></Text><Text>{{ name }}</Text></Link>
      <Nav aria-label="产品导航" class="product-header-actions">
        <Button variant="icon" size="sm" :aria-label="dark?'切换浅色模式':'切换深色模式'" :aria-pressed="dark" @click="toggleColorMode"><ProductIcon :name="dark?'sun':'moon'" :size="17" /></Button>
        <ActionLink v-if="!user || landing || login" :href="user?'/panel':'/login'">{{ user?'我的项目':'登录' }}</ActionLink>
        <Button v-else-if="user" variant="quiet" size="sm" class="product-account-button" @click="changeTab('account')"><Avatar :name="user.name || '账户'" size="sm" /><Text>{{ user.name||'我的账户' }}</Text></Button>
      </Nav>
    </Header>
    <Main v-if="landing" class="product-landing">
      <Box as="section" class="product-introduction">
        <Heading as="h1">{{ kind==='figure'?'把研究想法，':'把研究成果，' }}<Box as="br" />{{ kind==='figure'?'画清楚。':'讲清楚。' }}</Heading>
        <Text as="p" class="product-description">{{ kind==='figure'?'将科研图形、素材与 AI 绘图放在同一个工作区。':'将内容编辑、主题预览与 AI 创作放在同一个工作区。' }}</Text>
        <Box class="product-start"><ActionLink variant="primary" :href="user?'/panel':'/login'">进入工作区 <ProductIcon name="arrow" :size="17" /></ActionLink></Box>
      </Box>
      <Card class="product-tools" aria-label="产品功能"><CardHeader><Heading as="h2">{{ kind==='figure'?'绘图工具':'演示工具' }}</Heading></CardHeader><CardBody><List><ListItem v-for="feature in features" :key="feature.title"><ProductIcon :name="feature.icon" :size="21" /><Box><Heading as="h3">{{ feature.title }}</Heading></Box></ListItem></List></CardBody></Card>
    </Main>
    <Main v-else-if="login||(!loading&&!user)" class="product-auth">
      <Card class="product-auth-card"><Text class="product-auth-mark"><ProductIcon :name="kind" :size="28" /></Text><Heading as="h1">{{ user?'继续你的创作':`登录 ${name}` }}</Heading><ActionLink variant="primary" :href="user?'/panel':loginURL"><ProductIcon :name="user?'arrow':'shield'" :size="18" />{{ user?'进入我的项目':'通过 FastCAS 登录' }}</ActionLink><ActionLink variant="quiet" href="/">返回产品首页</ActionLink></Card>
    </Main>
    <Main v-else class="product-panel">
      <Aside class="product-sidebar">
        <Box class="product-create-action"><Button variant="primary" :disabled="loading" @click="createOpen=true"><ProductIcon name="plus" :size="17" />新建项目</Button></Box>
        <Nav class="product-side-nav" aria-label="管理台导航">
          <template v-for="item in projectTabs" :key="item.id"><Button v-if="item.id!=='site'||user?.role==='admin'" variant="quiet" :aria-current="tab===item.id?'page':undefined" @click="changeTab(item.id)"><ProductIcon name="folder" /><Text>{{ item.label }}</Text><Badge class="product-nav-count">{{ projects.filter(p=>inScope(p,item.id)).length }}</Badge></Button></template>
          <Divider class="product-nav-divider" /><Button variant="quiet" :aria-current="tab==='teams'?'page':undefined" @click="changeTab('teams')"><ProductIcon name="users" /><Text>团队与协作</Text></Button>
          <Button variant="quiet" :aria-current="tab==='harness'?'page':undefined" @click="changeTab('harness')"><ProductIcon name="settings" /><Text>Harness</Text></Button><template v-if="user?.role==='admin'"><Divider class="product-nav-divider" /><Button variant="quiet" :aria-current="tab==='users'?'page':undefined" @click="changeTab('users')"><ProductIcon name="users" /><Text>用户与权限</Text></Button><Button variant="quiet" :aria-current="tab==='settings'?'page':undefined" @click="changeTab('settings')"><ProductIcon name="settings" /><Text>站点设置</Text></Button><Button variant="quiet" :aria-current="tab==='audit'?'page':undefined" @click="changeTab('audit')"><ProductIcon name="clock" /><Text>管理审计</Text></Button></template>
        </Nav>
        <Box class="product-sidebar-bottom"><Button variant="quiet" :aria-current="tab==='account'?'page':undefined" @click="changeTab('account')"><ProductIcon name="user" />账户信息</Button></Box>
      </Aside>
      <Box as="section" class="product-content">
        <Header class="product-section-title"><Heading as="h1">{{ title }}</Heading></Header>
        <Alert v-if="error" tone="danger" class="product-error">{{ error }}</Alert><Alert v-if="notice" tone="success" class="product-notice">{{ notice }}</Alert>
        <Box v-if="loading" class="product-skeleton" aria-busy="true" role="status" aria-label="正在加载账户"><Skeleton /><Skeleton /><Skeleton /></Box>
        <template v-else-if="user">
          <template v-if="isProjectTab">
            <Box class="product-toolbar"><Field class="product-search"><ProductIcon name="search" :size="16" /><TextField v-model="search" aria-label="搜索项目" placeholder="搜索项目" /></Field><Select :value="sort" :options="[{value:'recent',label:'最近更新'},{value:'name',label:'名称排序'}]" aria-label="项目排序" @change="sort=$event" /></Box>
            <Box v-if="visibleProjects.length" class="fastui-table-scroll product-table-wrap"><Table class="product-project-table"><TableHead><TableRow><TableHeader>项目名称</TableHeader><TableHeader>归属</TableHeader><TableHeader>我的角色</TableHeader><TableHeader>最近更新</TableHeader><TableHeader>操作</TableHeader></TableRow></TableHead><TableBody><TableRow v-for="project in visibleProjects" :key="project.id"><TableCell><Link v-if="!project.archived" class="product-project-link" :href="`/workspace?project=${project.id}`"><Text class="product-file-icon"><ProductIcon :name="kind" :size="21" /></Text><Text><Text as="strong">{{ project.name }}</Text></Text></Link><Box v-else class="product-project-link"><Text class="product-file-icon"><ProductIcon name="archive" :size="21" /></Text><Text><Text as="strong">{{ project.name }}</Text></Text></Box></TableCell><TableCell><Text class="product-type-label">{{ project.teamName||'个人项目' }}</Text></TableCell><TableCell><Badge>{{ roleLabel(project.myRole) }}</Badge></TableCell><TableCell class="product-date">{{ date(project.updatedAt) }}</TableCell><TableCell class="product-row-actions"><Button v-if="project.canWrite||project.canInvite" variant="icon" size="sm" aria-label="管理项目" title="管理项目" @click="selectedProject=project"><ProductIcon name="settings" :size="16" /></Button></TableCell></TableRow></TableBody></Table></Box>
            <EmptyState v-else class="product-empty" :title="search?'没有匹配的项目':tab==='archive'?'暂无归档项目':'从第一个项目开始'"><Button v-if="search" variant="quiet" @click="search=''">清除搜索</Button><Button v-else-if="tab==='projects'" variant="primary" @click="createOpen=true"><ProductIcon name="plus" :size="16" />新建项目</Button></EmptyState>
          </template>
          <HarnessSettings v-else-if="tab==='harness'" /><TeamsPanel v-else-if="tab==='teams'" @changed="refreshProjects" /><template v-else-if="tab==='account'"><Card class="product-account-card"><CardHeader><Avatar :name="user.name || '研究者'" size="lg" /><Box><Heading as="h2">{{ user.name||'研究者' }}</Heading><Badge>{{ user.role==='admin'?'站点管理员':'用户' }}</Badge></Box></CardHeader><CardBody><DescriptionList><Box><Term>邮箱</Term><Description>{{ user.email||'未提供' }}</Description></Box><Box><Term>登录方式</Term><Description><ProductIcon name="shield" :size="16" />FastCAS</Description></Box><Box><Term>账户状态</Term><Description><Badge :tone="user.enabled ? 'success' : 'warning'">{{ user.enabled ? '正常' : '已停用' }}</Badge></Description></Box></DescriptionList></CardBody><CardFooter><Button variant="quiet" :disabled="busy" @click="logout"><ProductIcon name="logout" :size="16" />退出登录</Button></CardFooter></Card></template>
          <template v-else-if="tab==='users'&&user.role==='admin'"><Box class="product-toolbar"><Field class="product-search"><ProductIcon name="search" :size="16" /><TextField v-model="search" aria-label="搜索用户" placeholder="搜索姓名或邮箱" /></Field><Text class="product-total-label">{{ users.length }} 位用户</Text></Box><Box class="fastui-table-scroll product-table-wrap"><Table><TableHead><TableRow><TableHeader>用户</TableHeader><TableHeader>角色</TableHeader><TableHeader>状态</TableHeader><TableHeader>管理操作</TableHeader></TableRow></TableHead><TableBody><TableRow v-for="item in visibleUsers" :key="item.id"><TableCell><Box class="product-user-cell"><Avatar :name="item.name || item.email || '用户'" size="sm" /><Box><Text as="strong">{{ item.name||'未填写姓名' }}<Text v-if="item.id===user.id" class="product-self">你</Text></Text><Text as="small">{{ item.email||'未提供邮箱' }}</Text></Box></Box></TableCell><TableCell><Badge :tone="'info'">{{ item.role==='admin'?'管理员':'用户' }}</Badge></TableCell><TableCell><Badge :tone="item.enabled ? 'success' : 'warning'">{{ item.enabled?'正常':'已停用' }}</Badge></TableCell><TableCell class="product-user-actions"><Button size="sm" variant="quiet" :disabled="busy||item.id===user.id" @click="updateUser(item,item.role==='admin'?'user':'admin',item.enabled)">{{ item.role==='admin'?'设为用户':'设为管理员' }}</Button><Button size="sm" variant="quiet" :disabled="busy||item.id===user.id" @click="updateUser(item,item.role,!item.enabled)">{{ item.enabled?'停用':'启用' }}</Button></TableCell></TableRow></TableBody></Table></Box><EmptyState v-if="!visibleUsers.length" title="没有匹配的用户" /></template>
          <template v-else-if="tab==='settings'&&user.role==='admin'"><Card class="product-settings-card"><Form @submit.prevent="saveSettings"><CardHeader><ProductIcon name="shield" :size="20" /><Box><Heading as="h2">登录与注册</Heading></Box></CardHeader><CardBody><Field class="product-setting-row"><Text><Text as="strong">允许新用户加入</Text></Text><Switch v-model="registration" aria-label="允许新 FastCAS 用户注册本站账户" /></Field></CardBody><CardFooter><Button type="submit" variant="primary" :disabled="busy">保存设置</Button></CardFooter></Form></Card></template>
          <template v-else-if="tab==='audit'&&user.role==='admin'"><EmptyState v-if="!audit.length" class="product-empty" title="暂无管理记录" /><Box v-else class="fastui-table-scroll product-table-wrap"><Table><TableHead><TableRow><TableHeader>时间</TableHeader><TableHeader>操作</TableHeader><TableHeader>目标</TableHeader></TableRow></TableHead><TableBody><TableRow v-for="row in audit" :key="row.id"><TableCell class="product-date">{{ date(row.createdAt) }}</TableCell><TableCell>{{ auditLabel(row.action) }}</TableCell><TableCell class="product-audit-target" :title="row.target">{{ row.target }}</TableCell></TableRow></TableBody></Table></Box></template>
        </template>
      </Box>
    </Main>
    <ProjectActionModal v-if="selectedProject" :project="selectedProject" :teams="teams" @close="selectedProject=undefined" @changed="refreshProjects" />
    <Modal :open="createOpen" label="新建项目" @close="createOpen=false"><Form class="product-create-dialog" @submit.prevent="create"><Header><Box><ProductIcon :name="kind" :size="22" /><Heading as="h2">新建项目</Heading></Box><Button variant="icon" size="sm" aria-label="关闭" @click="createOpen=false"><ProductIcon name="close" /></Button></Header><ModalBody class="product-create-fields"><Field for="project-name">项目名称</Field><TextField id="project-name" v-model="projectName" maxlength="100" placeholder="例如：课题进展汇报" autofocus /><Field>归属<Select :value="teamId" :options="teamOptions" @change="teamId=$event" /></Field><Field v-if="teamId">可见性<Select :value="visibility" :options="[{value:'private',label:'仅项目成员'},{value:'team',label:'团队成员可查看'}]" @change="visibility=$event" /></Field><Alert v-if="error" tone="danger" class="product-error">{{ error }}</Alert></ModalBody><Footer><Button variant="quiet" :disabled="busy" @click="createOpen=false">取消</Button><Button type="submit" variant="primary" :disabled="busy">{{ busy?'正在创建…':'创建项目' }}</Button></Footer></Form></Modal>
  </Box>
</template>
