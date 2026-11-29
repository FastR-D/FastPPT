import { createRouter, createWebHistory } from 'vue-router'

import {productAPI, type ProjectAccess} from './product/api'
const WorkspaceView = () => import('./views/WorkspaceView.vue')
import ProductView from './product/ProductView.vue'

export const router = createRouter({
  history: createWebHistory(),
  routes: [{path:'/shared/:token',component:()=>import('./product/SharedDeckView.vue')},{path:'/request-access/:projectId',component:()=>import('./product/AccessRequestView.vue')},{path:'/',component:ProductView},{path:'/login',component:ProductView},{path:'/panel',component:ProductView},{path:'/workspace',name:'workspace',component:WorkspaceView}],
})

router.beforeEach(async to => {
 if (to.path !== '/workspace') return true
 const id=typeof to.query.project==='string'?to.query.project:''
 if(!id)return '/panel'
 try{await productAPI('/api/session')}catch{return '/login?returnTo='+encodeURIComponent(to.fullPath)}
 try{const access=await productAPI<ProjectAccess>(`/api/projects/${encodeURIComponent(id)}/access`);return access.archived?'/panel':access.hasAccess?true:`/request-access/${encodeURIComponent(id)}`}catch{return '/panel'}
})
