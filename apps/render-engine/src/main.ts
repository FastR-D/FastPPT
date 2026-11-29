import {createGateway} from '@fastppt/gateway/app'
import {loadGatewayConfig} from '@fastppt/config'
import type {HarnessAdapter} from '@fastppt/harness-core'
import type {HarnessKind,HarnessStatus} from '@fastppt/protocol'
import {createServer, request as httpRequest} from 'node:http'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
// Go owns identity, persistence, workspace access and Harness scheduling. This
// subprocess receives no identity/database credentials and only serves a private
// Unix socket inside the server-created project directory.
const socket=process.env.FASTPPT_RENDER_SOCKET
const workspace=process.env.FASTPPT_RENDER_WORKSPACE
if(!socket||!workspace)throw new Error('Render engine must be started by the Go service')
const unavailable=()=>Promise.reject(new Error('Harness execution belongs to the Go service'))
const capabilities={sessionHistory:false,sessionFork:false,approvals:false,commandExecution:false,fileEdits:false,mcp:false,skillDiscovery:false,perRunSkillInvocation:false,skillInvocationObservation:false,imageInput:false,structuredEvents:false}
function disabled(kind:HarnessKind):HarnessAdapter{return{kind,getStatus:async()=>({kind,status:'unavailable',compatible:false,capabilities,message:'Harness 由 Go 主服务管理'} as HarnessStatus),getCapabilities:async()=>capabilities,listSessions:unavailable,getSession:unavailable,createSession:unavailable,resumeSession:unavailable,async *sendMessage(){throw new Error('Harness execution belongs to Go')},cancelRun:unavailable,approveRequest:unavailable,dispose:async()=>{}}}
const config=loadGatewayConfig(['--workspace',workspace],workspace,{themesRoot:process.env.FASTPPT_THEMES_DIR!});config.port=0
const headlessEnabled=process.env.FASTPPT_HEADLESS_RENDER==='1'
const shutdown=new AbortController()
let running:Promise<void>|undefined,workerFailure:unknown
async function ensureHeadlessWorker(){
 if(!running){
  workerFailure=undefined
  const {runWorker}=await import('@fastppt/render-worker')
  const runtime=JSON.parse(await readFile(join(workspace!,'.fastppt/runtime/gateway.json'),'utf8')) as {renderToken:string;instanceId:string}
  running=runWorker({url:`http://127.0.0.1:${config.port}`,secret:runtime.renderToken,instanceId:runtime.instanceId,signal:shutdown.signal}).catch(error=>{workerFailure=error}).finally(()=>{running=undefined})
 }
 for(const deadline=Date.now()+15000;Date.now()<deadline;){
  if(workerFailure)throw workerFailure
  const response=await app.inject({method:'GET',url:'/api/v1/runtime/capabilities'})
  if(response.json<{workers:{provider:string}[]}>().workers.some(worker=>worker.provider==='headless'))return
  await new Promise(resolve=>setTimeout(resolve,100))
 }
 throw new Error('Headless render worker registration timed out')
}
const app=await createGateway(config,{harnesses:{codex:disabled('codex'),claude:disabled('claude')},watchThemes:false,renderOnly:true,ensureHeadlessWorker})
app.addHook('preHandler',async(request,reply)=>{if(!headlessEnabled&&['captureProvider','provider'].some(key=>(request.body as Record<string,unknown>|null)?.[key]==='headless'))await reply.code(503).send({error:{code:'HEADLESS_RENDER_DISABLED',message:'请在工作台打开预览，使用浏览器完成导出。',retryable:false}})})
app.addHook('onRequest',async(request,reply)=>{if(/^\/api\/v1\/(sessions|harnesses|approvals|managed|workspace)(\/|$)/.test(request.url))await reply.code(403).send({error:'Control-plane operation is not available in the render engine'})})
await app.listen({path:socket})
// Chromium uses HTTP inside the worker's network namespace. Go alone exposes
// the Unix socket; the loopback bridge is never a public product listener.
const prefix=process.env.FASTPPT_PREVIEW_PREFIX??''
const capture=createServer((request,response)=>{
 const path=request.url??'/'
 const route=prefix&&path.startsWith(prefix+'/')?path.slice(prefix.length):path
 if(!route.startsWith('/api/v1/')&&!route.startsWith('/__slidev/')&&!route.startsWith('/@server-reactive/')){response.writeHead(404).end();return}
 const upstream=httpRequest({socketPath:socket,path:route,method:request.method,headers:request.headers},res=>{response.writeHead(res.statusCode??502,res.headers);res.pipe(response)})
 upstream.on('error',()=>{if(!response.headersSent)response.writeHead(502);response.end()});request.on('aborted',()=>upstream.destroy());request.pipe(upstream)
})
await new Promise<void>(resolve=>capture.listen(0,'127.0.0.1',resolve))
const address=capture.address();if(!address||typeof address==='string')throw new Error('Capture bridge failed')
config.port=address.port
config.allowedWebOrigins=[...config.allowedWebOrigins,`http://127.0.0.1:${address.port}`]
console.log(JSON.stringify({type:'ready',version:1,socket}))
for(const signal of ['SIGTERM','SIGINT'] as const)process.once(signal,()=>{shutdown.abort();capture.close();void app.close().then(()=>process.exit(0))})
