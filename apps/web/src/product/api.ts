export interface ProductUser{id:string;name:string;email:string;role:'user'|'admin';enabled:boolean;subject:string}
export interface ProductProject{id:string;name:string;revision:number;payload:Record<string,unknown>;archived:boolean;updatedAt:string}
export const projectId=()=>new URL(location.href).searchParams.get('project')??''
export function projectURL(path=''){const id=projectId();if(!id)throw new Error('请从管理台打开项目');return `/api/projects/${encodeURIComponent(id)}${path}`}
export async function productAPI<T=unknown>(path:string,init?:RequestInit):Promise<T>{const response=await fetch(path,{...init,headers:{'Content-Type':'application/json',...init?.headers}});const value: unknown=await response.json();if(!response.ok){const message=typeof value==='object'&&value!==null&&'error' in value&&typeof value.error==='string'?value.error:`请求失败 (${response.status})`;throw new Error(message)};return value as T}
export const putRecord=async(kind:string,id:string,revision:number,data:unknown)=>productAPI<{revision:number}>(projectURL(`/records/${kind}/${encodeURIComponent(id)}`),{method:'PUT',body:JSON.stringify({revision,data})})
export const records=async<T>(kind:string)=>productAPI<{id:string;revision:number;data:T}[]>(projectURL(`/records/${kind}`))
