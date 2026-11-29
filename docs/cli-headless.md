# 无窗口 CLI 工作流

运行 CLI 和 MCP 入口需要 Bun 1.4.5 或更新版本；构建工具使用 Node.js。SQLite 使用 Bun 内置驱动，无需安装原生 `better-sqlite3`。

CLI 可以自动准备同工作区的 Gateway、Slidev 和独立 Chromium Worker，完成检查、源稿图片预览和可编辑 PPTX 导出。交互式网页仍可使用。Gateway、MCP 和 PPTX 转换器均不启动浏览器；浏览器由独立 Worker 持有。

```bash
# 浏览器只在明确安装时下载，npm postinstall 只安装主题
fastppt render install
fastppt doctor --scope render --dir ./workspace
fastppt render status --dir ./workspace --json

fastppt preview render --dir ./workspace --path slides.md --output ./preview
fastppt preview render --dir ./workspace --slides 1,3-5 --output ./selected
fastppt deck quality --dir ./workspace --all --json
fastppt deck overflow --dir ./workspace --slides 1,3-5 --json
fastppt deck export --dir ./workspace --output ./presentation.pptx --preview slidev
```

源稿路径相对于工作区；`--output` 相对于调用时的 cwd，可以位于工作区外。返回路径均为绝对路径。已有文件默认报 `OUTPUT_EXISTS`，只有 `--overwrite` 才替换本次管理的文件，不清空目录或删除无关文件。内部 `.fastppt` 目录不能作为用户交付位置。文件先复制到目标文件系统的临时文件、检查摘要，再提交；manifest 最后提交，失败时回滚已替换的文件。

`preview render` 默认全部页；旧检查命令维持默认第 1 页。`--slide`、`--slides`、`--all` 互斥，最多 1000 页。图片保留源页码，manifest 记录请求集合。预览包含原尺寸 PNG、逐页缩略图、overview 和 SHA-256 清单。`--format pdf` 或 `both` 额外生成 `slidev-pdf`：这是源稿 PNG 组成的 PDF，清单注明 `rasterized-source-pages`。

## 运行时与安装

同一工作区的并发命令复用一个通过身份核验的 Gateway 和一个串行 Worker。命令持有独立租约；临时服务在租约、捕获/导出和生成任务都结束后退出。手动启动的 Gateway 保持运行，空闲 Worker 会退出。待审核任务保留内部文件，不要求服务常驻。

默认 `--runtime auto --capture headless`。`--runtime existing` 禁止自动启动 Gateway；`--capture web` 显式选择 Web 捕获，不自动打开网页。旧 Gateway 仅允许明确指定 `--runtime existing --capture web` 的检查/导出兼容路径；缺少 headless 能力时立即返回升级提示。PNG 预览需要 headless。

Playwright 固定为 1.62.1。`render install` 使用该版本管理的 Chromium，安装后实际启动探测并记录执行文件 SHA-256。普通安装和诊断都不下载浏览器。离线环境可以预置同一版本的 Playwright 浏览器缓存（`PLAYWRIGHT_BROWSERS_PATH`），或者使用：

```bash
fastppt render status --browser-path /absolute/path/to/chromium --json
fastppt preview render --browser-path /absolute/path/to/chromium --output ./preview
```

保留 Chromium sandbox。缺少引擎或 Linux 系统库会给出诊断，不自动运行 sudo。显式路径只证明本次探测可用，不代表所有系统浏览器兼容。渲染诊断记录浏览器版本、区域设置、字体声明和失败资源；缺失必要资源、未就绪组件或 Vite 编译错误不会作为成功图交付。

内部 render cache 默认上限 2 GiB，配合七天清理周期。`FASTPPT_RENDER_CACHE_MAX_BYTES` 可设置正整数字节数。有效命令所有权和待审核导出证据受到保护，因此受保护文件可能暂时超过容量。用户交付目录不参与缓存清理。

## 持续预览和生成等待

```bash
fastppt preview render --path slides.md --output ./preview --watch
fastppt deck generate --input-file generation.json --json
fastppt session wait --harness codex --session <id> --timeout 900000 --json
```

watch 合并短时间变更，绑定 Markdown、相对资源、组件、配置、锁文件、主题、母版、规则及打包字体的摘要。输入改变会重建对应 Slidev 实例；捕获前后和发布前再次核验，丢弃过期结果。失败保留最近成功图片，manifest 标为 `stale` 并记录错误。连续编辑期间不进行页级增量复用。远程资源不作为跨运行可信缓存。

`--timeout` 限制准备、捕获、转换和交付的总时间，默认/最大 900000 ms；watch 按轮次计算。Ctrl+C/SIGTERM 取消本命令的任务并释放租约。生成回执仍不代表完成；活动 generation run 计入临时服务存活条件。`session wait` 区分完成、失败、取消、等待审批/用户输入和超时。

## 审核与实际 PPTX 预览

```bash
# 只有明确启用或既有策略要求时才进入审核
fastppt deck export --review --output ./presentation.pptx --result-version 1 --json
fastppt deck export-status --job <id> --preview both --output ./review --json
fastppt deck export-review --job <id> --decision approve --output ./approved.pptx --json
fastppt deck export-review --job <id> --decision reject --json

# 需要系统安装 LibreOffice 和 Poppler
fastppt preview render --file ./presentation.pptx --engine libreoffice --output ./actual-preview
fastppt deck export --output ./presentation.pptx --preview pptx --result-version 1 --json
fastppt deck export --output ./presentation.pptx --preview both --result-version 1 --json
```

审核状态和证据可在临时服务退出后恢复。普通 download 接口在批准前不可用；受控 review-source 接口只为应用适配器读取暂存文件，不隐式批准。批准和下载都重新校验文件摘要与当前规则/源稿绑定。拒绝保留拒绝状态并返回未成功的导出结果。

整页照片或背景图片不会因覆盖面积而阻断 PPTX 导出。源稿包含文字时，导出仍校验原生可编辑文字；包结构、页数、资源引用和内容完整性校验继续执行。

实际 PPTX 预览使用独立 LibreOffice profile，转换实际文件为 PDF，再由 Poppler 生成 PNG。页数与 PPTX ZIP 结构核对，manifest 绑定源 PPTX 哈希、LibreOffice 版本、系统字体集摘要（可用时）、PDF 字体、区域设置和图片摘要。缺少适配器时明确失败；PPTX 已交付而附加预览失败则返回 `partial`、非零退出码和成功文件路径。

`--preview both` 交付配对页面、差异图和 `difference.json`，检查文本缺失/页序、归一化文字框位移、页外内容、可能的字体替换及像素差异。默认位置容差为归一化坐标距离 0.05，像素差异阈值为每通道 24；这些是诊断信号，报告始终标为 `needs-human`。PDF 和源稿文字框不可提取时标为 unverified。

源稿截图、PPTX 对象结构、指定应用静态渲染、应用内编辑是四项独立证据。LibreOffice 结果不能证明 PowerPoint/WPS/Keynote 的呈现、编辑保存或动画播放。当前应用编辑状态保持 `unverified`。

## 自动化输出与兼容

旧核心命令默认 JSON 保持兼容，`--human` 显式使用摘要。新命令默认可读摘要；`--json` 的 stdout 只有最终对象，进度写 stderr。`--result-version 1` 为旧渲染命令选择版本化结果；新命令直接使用 `schemaVersion: 1`，包含状态、artifacts、verification、timings 和结构化 error。

退出码为成功 0、未成功 1、中断 130。`review-required`、`needs-input`、`partial`、质量错误均为非零。错误包含 `code/stage/message/retryable`，适用时附任务 ID 和内部产物路径。

`--display auto|inline|none` 按终端能力选择 iTerm/WezTerm 或 Kitty 图像协议，重定向和 CI 不输出控制字符。无法显示图片仍交付文件；只有显式 `--open` 才调用系统打开器。独立安装包的 MCP stdio 入口复用同一个 RuntimeCoordinator，不要求 MCP 自己启动浏览器。

## 验证与平台

可重放入口：

```bash
pnpm --filter @fastppt/slidewave build
pnpm --filter @fastppt/cli build
pnpm --filter @fastppt/cli pack --pack-destination /tmp/fastppt-package
# 在另一个临时目录安装该 tarball，确保原生依赖构建脚本按包管理器要求执行
node tests/e2e/scripts/cli-runtime-scenarios.mjs --cli /installed/cli/dist/runtime/cli.js
```

Linux 已验证真实 tarball、中文/空格路径、无 DISPLAY、原生文字/表格、异步组件、并发、审核恢复、watch、中断及实际 LibreOffice 回渲染。CLI 冒烟入口已删除；运行时场景保留独立的行为回归。已有样本、主题限制及尚未通过的 Web 交互用例见 [实施与验证记录](validation/cli-headless.md)。macOS/Windows 的代码路径存在，实机验证仍待补；未将这些平台标为完整支持。
