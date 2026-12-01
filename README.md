# FastPPT

FastPPT 是 AI 演示文稿工作区。产品服务使用 Go，负责 FastCAS 登录、PostgreSQL 项目与会话、权限管理、文件操作和 Harness 接入；渲染任务按需启动隔离的 Bun 进程，运行 Slidev、Chromium 和可编辑 PPTX 导出。

```text
FastPPT Web（FastUI）
    │ HTTP + WebSocket
    ▼
Go 产品服务（127.0.0.1:4318）
    ├── FastCAS / PostgreSQL / 产品管理台
    ├── 本地 FastHarness 或云端 AgentHost
    └── 项目独立的 Unix socket
            └── Bun 渲染进程 → Slidev / Chromium / Slidewave
```

产品服务的构建、配置和发布参见 [产品部署](docs/product-deployment.md)。下文的独立 CLI 仍用于本地演示文稿操作；生产服务入口为 `bin/fastppt`。

## 功能

- 在同一个工作区中让用户和 Agent 编辑 Slidev Markdown。
- 支持 Claude Code 与 OpenAI Codex 会话、审批、恢复和审计。
- 自动安装基础 Skill、主题 Skill 和 MCP 配置。
- 提供内置主题，也可以从现有 PPTX 提取并生成新主题。
- 支持图片、复杂 CSS、背景、透明度、字体嵌入和溢出检查。
- 将浏览器中的 Slidev 页面导出为可继续编辑的 PPTX。
- 本地工作区与云端项目分别保存文件、缓存和导出；云端身份、项目版本和管理审计使用 PostgreSQL。

### 本机模型与 MCP

在同级 Fastharness 仓库运行 `bun run setup:mcp`、`bun start` 和 `bun run setup:local`。FastPPT 默认通过 Go 产品服务连接本机 `127.0.0.1:4780`，同一用户启动时自动读取桥接凭据。使用其他端口可设置 `FASTPPT_HARNESS_URL`，使用其他凭据文件可设置 `FASTPPT_HARNESS_TOKEN_FILE`。

本机工作区使用 `fastppt-codex` profile。FastHarness 会加载基础技能、匹配的主题技能和两套 MCP 工具。工作区工具提供主题、素材、幻灯片读取与修改，项目文件经快照同步和冲突检查回写。参考目录提供技能与资源说明，可通过 Crossref 检索公开论文题名和 DOI。

## 使用代码

### 环境要求

- Node.js 22 或更高版本
- pnpm 10（仅源码开发需要）
- 现代浏览器
- Claude Code 或 Codex CLI（只使用对应 Agent 时需要）

源码工作区的共享包从官方 npm registry 消费：`apps/web/package.json` 中的 `@fastrd/ui-foundation`、`@fastrd/ui-vue`，以及 `packages/harness-codex/package.json` 中的 `@fastrd/harness-transport` 均精确锁定 `0.1.2`。在仓库根目录执行 `pnpm install --frozen-lockfile --registry=https://registry.npmjs.org/`，统一使用根 `pnpm-lock.yaml`。更新锁前先用 `npm view <包名>@0.1.2 version dist --json --registry=https://registry.npmjs.org/` 确认版本、tarball 和 provenance；发布尚未可用时等待发布完成，不切换到 GitHub tarball。

### 安装 CLI

全局安装：

```bash
pnpm add --global @fastppt/cli
```

也可以安装到当前项目：

```bash
pnpm add --save-dev @fastppt/cli
pnpm exec fastppt --help
```

安装后，内置主题会同步到 `$HOME/.fastppt/themes`

CLI 升级会刷新内置主题，但不会删除用户导入的额外主题。

### 启动工作区

进入包含 `slides.md` 的目录并启动：

```bash
cd /path/to/your-deck
fastppt start --open
```

也可以在任意目录指定工作区：

```bash
fastppt start --dir /path/to/your-deck
```

默认地址：

- Web：<https://fastppt.vercel.app>
- Gateway：<http://127.0.0.1:4317>
- 健康检查：<http://127.0.0.1:4317/health>
- 完整诊断：<http://127.0.0.1:4317/ready>

### 最小演示文稿

在工作区创建 `slides.md`：

```md
---
theme: slidev-theme-landing
title: FastPPT Demo
---

# 使用 Agent 制作演示文稿

在浏览器中继续编辑、预览并导出 PPTX。

---

## 第二页

- Slidev 实时预览
- Claude Code / Codex 协作
- 可编辑 PPTX 导出
```

然后运行：

```bash
fastppt start --open
```

### CLI 命令

```bash
# 启动当前工作区
fastppt

# 指定工作区、端口并打开 Web
fastppt start --dir ./deck --port 4317 --open

# 查看运行状态
fastppt status --dir ./deck

# 检查主题、Skill、MCP、Slidev、Harness 和导出运行时
fastppt doctor --dir ./deck

# 输出 JSON，便于脚本处理
fastppt status --json
fastppt doctor --json

# 停止当前工作区注册的 Gateway
fastppt stop --dir ./deck
```

查看全部参数：

```bash
fastppt --help
```

### 源码开发

```bash
git clone https://github.com/FastR-D/FastPPT-slidev.git
cd FastPPT
pnpm install
pnpm dev --dir ./examples/demo-deck
```

本地开发地址：

- Web：<http://127.0.0.1:4318>
- Gateway：<http://127.0.0.1:4317>

常用检查：

```bash
pnpm typecheck
pnpm lint
pnpm test
pnpm build

# 浏览器端到端测试
pnpm --filter @fastppt/e2e test
```

## 目录结构

```text
apps/cli                 可发布的 fastppt 命令
apps/gateway             Fastify 本地服务与任务编排
apps/web                 Vue 3 工作区界面
packages/fastppt-mcp     Agent 使用的 MCP 工具
packages/fastppt-skill   基础 Skill 与托管安装器
packages/harness-claude  Claude Agent SDK 适配器
packages/harness-codex   Codex app-server 适配器
packages/slidev-host     Slidev 预览进程管理
packages/slidewave       DOM 捕获与可编辑 PPTX 转换
packages/theme-registry  主题注册、校验与加载
packages/fonts           浏览器与 PPTX 共用字体
themes/                  内置 Slidev 主题与主题 Skill
examples/                示例工作区
tests/e2e                浏览器端到端测试
```

运行时目录：

```text
$HOME/.fastppt/themes             用户主题目录
<workspace>/.fastppt/runtime      Gateway 连接信息
<workspace>/.fastppt/state        SQLite 状态
<workspace>/.fastppt/exports      PPTX 导出结果
<workspace>/.claude/skills        Claude Skills
<workspace>/.agents/skills        Codex Skills
```

FastPPT 会自动把 `.fastppt/`、`.claude/`、`.codex/`、`.agents/` 和托管 MCP 配置加入工作区 `.gitignore`。

## 参考项目

FastPPT 在以下项目与工作流基础上进行集成、迁移或参考设计：

- [Slidev](https://sli.dev/)：Markdown 演示文稿、Vue 组件、主题与实时预览基础。
- [PptxGenJS](https://gitbrent.github.io/PptxGenJS/)：PowerPoint 文件生成基础。
- [Model Context Protocol](https://modelcontextprotocol.io/)：Agent 与 FastPPT 工具之间的标准协议。
- [OpenAI Codex](https://github.com/openai/codex)：Codex CLI 与 app-server 会话能力。
- [Claude Agent SDK](https://docs.anthropic.com/en/docs/agents-and-tools/claude-code/sdk)：Claude Harness 能力。
- [pptx-renderer](https://github.com/aiden0z/pptx-renderer)：PPTX 解析与渲染实现参考。
- [open-kimi-ppt-skill](https://github.com/Binaryify/open-kimi-ppt-skill)：PPT 生成 Skill、内容组织和设计流程参考。
- `@fastppt/slidewave`：项目内维护的浏览器捕获与可编辑 PPTX 转换分支。

内置主题可能来自不同的上游 Slidev 主题。每个主题的来源、改动和许可证信息记录在对应目录的 `THIRD_PARTY_NOTICES.md` 与 `UPSTREAM_LICENSE` 中。

## 文档索引

| 文档                                                            | 内容                                         |
| --------------------------------------------------------------- | -------------------------------------------- |
| [开发入门](docs/development/getting-started.md)                 | 本地开发、CLI、环境配置与贡献流程            |
| [系统架构](docs/architecture/overview.md)                       | Gateway、Web、Harness、主题、事件与导出边界  |
| [产品演进规划](docs/roadmap/full-product-evolution.md)          | 产品领域、实施顺序和发布切片                |
| [PPTX / Theme / Motion 深化计划](docs/roadmap/pptx-theme-motion-evolution.md) | 参考实现、导出能力、主题转换、动画样式与验收 |
| [结构化内容原生导出计划](docs/roadmap/native-structured-export.md) | 原生表格、数据图表、图示连接关系与分期验收 |
| [HTTP API](docs/api/http.md)                                    | 健康检查、工作区、会话、主题、预览和导出接口 |
| [FastPPT Skill](packages/fastppt-skill/SKILL.md)                | Agent 制作、检查和导出演示文稿的基础流程     |
| [Slidewave 说明](packages/slidewave/README.md)                  | 浏览器捕获、快照协议与服务端转换入口         |
| [可编辑 PPTX](packages/slidewave/SLIDEV_EDITABLE_PPT.md)        | Slidev 到可编辑 PowerPoint 的转换设计        |
| [pptx-renderer 参考](https://github.com/aiden0z/pptx-renderer)        | PPTX 渲染参考项目                 |
| [Kimi PPT Skill 参考](https://github.com/Binaryify/open-kimi-ppt-skill) | PPT 生成 Skill 参考项目           |

## CLI 核心功能与工作流 Skill

`fastppt` 同时提供服务管理和核心操作命令。CLI 与 MCP 复用同一套
服务、参数 schema、工作区路径策略和浏览器捕获逻辑。

```bash
fastppt --help
fastppt tools list --json
fastppt skills install --dir ./deck --json
fastppt theme list --dir ./deck --json
fastppt theme import --dir ./deck --file references/template.pptx --name MyTheme
fastppt theme create --dir ./deck --input-file theme-create.json --json
fastppt theme design --dir ./deck --input-file theme-design.json --json
fastppt deck write --dir ./deck --path slides.md --content-file draft.md
fastppt deck format --dir ./deck --path slides.md
fastppt deck validate --dir ./deck --path slides.md --json
fastppt deck generate --dir ./deck --input-file generation.json --json
fastppt session status --dir ./deck --harness codex --session <id> --json
fastppt render install
fastppt doctor --scope render --dir ./deck
fastppt preview render --dir ./deck --path slides.md --output ./preview --json
fastppt deck quality --dir ./deck --path slides.md --all --json
fastppt deck export --dir ./deck --path slides.md --output ./presentation.pptx --preview slidev --json
```

任何核心工具都可通过 `fastppt tools call <工具名> --input-file args.json` 调用，
`tools list` 会返回完整参数 schema。`--json` 输出结构化结果与错误；校验失败、
溢出、检查不可用或 Skill 安装冲突会返回非零退出码。修改已有 deck 时，先读取
revision，再通过 `deck write --revision <revision>` 防止覆盖并发修改。

新增两项流程 Skill，随 CLI 打包并由 `skills install` 安装到 Codex 和 Claude：

- `fastppt-theme-create`：从设计契约创建主题，或从 PPTX 提取，再编译设计系统、生成主题 Skill、检查五页样例。
- `fastppt-ppt-generate`：从用户 brief 到 deck 生成、验证、预览检查和可编辑 PPTX 导出。

主题工具和本地 Markdown 操作可以独立运行。生成、图片预览、渲染检查和导出会自动
准备并释放本地运行时，无需预先启动服务或打开网页。浏览器引擎只在显式执行
`render install` 时下载；已有引擎可通过 `--browser-path` 指定。`deck generate`
返回任务回执，通过 `session wait` 等待实际结果。交互式 `preview start` 仍配合
`fastppt start` 使用。运行中的主题注册表可通过 `fastppt theme rescan` 更新。

`preview render --watch` 持续更新源稿图片，失败时保留最近成功结果并标记 stale。
`deck export --preview both` 可调用 LibreOffice/Poppler 渲染实际 PPTX，并交付配对
图片和差异报告。应用渲染、文件结构、源稿截图与对象编辑分别记录验证状态。
输出默认不覆盖，替换已有产物须显式使用 `--overwrite`。详见
[无窗口 CLI 使用与兼容说明](docs/cli-headless.md)。Linux 已完成真实安装包验收；
macOS、Windows 实机验证待补。

完整参数示例见 [CLI 参考](packages/fastppt-skill/references/cli.md)，
流程见 [主题创建 Skill](packages/fastppt-skill/theme-create/SKILL.md) 与
[PPT 生成 Skill](packages/fastppt-skill/ppt-generate/SKILL.md)。

主题可在 `custom/` 保存推荐单页版式，助手会先检索当前主题，再读取源码、替换内容并
迁移素材。CLI 使用 `theme custom-search` 和 `theme custom-read`；目录规范与示例见
[主题推荐版式](docs/theme-custom.md)。
