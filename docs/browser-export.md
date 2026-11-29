# PPTX 导出迁移到用户浏览器

## 结论

产品默认采用「用户浏览器捕获 + Bun 组装 PPTX」。Go 继续负责身份、项目权限和任务入口；Bun 提供 Slidev 编译/预览与 OOXML 编码，不启动服务端浏览器。工作台布局不变。捕获期间用户需要保持页面打开。

`useGatewayClient.createExport` 显式选择 `web` 捕获任务。任务领取、心跳与完成提交使用绑定到项目和任务的令牌，并保留输入修订检查。修正预览、事件流和捕获 URL 后，所有请求均保留 Go 的项目网关前缀，避免绕开项目路由。

`FASTPPT_HEADLESS_RENDER=0` 为产品默认值；自动化离线任务显式设置为 `1` 才加载 Headless Worker。默认不会挂载服务器 Chromium、浏览器缓存或额外浏览器运行库。CLI 无人值守路径仍可以选用独立 worker。

## 方案比较

| 方案 | 服务端浏览器 | 客户端负担 | 功能与实施状态 |
| --- | --- | --- | --- |
| 用户浏览器捕获，Bun 组装 | 无 | DOM 排版与逐页捕获 | 产品默认路径；复用字体嵌入、母版、动画与导出审查 |
| 浏览器捕获并生成 PPTX | 无 | 捕获、对象编码、ZIP 内存 | 原型已分离；支持可编辑文本、形状等，SVG 兼容预览需主线程 Canvas |
| Web Worker 对象编码 | 无 | Worker CPU 与内存 | 原型验证中文文本和原生形状；用 transferable ArrayBuffer 返回文件 |
| 结构化文稿直接生成 OOXML | 无 | 可在前端或 Go 中执行 | 适合有明确布局的结构化模板；不能直接复现任意 Vue/CSS 布局，需另建布局规则 |

PptxGenJS 已是 Slidewave 的依赖，不必为了前端导出再引入一套编码器。官方支持浏览器输出：[保存文件](https://gitbrent.github.io/PptxGenJS/docs/usage-saving/)、[运行环境](https://gitbrent.github.io/PptxGenJS/docs/integration)。Slidev 官方的浏览器 PPTX 导出目前主要是页面图像；不直接替代本产品要求的可编辑对象：[Slidev 导出说明](https://sli.dev/guide/exporting)。

## 共享编码器与原型

`src/core/presentation.ts` 和无平台依赖的 DrawingML 辅助逻辑由 Node 与浏览器共用。`src/server/presentation.ts` 只补充文件系统写入。新增 `@fastppt/slidewave/browser/export` 返回 ArrayBuffer、警告与对象报告，不导入 Playwright、Sharp 或 Node 文件系统。生产工作台暂不切换到该实验入口。

一次性原型验证脚本已删除。此前曾在浏览器中验证两种路径：Worker 编码原生文本/形状；主线程编码含 SVG 的完整样本。测试解包 PPTX 检查中文 DrawingML 文本、原生形状、SVG 媒体及有限坐标。实测最小化编码包为 773,808 字节，gzip 216,191 字节；原生对象样本 PPTX 为 48,313 字节。这是可复现样本的产物大小，不是大文稿性能结论。该原型只有小型样本验证，尚无大文件、移动端、跨浏览器或 PowerPoint/LibreOffice 视觉一致性结论。

纯前端模式尚未迁移服务端的完整母版合成、动画后处理、字体子集与嵌入、模板规则审查。不能将实验入口作为完整导出的无提示替代。下一步应给编码器注入 SVG 预览回调：主线程负责 Image/Canvas，Worker 负责原生对象、XML 和 ZIP；每页处理完释放快照与中间位图，并加入取消、大小限制和移动端能力检查。字体使用 CDN 展示不等于 PPTX 已嵌入字体，两者分别处理。

## 已完成验证

- Slidewave 50 个测试文件、295 项测试通过；浏览器与服务端类型检查、包构建通过。
- 已移除独立产品冒烟脚本；此前验证过的路径为：真实浏览器创建文稿、捕获、审查确认、下载可编辑 PPTX；服务端设置 `FASTPPT_HEADLESS_RENDER=0`，浏览器路径故意无效，运行时未注册 headless worker。
- 登录/管理台保持 DENY；仅已授权项目的预览设置 SAMEORIGIN，保证前端捕获 iframe 能工作。
- 生成文件通过 ZIP/OOXML 检查；尚未进行 PowerPoint 或 LibreOffice 中的视觉回归。
