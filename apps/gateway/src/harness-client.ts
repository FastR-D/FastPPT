import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { extname } from 'node:path'
import { applicationClient, snapshotWorkspace, applyWorkspaceResult } from '@fastrd/harness-client/node'
import { HarnessClient, type WorkspaceSnapshot } from '@fastrd/harness-client'
import type { HarnessAdapter, SendMessageInput, ListSessionsInput, CreateSessionInput, ApprovalDecisionInput } from '@fastppt/harness-core'
import type { HarnessKind, HarnessCapabilities, HarnessStatus, SessionSummary, UnifiedSession, UnifiedAgentEvent, SkillInstallStatus, ThemeSkillStatus } from '@fastppt/protocol'

const projectId = (cwd: string) => createHash('sha256').update(cwd).digest('hex')
function standaloneClient() {
  const url = new URL(process.env.FASTPPT_HARNESS_URL ?? process.env.FASTHARNESS_URL ?? 'http://127.0.0.1:4780/api/harness/v1')
  if (url.protocol === 'https:') {
    return new HarnessClient({ url: url.href, token: () => {
      const token = process.env.FASTPPT_HARNESS_ACCESS_TOKEN?.trim()
      if (!token) throw new Error('云端 FastHarness 需要用户访问凭据')
      return token
    } })
  }
  if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1') throw new Error('本机 FastHarness 必须连接 127.0.0.1')
  return applicationClient({
    ...process.env,
    FASTHARNESS_URL: url.href,
    FASTHARNESS_TOKEN: process.env.FASTPPT_HARNESS_TOKEN ?? process.env.FASTHARNESS_TOKEN,
    FASTHARNESS_TOKEN_FILE: process.env.FASTPPT_HARNESS_TOKEN_FILE ?? process.env.FASTHARNESS_TOKEN_FILE
      ?? (process.env.FASTHARNESS_DATA ? `${process.env.FASTHARNESS_DATA}/client-token` : undefined),
  })
}

export class ClientHarnessAdapter implements HarnessAdapter {
  private readonly workspaces = new Map<string, string>()
  private readonly active = new Map<string, string>()
  constructor(
    readonly kind: HarnessKind,
    private client: HarnessClient = standaloneClient(),
    private profileId = process.env[`FASTPPT_${kind.toUpperCase()}_PROFILE`]
      ?? process.env[`FASTHARNESS_${kind.toUpperCase()}_PROFILE`] ?? `fastppt-${kind}`,
  ) {}
  private async profile() {
    const profile = (await this.client.profiles()).find(p => p.id === this.profileId && p.provider === this.kind && p.apps.includes('fastppt') && p.policy === 'workspace')
    if (!profile) throw new Error(`FastHarness 配置 ${this.profileId} 未授权给 FastPPT`)
    return profile
  }
  async getCapabilities(): Promise<HarnessCapabilities> {
    const p = await this.profile(), c = p.capabilities
    return { sessionHistory: true, sessionFork: false, approvals: c.approvals, commandExecution: c.workspace, fileEdits: c.workspace, mcp: 'mcp' in c && c.mcp === true, skillDiscovery: c.skills, perRunSkillInvocation: c.skills, skillInvocationObservation: false, imageInput: c.images, structuredEvents: true }
  }
  async getStatus(): Promise<HarnessStatus> {
    try { const p = await this.profile(); return { kind: this.kind, status: 'available', compatible: true, capabilities: await this.getCapabilities(), version: `FastHarness v1 / ${p.version}`, message: `${p.name} · ${p.model}` } }
    catch (error) { return { kind: this.kind, status: 'unavailable', compatible: false, message: error instanceof Error ? error.message : 'FastHarness unavailable', capabilities: { sessionHistory: false, sessionFork: false, approvals: false, commandExecution: false, fileEdits: false, mcp: false, skillDiscovery: false, perRunSkillInvocation: false, skillInvocationObservation: false, imageInput: false, structuredEvents: false } } }
  }
  async skillStatus(id: string, version: string, kind: 'base' | 'theme' = 'base'): Promise<SkillInstallStatus> {
    const p = await this.profile(), installed = p.skillVersions[id]
    return { harness: this.kind, skillId: id, kind, expectedVersion: version, ...(installed ? { installedVersion: installed } : {}), state: installed === version ? 'installed' : installed ? 'update-available' : 'missing', targetPath: `harness://skills/${id}`, managed: true, message: 'Skill 由执行环境管理员管理' }
  }
  async themeSkills(themeId: string, skill: { id: string; version: string }): Promise<ThemeSkillStatus> {
    const [base, theme] = await Promise.all([this.skillStatus('fastppt', '0.2.0'), this.skillStatus(skill.id, skill.version, 'theme')])
    return { harness: this.kind, themeId, skillId: skill.id, version: skill.version, base, theme, available: base.state === 'installed' && theme.state === 'installed' }
  }
  async listSessions(input: ListSessionsInput) {
    const sessions = (await this.client.sessions()).filter(s => s.app === 'fastppt' && s.profileId === this.profileId && s.projectId === projectId(input.cwd))
    const start = input.cursor ? sessions.findIndex(s => s.id === input.cursor) + 1 : 0
    const page = sessions.slice(start, start + (input.limit ?? 50))
    for (const s of page) this.workspaces.set(s.id, input.cwd)
    const data: SessionSummary[] = page.map(s => ({ id: s.id, harness: this.kind, title: s.title, preview: '', cwd: input.cwd, createdAt: s.createdAt, updatedAt: s.updatedAt, status: 'idle' }))
    return { data, nextCursor: start + page.length < sessions.length ? page.at(-1)!.id : null }
  }
  async getSession(input: { sessionId: string }): Promise<UnifiedSession> {
    const { session, runs } = await this.client.session(input.sessionId)
    if (session.app !== 'fastppt' || session.profileId !== this.profileId) throw new Error('Harness session binding mismatch')
    return { summary: { id: session.id, harness: this.kind, title: session.title, preview: runs.at(-1)?.output.slice(0,160) ?? '', cwd: this.workspaces.get(session.id) ?? '', createdAt: session.createdAt, updatedAt: session.updatedAt, status: runs.some(r => r.status === 'running') ? 'running' : 'idle' }, messages: runs.flatMap(r => [{ id: `${r.id}-user`, role: 'user' as const, content: r.content, createdAt: r.createdAt }, { id: `${r.id}-assistant`, role: 'assistant' as const, content: r.output, createdAt: r.createdAt }]) }
  }
  async createSession(input: CreateSessionInput) {
    const p = await this.profile()
    const s = await this.client.createSession({ app: 'fastppt', projectId: projectId(input.cwd), profileId: p.id, title: input.title ?? 'FastPPT' })
    this.workspaces.set(s.id, input.cwd); return { harness: this.kind, sessionId: s.id }
  }
  async resumeSession(input: { sessionId: string; cwd: string }) {
    const s = (await this.client.session(input.sessionId)).session
    if (s.app !== 'fastppt' || s.profileId !== this.profileId || s.projectId !== projectId(input.cwd)) throw new Error('Harness session workspace mismatch')
    this.workspaces.set(s.id, input.cwd); return { harness: this.kind, ...input }
  }
  async *sendMessage(input: SendMessageInput): AsyncIterable<UnifiedAgentEvent> {
    await this.resumeSession(input)
    const profile = await this.profile()
    if (input.model && input.model !== profile.model) throw new Error(`模型由 FastHarness 配置管理：${profile.model}`)
    for (const skill of input.skills ?? []) if (profile.skillVersions[skill.id] !== skill.version) throw new Error(`执行环境缺少指定版本 Skill：${skill.id}@${skill.version}`)
    let baseline: WorkspaceSnapshot | undefined
    if (profile.policy === 'workspace') {
      baseline = await snapshotWorkspace(input.cwd)
      const remote = await this.client.files(input.sessionId)
      await this.client.uploadFiles(input.sessionId, { revision: remote.revision, files: baseline.files })
    }
    const images = await Promise.all(input.attachments.map(async image => ({ mediaType: (extname(image.path).toLowerCase() === '.png' ? 'image/png' : extname(image.path).toLowerCase() === '.gif' ? 'image/gif' : extname(image.path).toLowerCase() === '.webp' ? 'image/webp' : 'image/jpeg') as 'image/png', base64: (await readFile(image.path)).toString('base64') })))
    const run = await this.client.start(input.sessionId, { content: input.content, images, skills: input.skills?.map(skill => skill.id) ?? [] })
    this.active.set(input.sessionId, run.id)
    try {
      for await (const event of this.client.events(run.id)) {
        if (event.type === 'artifact.created') continue
        let type: UnifiedAgentEvent['type'] = event.type === 'activity' ? 'tool.updated' : event.type === 'run.interrupted' ? 'run.failed' : event.type
        let data: unknown = event.data
        if (event.type === 'assistant.delta') data = { delta: event.data.text }
        if (event.type === 'approval.requested' || event.type === 'approval.resolved') {
          const approvalId = event.data.approvalId
          if (typeof approvalId !== 'string' || !approvalId) throw new Error('Invalid Harness approval identifier')
          data = event.type === 'approval.requested'
            ? { id: `${run.id}:${approvalId}`, harness: this.kind, sessionId: input.sessionId, runId: run.id, kind: 'command', title: 'Harness 请求审批', reason: typeof event.data.reason === 'string' ? event.data.reason : '', command: null, cwd: null, affectedFiles: [], providerPayload: null }
            : { ...event.data, approvalId: `${run.id}:${approvalId}` }
        }
        if (event.type === 'run.completed' && baseline) {
          try { const paths = await applyWorkspaceResult(input.cwd, baseline, await this.client.files(input.sessionId)); data = { ...event.data, synchronizedFiles: paths } }
          catch (error) { type = 'run.failed'; data = { error: error instanceof Error ? error.message : 'Cloud workspace synchronization failed', remoteRunId: run.id } }
        }
        yield { eventId: `${run.id}:${event.sequence}`, sequence: event.sequence, harness: this.kind, sessionId: input.sessionId, runId: run.id, timestamp: event.timestamp, type, data }
      }
    } finally { this.active.delete(input.sessionId) }
  }
  async cancelRun(input: { sessionId: string; runId?: string }) { const runId = input.runId ?? this.active.get(input.sessionId); if (runId) { if ((await this.client.run(runId)).sessionId !== input.sessionId) throw new Error('Run binding mismatch'); await this.client.cancel(runId) } }
  async approveRequest(input: ApprovalDecisionInput) { const [run, approval, extra] = input.approvalId.split(':'); if (!run || !approval || extra) throw new Error('Invalid approval'); if (input.decision === 'approve-for-session') throw new Error('FastHarness supports per-request approval only'); await this.client.approve(run, approval, input.decision === 'approve' ? 'accept' : 'decline') }
  async dispose() { await Promise.all([...this.active.values()].map(id => this.client.cancel(id))) }
}
