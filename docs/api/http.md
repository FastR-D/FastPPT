# HTTP and WebSocket API

The frontend (both the Vercel deployment and the local Vite dev server) talks to the Gateway at `http://127.0.0.1:4317` / `ws://127.0.0.1:4317`. The API has no FastPPT session-token exchange. Errors use `{ error: { code, message, details?, retryable, requestId } }` and never expose a full stack by default.

## Health and workspace

| Method | Path                                    | Purpose                                                                      |
| ------ | --------------------------------------- | ---------------------------------------------------------------------------- |
| GET    | `/health`                               | Process liveness                                                             |
| GET    | `/ready`                                | SQLite, workspace, Harness, Slidev, theme, Skill/MCP and Slidewave readiness |
| GET    | `/api/v1/application-state`             | Recent Harness/session/theme and currently actionable pending approvals      |
| GET    | `/api/v1/workspace`                     | Fixed canonical workspace identity                                           |
| GET    | `/api/v1/workspace/files`               | Contained file tree                                                          |
| GET    | `/api/v1/workspace/files/content?path=` | Text file and revision                                                       |
| PUT    | `/api/v1/workspace/files/content`       | Atomic revision-aware write                                                  |
| POST   | `/api/v1/workspace/assets/images`       | Validate and atomically store a workspace image attachment                   |
| GET    | `/api/v1/icons`                         | Installed icon collections (prefix, name, total)                             |
| GET    | `/api/v1/icons/search?q=&limit=`        | Search icons across the installed collections, returning inline SVG          |

`/ready` probes SQLite, workspace read/write access, both Harness adapters, the installed Slidev CLI, registered themes, managed Skills, MCP configuration and the Slidewave server runtime independently. It returns HTTP 200 with top-level status `ok` only when every component is healthy. A missing or failed Harness produces `degraded` with that component marked `unavailable`; other local editing and preview capabilities remain usable.

Image upload input is `{ name, mediaType, base64 }`. Supported types are PNG, JPEG, GIF and WebP up to 10 MiB. The response contains the managed `assets/...` relative path used in message attachments; arbitrary client filesystem paths are never accepted by a Harness.

## Harnesses, sessions and approvals

| Method | Path                                               |
| ------ | -------------------------------------------------- |
| GET    | `/api/v1/harnesses`                                |
| GET    | `/api/v1/harnesses/:harness/status`                |
| GET    | `/api/v1/sessions?harness=claude&cursor=&limit=`   |
| GET    | `/api/v1/sessions/:harness/:sessionId`             |
| GET    | `/api/v1/sessions/:harness/:sessionId/runs/latest` |
| PUT    | `/api/v1/sessions/:harness/:sessionId/alias`       |
| POST   | `/api/v1/sessions`                                 |
| POST   | `/api/v1/sessions/:harness/:sessionId/resume`      |
| POST   | `/api/v1/sessions/:harness/:sessionId/fork`        |
| POST   | `/api/v1/sessions/:harness/:sessionId/messages`    |
| POST   | `/api/v1/sessions/:harness/:sessionId/cancel`      |
| POST   | `/api/v1/approvals/:approvalId/resolve`            |
| GET    | `/api/v1/runs/:runId/audit`                        |

Message input is `{ content, attachments, themeId }`. `themeId` is mandatory and is the only theme/Skill selector accepted from the client.

Session discovery is provider-backed and cursor-paginated. `harness` is `claude` or `codex`, `cursor` is the opaque `nextCursor` returned by the previous page, and `limit` is 1–100. Gateway overlays locally persisted user aliases on provider summaries and details without copying provider history into SQLite.

Alias input is `{ alias }` with 1–120 characters. It changes only FastPPT's local display name and never mutates provider-owned history.

The latest-run endpoint returns the persisted run audit for the session, or HTTP 204 when no run has been recorded. The record includes `themeId`, `themeSkillId`, `themeSkillVersion`, resolution status, invocation status, documented Harness mechanism, and observation evidence. A missing stable provider observation is represented as `unknown`, never inferred as completion.

The Gateway limits active runs independently for Claude and Codex. The fixed default is one active run per Harness. A request beyond the limit returns HTTP 429 with `HARNESS_RUN_LIMIT_REACHED`, `retryable: true`, and `{ harness, limit }` details. The slot remains owned until the provider event stream terminates, including cancellation or failure.

## Themes, managed Skills and MCP

| Method | Path                                            |
| ------ | ----------------------------------------------- |
| GET    | `/api/v1/themes`                                |
| GET    | `/api/v1/themes/:themeId`                       |
| GET    | `/api/v1/themes/:themeId/custom?query=&kind=&density=&limit=&offset=` |
| GET    | `/api/v1/themes/:themeId/custom/:id?maxChars=` |
| POST   | `/api/v1/themes/rescan`                         |
| GET    | `/api/v1/themes/:themeId/skill-status?harness=` |
| GET    | `/api/v1/managed/status`                        |
| POST   | `/api/v1/imports/pptx-theme`                    |
| GET    | `/api/v1/imports/pptx-theme/:themeId`           |

Theme custom endpoints search recommended single-page compositions for one
approved theme and read complete Markdown plus local asset mappings. See
[theme custom format](../theme-custom.md) for source migration, catalog metadata
and registry snapshot behavior.

PPTX theme import runs as a staged pipeline: deterministic extraction, harness
layout/component design, managed Skill synchronization, then structural theme
validation. The status endpoint returns `stage` (`extracting`, `designing`,
`syncing`, `validating`, `ready`, or `failed`), materialized layouts/components,
a user-facing message, and an optional error. Consumers must wait for `ready`;
`designing: false` alone does not indicate success.

## Deck and preview

| Method | Path                                          |
| ------ | --------------------------------------------- |
| GET    | `/api/v1/decks`                               |
| POST   | `/api/v1/decks`                               |
| GET    | `/api/v1/decks/:deckId`                       |
| PUT    | `/api/v1/decks/:deckId/markdown`              |
| POST   | `/api/v1/decks/:deckId/format`                |
| POST   | `/api/v1/decks/:deckId/validate`              |
| POST   | `/api/v1/decks/:deckId/preview/start`         |
| POST   | `/api/v1/decks/:deckId/preview/restart`       |
| POST   | `/api/v1/decks/:deckId/preview/stop`          |
| GET    | `/api/v1/decks/:deckId/preview/status`        |
| GET    | `/api/v1/decks/:deckId/image-runs`            |
| POST   | `/api/v1/decks/:deckId/image-runs`            |
| GET    | `/api/v1/decks/:deckId/image-assets`          |
| POST   | `/api/v1/decks/:deckId/image-assets`          |
| GET    | `/api/v1/image-runs/:imageRunId`              |
| POST   | `/api/v1/image-assets/:imageAssetId/decision` |

Create input is `{ name, themeId }`. Markdown update accepts `{ content, expectedRevision? }`. Format accepts `{ expectedRevision?, dryRun? }` and returns `{ path, content, revision, changed, dryRun, written }`; dry-run never writes the deck. The shared formatter parses Slidev Markdown both before and after formatting, and writes only after both validations succeed. Invalid Slidev/YAML syntax returns `INVALID_REQUEST` with one-based `{ line, column }` details when available.

Image production is a candidate workflow. Create a run with `{ slide, purpose,
prompt, inputAssetIds? }`, then register a validated workspace image with
`{ path, runId?, source, sourceUrl?, license?, attribution? }`. `source` is
`generated`, `manual`, or `remote`; remote assets require their final HTTPS
source URL and rights/license information, with an optional attribution string.
Candidates are unaccepted until `POST /api/v1/image-assets/:imageAssetId/decision`
receives `{ accepted: true }`; only then does the associated run become
`accepted`. A rejected candidate is terminal, but its run remains open for a
new candidate. Image paths are workspace-relative, signature-checked PNG, JPEG,
GIF, or WebP files, and every record binds the deck revision and a SHA-256 hash.
Deck validation rejects remote/data image URLs, any registered image candidate
that is not accepted, and accepted image files whose content no longer matches
their registered SHA-256.

The FastPPT MCP also exposes `inspect_svg_asset` for local SVG delivery. It
reports `embed-vector`, `rebuild-natively`, or `blocked`: portable SVG remains
a vector image in PPTX, while decision-bearing labels, data, tables, charts,
and formulas must be rebuilt with native Slidev content for editability.
`validate_slides` rejects referenced SVG files containing active content or
remote/absolute dependencies.

## Editable PPTX exports

| Method | Path                                 |
| ------ | ------------------------------------ |
| POST   | `/api/v1/decks/:deckId/exports`      |
| POST   | `/api/v1/exports/:exportId/snapshot` |
| GET    | `/api/v1/exports/:exportId`          |
| POST   | `/api/v1/exports/:exportId/cancel`   |
| GET    | `/api/v1/exports/:exportId/download` |

Create input is `{ "format": "editable-pptx", "outputName": "presentation.pptx" }`. The browser's hidden Slidev `/print` iframe submits a fully validated Slidewave snapshot to the snapshot endpoint; external clients should not synthesize it. Status is `queued`, `running`, `completed`, `failed`, or `cancelled`. Jobs include phase/progress, warnings, optional element count, bounded error logs and a download URL on success.

Resource lookup failures use stable public codes such as `SESSION_NOT_FOUND`, `APPROVAL_NOT_FOUND`, `RUN_NOT_FOUND`, `INSPECTION_NOT_FOUND`, and `EXPORT_NOT_FOUND` with HTTP 404. Submitting a result to a non-queued inspection or accessing an unfinished export uses `INSPECTION_NOT_READY` or `EXPORT_NOT_READY` with HTTP 409.

Harness adapter errors are normalized at the Gateway boundary. An unavailable process returns `HARNESS_UNAVAILABLE` with HTTP 503, a malformed or incompatible protocol response returns `HARNESS_PROTOCOL_ERROR` with HTTP 502, and an already active session returns `SESSION_BUSY` with HTTP 409. Theme Skill failures use `THEME_SKILL_NOT_FOUND`, `THEME_SKILL_MAPPING_INVALID`, `THEME_SKILL_VERSION_MISMATCH`, `THEME_SKILL_INSTALL_CONFLICT`, or `THEME_SKILL_INVOCATION_FAILED`. Slidev startup and early process failures use `SLIDEV_START_FAILED` or `SLIDEV_BUILD_FAILED`, both with HTTP 502.

When useful for local diagnosis, a normalized response may include the adapter or subsystem code in `details.internalCode` and bounded structured context in `details.cause`. Responses never include a stack trace, raw Slidev output, or the complete process state. Unexpected production errors return only `INTERNAL_ERROR` and a request ID; full diagnostics stay in local logs.

An export that fails or is cancelled after it has been accepted remains a successful HTTP lookup whose job has terminal status `failed` or `cancelled`. Its bounded job error uses `EXPORT_FAILED` or `EXPORT_CANCELLED`; it is not converted into an unrelated synchronous HTTP error.

## WebSocket

Connect to `ws://127.0.0.1:4317/api/v1/events` and send:

```json
{
  "type": "subscribe",
  "topics": [
    "workspace",
    "sessions",
    "preview",
    "deck:<deckId>",
    "run:<runId>",
    "export:<exportId>"
  ]
}
```

Each event contains `id`, monotonic process-local `sequence`, ISO `timestamp`, `topic`, `type`, and validated `data`. `sessions` and `preview` are aggregate topics; every run event is also published to `run:<runId>`, while preview and export updates are also published to their `deck:<deckId>`. Sending a new subscription replaces the current topic set.

After reconnecting, the SPA restores its subscription and treats the acknowledgement sequence as a synchronization boundary. It then reloads authoritative workspace, session, preview, approval, run-audit, and pending browser-delegation state over HTTP. This covers events missed while disconnected and Gateway restarts where the process-local sequence returns to zero; the protocol does not claim durable WebSocket replay.

## 无窗口捕获运行时（协议 1）

运行时元数据 `.fastppt/runtime/gateway.json` 增加 `instanceId/workspaceId/startedAt/renderToken/temporary`，仍兼容 version 1 的旧字段。元数据文件权限为 0600；capabilities 不返回 token。客户端通过工作区、PID、启动时间、实例 ID 和协议共同核验身份，并以 `x-fastppt-runtime-instance` 防止请求落到更换后的服务。

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/api/v1/runtime/capabilities` | 实例、协议、Worker 能力与活动计数 |
| POST / DELETE | `/api/v1/runtime/leases[/:id]` | 创建/续租/释放命令租约（续租 POST `/:id`） |
| POST | `/api/v1/render/worker-credential` | 创建一次性、短时 Worker 注册凭据 |
| POST | `/api/v1/render/workers` | 注册 Worker；返回只属于该 Worker 的会话凭据 |
| POST / DELETE | `/api/v1/render/workers/:id[/heartbeat]` | 心跳或注销 |
| POST | `/api/v1/render/claim` | 原子领取匹配 provider 的任务 |
| GET | `/api/v1/decks/:id/render-binding` | 当前输入摘要与渲染页数 |
| POST | `/api/v1/decks/:id/renders` | 创建 PNG/PDF 源稿捕获任务 |
| GET | `/api/v1/render/parents/:id` | 通过导出/检查业务任务获取 CaptureJob |
| GET | `/api/v1/render/jobs/:id` | 状态及完成的 manifest；可从磁盘恢复 |
| POST | `/api/v1/render/jobs/:id/heartbeat` | 续租、报告实际完成页数 |
| POST | `/api/v1/render/jobs/:id/complete` | 提交结果，校验 attempt 和 leaseToken，摘要幂等 |
| POST | `/api/v1/render/jobs/:id/fail` 或 `/cancel` | 执行失败或命令取消 |
| GET | `/api/v1/render/jobs/:id/artifacts/:file` | 读取受控 PNG、source.pdf 或 manifest |
| POST | `/api/v1/render/web/claim/:parentId` | Web 专属 provider 领取 |
| POST | `/api/v1/render/web/jobs/:id/heartbeat`、`/complete`、`/fail` | 使用 `x-fastppt-web-capture` 提交租约与结果 |
| GET | `/api/v1/exports/:id/review-source` | 受控读取待审核 staging，不能作为普通 download |

运行时控制和产物读取使用本地 runtime Bearer 凭据。Worker 注册凭据仅可注册 headless Worker；Worker 会话凭据只能操作自己的租约，不能读取根运行时/审核接口。Web 通过单独会话令牌续租提交。

CLI 创建任务时附带 `x-fastppt-runtime-lease`，将捕获与命令租约绑定。命令释放租约或租约过期会取消其活动捕获和父业务任务；已经完成或等待审核的导出证据保留。客户端异常退出后无需依赖客户端再次发送取消请求。

导出/检查原有业务接口接受 `captureProvider: headless|web|legacy-web` 和绝对毫秒 `deadline`。默认保留 `legacy-web`；现代 CLI/MCP 显式使用 headless。原有无租约 snapshot/result/progress 仅能处理 legacy-web。新 Web 任务通过 `render-delegation` 主题及 `pendingWebExports/pendingWebInspections` 恢复；旧 `browser-delegation` 和 pendingBrowser 列表不暴露现代任务。

CaptureJob 绑定源稿、依赖、主题、母版、规则、profile 和选项摘要。每工作区串行领取；15 秒心跳租约，过期最多重试 3 次，旧 attempt 不能提交。限制为 32 个活动任务、1000 页和 256 MiB 结果。临时实例在最后租约、业务任务和生成 run 结束后退出；审核证据跨实例保留。完整 schema 见 `packages/protocol/src/render.ts`。
