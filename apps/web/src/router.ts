import { createRouter, createWebHistory } from 'vue-router'

import {productAPI, type ProductProject} from './product/api'
const WorkspaceView = () => import('./views/WorkspaceView.vue')
import ProductView from './product/ProductView.vue'

export const router = createRouter({
  history: createWebHistory(),
  routes: [{path:'/',component:ProductView},{path:'/login',component:ProductView},{path:'/panel',component:ProductView},{path:'/workspace',name:'workspace',component:WorkspaceView}],
})

router.beforeEach(async to => {
 if (to.path !== '/workspace') return true
 const id=typeof to.query.project==='string'?to.query.project:''
 if(!id)return '/panel'
 try{await productAPI('/api/session');const project=await productAPI<ProductProject>(`/api/projects/${encodeURIComponent(id)}`);return project.archived?'/panel':true}catch{return '/panel'}
})
