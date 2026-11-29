# 无窗口 CLI 实施与验证记录

日期：2026-10-30。C0–C5 的功能代码已接通；本轮实机环境为 Linux、Node 22.22.2。macOS/Windows 实机和应用内编辑仍未验收。用户提出不需要连续压力测试后，停止追加该类测试；默认冒烟脚本不运行循环或性能基准。

## 实施范围

| 阶段 | 已实现能力 |
| --- | --- |
| C0 | 版本化捕获和结果协议、输入摘要绑定、本地 iframe 控制桥、旧 Web 协议隔离 |
| C1 | 独立 Chromium Worker、原子领取、心跳租约、attempt fencing、超时取消、失联重试、Web 共存 |
| C2 | 自动 Gateway/Worker 生命周期、并发复用、PNG/缩略图/overview/源稿 PDF、质量与溢出检查、可编辑 PPTX、原子交付、审核恢复 |
| C3 | 真实 tarball 安装、显式浏览器安装与诊断、打包字体和主题、仓库外依赖解析、旧接口兼容、CLI/MCP 共享协调器 |
| C4 | watch 输入变更与过期结果阻断、终端图片降级、结构化输出、生成等待、取消和资源清理 |
| C5 | LibreOffice 实际 PPTX 回渲染、应用 PDF/PNG、审核图、绑定哈希的配对差异报告、独立验证状态 |

## 工程检查

| 检查 | 结果 |
| --- | --- |
| Gateway 单元回归 | 21 个文件、140 项通过，包含任务调度、凭据隔离、命令租约过期回收、审核/下载绑定和缓存保护 |
| Slidewave 单元回归 | 50 个文件、295 项通过 |
| CLI 单元回归 | 5 个文件、13 项通过，包含参数、会话等待和主题安装更新 |
| render-runtime / render-worker | 分别 3 项 / 2 项通过，包含交付竞争、超时与文字几何/字体比较 |
| Slidev host / MCP / resources / config | 分别 7 / 31 / 7 / 4 项通过 |
| 浏览器边界检查 | 1 项通过；Gateway、MCP、转换器不持有浏览器启动器 |
| 类型和 lint | 涉及的 7 个项目类型检查通过；本轮修改文件定向 lint 通过，最后一处类型断言修正后 Gateway 类型和相关 lint 再次通过 |
| 新版 Web 租约捕获 | 真实浏览器专项 1 项通过，验证 Web 完成、headless 隔离及无租约提交拒绝 |
| Web 完整交互回归 | 23 项通过、5 项失败，详见下方限制；不能据此声称完整 Web 回归通过 |

## 安装包与真实闭环

使用 `pnpm pack` 产生 `@fastppt/cli@0.1.3` tarball，在仓库外安装并实际执行生产依赖构建脚本和 CLI postinstall。安装后的 CLI、MCP、Gateway、Worker、主题、字体和 Slidewave 资源均从安装目录读取；postinstall 未下载浏览器。

完成主题分发修正后的验收包 SHA-256 为 `cd2d4f73119bc546eeb3871557f30a167656422e637519fe8d1019f99db7af1e`。最后一处 Gateway JSON 类型写法调整仅影响类型表达，已单独通过类型和 lint；之后重新构建打包成功，最终包 SHA-256 为 `2edd01e9d60f314e2fe9487eb69dbe1b379802ded841bbd9ba73e79efe0148f3`。最终包位于 `/tmp/fastppt-cli-delivery-final/fastppt-cli-0.1.3.tgz`，未再次运行循环压力测试。

管理的浏览器为 Playwright 1.62.1 / Chromium 151.0.7922.34，真实启动探针报告 `sandbox: true`。未设置 DISPLAY；覆盖中文和空格路径、中英文原生文字、Markdown 原生表格、SVG 资源及异步 Vue 组件就绪等待。PPTX ZIP 实际包含原生文字和 `a:tbl`，未以源稿截图代替可编辑文件。

以下功能路径均以实际进程和文件验证：

- PNG、缩略图、overview、源稿 PDF、全部/选定页质量与溢出检查、可编辑 PPTX；输出冲突与缺少浏览器返回结构化失败。
- 并发命令复用临时运行时，最后使用者退出后 Gateway/Worker 关闭；手动 Gateway 保持运行，空闲 Worker 退出。
- 独立安装包 MCP stdio 完成 headless 质量检查和可编辑导出。
- 待审核任务经历临时服务退出后仍可恢复预览，普通下载保持阻断，显式批准后交付。
- watch 读取更新后的源稿；图片缺失时保留最近成功图并标为 stale；Ctrl+C 返回 130。
- 强制退出本次任务自己的 Worker 后，租约过期重新领取并成功交付；越界夹具由质量/溢出检查明确拒绝。
- Academy、Landing 的预览和导出通过；WHU teaching 的教学正文页通过。WHU 照片封面首次验收曾被 `full-slide-raster` 门禁拒绝；之后按用户要求移除该门禁，真实 CLI 照片封面导出复验通过，QA 无错误。主题冒烟恢复使用照片封面夹具。

## 实际应用证据

LibreOffice 7.3.7.2 `30(Build:2)` 配合系统 Poppler 22.02.0，将实际交付 PPTX 转为 PDF/PNG，核对了两页页数和文本。示例文件 SHA-256 为 `258ee097d942222b427bd1ef8a6f1aa79b419732ec8b67298ac96e71872cc722`，运行区域设置为 `C.UTF-8`，字体集摘要为 `630adc09d0c3751917f3ec90f9807eb9b56ee5d2b2f717f3c52ed02bae959a02`。

配对图已人工查看。两页差异像素比例分别为 0.02472 和 0.01506，未检测到文本缺失；PDF 实际使用 DejaVu/Noto 字体，源稿声明 MiSans，字体替换及字重/基线差异需要复核。差异报告保持 `needs-human`，应用编辑状态保持 `unverified`。文字框位移、页界裁切和字体比较另有定向测试；像素阈值不能替代这些检查。

本机 Codex 附带的 Poppler 包装器依赖 GLIBC 2.38，不能在当前系统运行。真实应用测试通过 `PATH=/usr/bin:$PATH` 使用系统 Poppler；默认包装器失败时，CLI 会明确报告应用预览不可用或部分失败，不把源稿图标成应用图。

## 移除整页栅格图门禁后的复验

按用户要求删除 `full-slide-raster` 错误码及图片覆盖面积判定。源稿原生文字期望、包结构、页数、资源引用等检查继续执行。导出验证及策略定向回归共 15 项通过，覆盖整页照片叠加原生文字、无文字照片页，以及应该保留的文字缺失拒绝。Slidewave/CLI 构建、Slidewave 类型检查和修改文件 lint 均通过。

使用新构建的 CLI 对 WHU teaching `layout: cover` 执行一次真实 headless 导出，结果为 completed，QA 为 `ok: true`、无 issues。最终 PPTX 回读确认存在覆盖整页的图片及中英文原生文字。没有追加连续压力测试。

本次安装包为 `/tmp/fastppt-cli-raster-gate-removed/fastppt-cli-0.1.3.tgz`，SHA-256 为 `079cfdc3aed0c85355bac3dfcb7cd6ae52746f0837599b077b00c8c3887f9156`。原始命令结果和结构回读记录位于 `/tmp/fastppt-raster-gate-cover-result.json`。

## 已有性能样本

用户停止连续压力测试前已完成 20 轮样本；后续未追加循环压测。下表记录已有数据，默认复现命令不包含 `--loops` 或 `--bench`。RSS 仅为 CLI 进程峰值，不是浏览器及整个进程树的总峰值，单机耗时不构成性能承诺。

| 页数 | 源稿预览耗时 | 可编辑导出耗时 | CLI 预览 / 导出峰值 RSS（KiB） |
| --- | --- | --- | --- |
| 1 | 11393 ms | 5154 ms | 263064 / 249784 |
| 20 | 10786 ms | 6516 ms | 252608 / 253472 |
| 100 | 22133 ms | 17985 ms | 299128 / 247280 |

## 剩余边界与复现

完整 Web 交互回归失败点为 `fastppt.spec.ts` 的完整工作区流程（预期 missing 文本未出现）、创建向导命令按钮、隐藏的规则例外控件、隐藏的动画预设控件，以及 `native-table.spec.ts` 的隐藏导出选项/页面崩溃。CLI 和租约 Web 专项通过不覆盖这些交互失败，尚未修复。

PowerPoint/WPS/Keynote 的打开、修改对象、保存重开及动画播放未验证。macOS/Windows 的进程、路径、浏览器和字体分支仍需各自实机验收。

可重放夹具为 [运行时场景](../../tests/e2e/scripts/cli-runtime-scenarios.mjs) 及 [Web 捕获专项](../../tests/e2e/specs/render-capture.spec.ts)。[使用说明](../cli-headless.md) 提供真实安装包运行步骤。运行时场景的 `--chaos` 可单独验证一次 Worker 恢复，不属于默认循环压测。

本机原始证据位于 `/tmp/fastppt-installed-acceptance-2/acceptance.json`、`/tmp/fastppt-final-runtime-scenarios/scenarios.json`、`/tmp/fastppt-manual-runtime-evidence.json`、`/tmp/fastppt-theme-matrix-results.json`、`/tmp/fastppt-whu-body-results.json` 和对应目录中的产物。它们是临时本地证据；本文件保留关键结论、哈希和复现入口，未将二进制产物或运行时凭据提交到仓库。
