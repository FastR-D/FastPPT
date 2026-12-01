# FastPPT 产品服务

主服务使用 Go 1.26，PostgreSQL 保存 FastCAS 账户、加密会话、项目版本、管理设置和审计。产品入口 `/`，登录 `/login`，管理台 `/panel`，工作区 `/workspace?project=<id>`。管理员在同一管理台管理账户、注册开关和审计。普通用户只能访问自己的项目。

## 构建与启动

执行 `pnpm install --frozen-lockfile`。执行 `pnpm --filter @fastppt/web build`、`pnpm --filter @fastppt/render-worker build` 和 `pnpm build:server`。渲染依赖使用 Bun 1.4.5；Linux 必须提供可运行用户命名空间的 Bubblewrap。产品默认由用户浏览器完成导出捕获，无需服务器 Chromium；仅无人值守模式需要 Playwright 对应版本 Chromium。

按根目录 `.env.example` 配置服务环境，然后执行 `bin/fastppt`。Go 不会自动读取 dotenv；systemd 使用 EnvironmentFile 或 FastDeploy 的私密配置注入。`/api/health` 检查数据库连通性。生产域名示例必须与实际 DNS、TLS 和 FastCAS 注册值一致。

## FastCAS 与 Harness

为 `fastppt` 注册机密 OIDC 客户端，回调地址为 `https://ppt.fastrd.io/api/auth/fastcas/callback`，允许 `openid profile email offline_access harness:use`。FastCAS 的 `sub` 是唯一身份依据。注册时填写 `FASTPPT_ADMIN_SUBJECT` 可创建首个管理员；后续权限由本站管理员管理。

AgentHost 转发每位用户的访问令牌到 FastHarness。Runtime 的 `FASTCAS_CLIENT_IDS` 必须包含本产品 client ID；配置 profile 的 `subjects` 必须包含获准用户的准确 `issuer|sub`。FastPPT 使用 workspace 环境；必须发布 fastppt@0.2.0 和主题清单中要求的准确技能版本。当前 Claude provider 不支持 workspace，因此不能配置为可用的 PPT 写入环境。项目文件上传、结果回写和冲突检查由 Go 控制。

本机调试使用 `FASTPPT_HARNESS_URL=http://127.0.0.1:4780/api/harness/v1`。产品监听和公开 URL 均需使用 loopback。凭据默认从同一用户的 FastHarness 数据目录读取，必要时用 `FASTPPT_HARNESS_TOKEN_FILE` 指定。FastCAS 和 PostgreSQL 仍用于产品身份及项目数据。

## FastResearch 工作区摘要

`POST /api/integrations/fastresearch/workspace` 接收 `{"subject":"<用户 CAS sub>"}`，
返回 `fastresearch.workspace.v1`，`appId` 为 `fast-ppt`。该接口使用服务 Bearer JWT，
不需要浏览器 Cookie 或 Origin。FastCAS 令牌必须面向 FastPPT 的 client ID、包含
`workspace:read`，且是来自 `fastresearch` 的服务令牌；请求时还会查询令牌的实时状态。
如调用方使用其他服务 client ID，设置 `FASTPPT_FASTRESEARCH_CLIENT_ID`。

摘要按当前 issuer 与用户 sub 查找账号。未注册返回 `missing`，停用返回 `inactive`，
两者均不返回个人数据。启用账号返回其可访问、未归档项目的文稿数、团队与协作文稿数、
云端快照数及最近更新的最多六个项目；管理员的全站管理权限不扩大个人摘要范围。

云端版式预览还需要完整的资源包：发布前安装与索引匹配的
`packages/resources/assets/`，并运行 `pnpm --filter @fastppt/resources verify:assets`。
该目录受 Git 忽略规则影响，单独检出代码不能恢复图片和字体。详情见
[资源包发布检查](../packages/resources/README.md#hosted-release-assets)。

## 部署顺序

1. 发布包含本次 `config/apps.json` 的 FastDeploy 提交。部署包携带固定提交中的 profile，部署器创建缺失的服务单元；先初始化各自的 PostgreSQL 数据库和运行目录。
2. 配置 FastCAS 客户端、服务私密环境、管理员 sub、AgentHost URL 与 Harness ACL。
3. 更新产品 workflow 中的 FastDeploy 固定提交到本次经测试的发布提交；旧 FastDeploy 提交不认识 Go 产品构建产物。
4. 在 CI 构建、测试并打包同一提交的产物，发布版本标签后由 FastDeploy 激活并执行健康检查。失败回滚代码与服务配置，不回滚 PostgreSQL 数据。
5. 验证 HTTPS 登录、普通账户项目隔离、管理员面板、真实 Harness 生成、预览与导出，再开放产品入口。

本次源码变更不等于生产部署已完成。实际域名、OIDC 注册、数据库和服务器私密环境需要使用已有基础设施配置。

版本标签在同一台 CI runner 上验证、构建和部署，不经过 GitHub Actions 的完整运行包上传与下载。FastDeploy 按 SHA-256 复用部署主机已有的字体、依赖和素材，只传缺失的文件。首次部署或增量准备失败时，传输器仍可部署完整运行包。普通分支与 PR 只运行验证。需要保留完整运行包时，可手动选择 `archive_runtime`。

CI 使用仓库变量 `FASTDEPLOY_REF`（40 位已发布提交 SHA），只在标签/手动打包时要求配置；普通 PR 与主分支执行构建验证。另需变量 `FASTCAS_ISSUER`、`AGENTHOST_HARNESS_URL`，以及产品 `FASTPPT_RUNTIME_SECRETS` JSON secret（包含同名前缀的 FASTCAS_CLIENT_SECRET、SESSION_KEY，可包含 ADMIN_SUBJECT）。SSH 使用既有 FASTRD_SSH_* secrets，PostgreSQL 密码仅在部署主机读取。

云端 profile 的 `subjects` 使用 `issuer|sub`，例如 `https://cas.fastrd.io|<用户 sub>`；本站 `ADMIN_SUBJECT` 仍仅填写原始 sub。这样切换 issuer 不会复用另一身份源的历史工作区。

首次上线管理员按确认配置为 FastCAS 账户「霍从儒」（`sub=T4jXZawAHtC-cisKI4MRisGlxfynx7j9ljPVjdk9vWE`）。管理员绑定写入服务器私密配置与产品部署 Secret，不按显示名动态匹配，也不自动授予其他 CAS 管理员本站权限。

部署准备已在 2026-11-29 核验：独立数据库与 CAS 客户端已创建；服务器私密配置、GitHub 产品 Runtime Secret 和 SSH Secret 仓库访问已配置；`FASTDEPLOY_REF` 固定为 `ba8b974a659400a9cd8c8c1990281edd4c73da97`。使用临时监听端口的 Go 服务通过了真实数据库建表、健康检查和 CAS 登录跳转检查。这些检查不代表正式服务已激活，也不替代浏览器完成 CAS 登录后的端到端验收。

开发模式：注入开发数据库及 FastCAS 客户端环境后运行 `pnpm dev`，Go API 监听 4318，Vite 监听 4319 并代理 API 与预览。开发 `FASTPPT_PUBLIC_URL` 和 CAS 回调需使用同一前端 origin；生产仍由 Go 直接提供构建后的页面。

### 产品界面与字体

首页、登录页与管理台沿用 FastWrite 的布局，并通过 FastUI 0.5.0 组件实现；工作台不应用产品页样式。HarmonyOS Sans SC 使用 jsDelivr 固定版本 `@lobehub/webfont-harmony-sans-sc-mini@1.0.1`，异步加载，不将字体打包到产品资源。CDN 不可用时回退到系统中文字体。CDN 字体加载与不可用时的回退作为人工验收项，不再维护独立产品冒烟入口。

PPTX 导出默认 `FASTPPT_HEADLESS_RENDER=0`，架构与验证方式见 [浏览器导出](browser-export.md)。启用无人值守模式前应安装 Chromium 系统依赖；无系统安装权限时可将 Ubuntu 对应 deb 解包至专用用户目录，并用 `FASTPPT_BROWSER_LIB_DIR` 指定其中的库目录，该目录仅在启用无人值守模式时只读挂载。
