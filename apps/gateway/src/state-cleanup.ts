import { lstat, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'

export interface StateCleanupOptions {
  workspaceRoot: string
  /** Interval between sweeps in milliseconds; defaults to one hour. */
  intervalMs?: number
  /**
   * Entries older than this age (in milliseconds) are deleted during a
   * sweep; defaults to seven days.
   */
  maxAgeMs?: number
  renderMaxBytes?:number
  onError?: (error: unknown) => void
}

export interface StateCleanup {
  /** Run one sweep immediately. */
  sweep(): Promise<void>
  /** Start the periodic timer. Calling again is a no-op. */
  start(): void
  /** Stop the periodic timer. */
  stop(): void
}

/**
 * Only non-persistent artifacts are swept. `state/` holds the SQLite audit
 * database and is never touched.
 */
const SWEEP_DIRECTORIES = ['cache', 'logs', 'runtime', 'exports','renders'] as const

export function createStateCleanup(options: StateCleanupOptions): StateCleanup {
  const stateRoot = join(options.workspaceRoot, '.fastppt')
  const intervalMs = options.intervalMs ?? 3_600_000
  const maxAgeMs = options.maxAgeMs ?? 7 * 24 * 3_600_000
  let timer: ReturnType<typeof setInterval> | undefined
  let sweeping:Promise<void>|undefined
  const quota=options.renderMaxBytes??2*1024*1024*1024

  async function json(path:string):Promise<Record<string,unknown>|undefined>{try{const info=await lstat(path);if(!info.isFile()||info.isSymbolicLink())return;return JSON.parse(await readFile(path,'utf8')) as Record<string,unknown>}catch{return undefined}}
  async function activeExport(path:string){const state=await json(join(path,'job.json'));const job=state?.job as {status?:string}|undefined;return ['queued','running','review-required'].includes(String(job?.status))}
  async function protectedEntry(path:string,directory:string){
    const info=await lstat(path);if(!info.isDirectory()||info.isSymbolicLink())return false
    if(directory==='exports'&&await activeExport(path))return true
    if(directory!=='renders')return false
    for(const name of await readdir(path))if(/^\.fastppt-(?:capture-owner|command-[a-f0-9-]+)\.json$/.test(name)){
      const owner=await json(join(path,name));if(!owner||typeof owner.deadline!=='number'||!Number.isFinite(owner.deadline)||owner.deadline<Date.now()||!Number.isSafeInteger(owner.pid)||Number(owner.pid)<1)continue
      try{process.kill(Number(owner.pid),0);return true}catch{/* Expired process ownership does not retain cache. */}
    }
    const manifest=await json(join(path,'manifest.json'));const capture=manifest?.capture as {parentJobId?:string}|undefined
    if(capture?.parentJobId&&/^[a-f0-9-]{36}$/.test(capture.parentJobId)&&await activeExport(join(stateRoot,'exports',capture.parentJobId)))return true
    const review=await json(join(path,'.fastppt-review-source.json'))
    if(typeof review?.exportId==='string'&&/^[a-f0-9-]{36}$/.test(review.exportId)&&await activeExport(join(stateRoot,'exports',review.exportId)))return true
    return false
  }
  async function bytes(path:string):Promise<number>{const info=await lstat(path);if(info.isSymbolicLink())return 0;if(info.isFile())return info.size;if(!info.isDirectory())return 0;let total=0;for(const name of await readdir(path))total+=await bytes(join(path,name));return total}

  async function sweep(): Promise<void> {
    for (const directory of SWEEP_DIRECTORIES) {
      const directoryPath = join(stateRoot, directory)
      let entries
      try {
        entries = await readdir(directoryPath, { withFileTypes: true })
      } catch {
        continue // Directory does not exist yet; that category has no artifacts.
      }
      for (const entry of entries) {
        const entryPath = join(directoryPath, entry.name)
        try {
          // lstat: never follow a symlink out of the state directory.
          const info = await lstat(entryPath)
          if(directory==='runtime'&&entry.name==='gateway.json'){const runtime=await json(entryPath);if(Number.isSafeInteger(runtime?.pid)&&Number(runtime?.pid)>0){try{process.kill(Number(runtime!.pid),0);continue}catch{/* A dead runtime record can expire. */}}}
          if (Date.now() - info.mtimeMs >= maxAgeMs && !await protectedEntry(entryPath,directory))
            await rm(entryPath, { recursive: true, force: true })
        } catch {
          // Entry disappeared mid-sweep; treat as already cleaned.
        }
      }
      if(directory==='renders'){
        const candidates=[]
        for(const entry of await readdir(directoryPath)){const path=join(directoryPath,entry);try{candidates.push({path,size:await bytes(path),mtime:(await lstat(path)).mtimeMs,protected:await protectedEntry(path,directory)})}catch{/* Concurrently removed. */}}
        let total=candidates.reduce((sum,entry)=>sum+entry.size,0)
        for(const entry of candidates.sort((a,b)=>a.mtime-b.mtime)){if(total<=quota)break;if(entry.protected)continue;await rm(entry.path,{recursive:true,force:true});total-=entry.size}
      }
    }
  }

  return {
    sweep(){sweeping??=sweep().finally(()=>{sweeping=undefined});return sweeping},
    start() {
      if (timer) return
      timer = setInterval(() => {
        sweeping??=sweep().finally(()=>{sweeping=undefined});void sweeping.catch((error)=>options.onError?.(error))
      }, intervalMs)
      timer.unref()
    },
    stop() {
      if (!timer) return
      clearInterval(timer)
      timer = undefined
    },
  }
}
