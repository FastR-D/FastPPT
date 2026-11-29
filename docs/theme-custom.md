# 主题推荐版式

每个主题可以在包根目录的 `custom/` 中维护推荐版式。它与通用 resources 使用相同的
“检索摘要 → 按需读取源码 → 迁移到目标页”流程，检索范围限定为明确指定的主题。
`layouts/*.vue` 定义 Slidev 布局；`custom/pages/*.md` 保存基于这些布局的完整单页
Markdown、HTML、插槽与局部 CSS。助手复制和修改源码，文字仍可编辑。

```text
slidev-theme-example/
  custom/
    index.json
    pages/
      evidence-comparison.md
    assets/
      comparison.svg
```

`custom/index.json` 示例：

```json
{
  "version": 1,
  "entries": [
    {
      "id": "evidence-comparison",
      "title": "证据对比",
      "description": "两个方法在同一口径下的结果与适用边界。",
      "tags": ["对比", "comparison", "研究"],
      "kind": "layout",
      "density": "balanced",
      "layout": "split",
      "file": "pages/evidence-comparison.md",
      "assets": ["assets/comparison.svg"],
      "source": "Original theme composition",
      "license": "MIT"
    }
  ]
}
```

`layout` 必须存在于当前主题的 manifest 中；单页 frontmatter 中声明相同的 layout，
不写全局 `theme`。CSS 使用唯一的 slide class，并随源码一起迁移；多次复用同一版式时
为各页改用不同的 class。`kind` 可为 `layout` 或 `diagram`，`density` 可为 `airy`、
`balanced` 或 `dense`。省略这两项时默认为 `layout` 和 `balanced`。
素材都放在 `custom/assets/` 下，从页面使用 `../assets/...` 引用；读取器会自动发现
Markdown 图片、HTML 属性及 CSS url 中的直接素材引用。`assets` 可补充 SVG 字体等
间接依赖，没有额外依赖时使用空数组。
来源与许可必填；样例中的事实、数值与引用必须由目标文稿的真实资料替换。

MCP 提供 `search_theme_custom`（themeId、query、kind、density、limit、offset）和
`read_theme_custom`（themeId、id、maxChars）。主题 manifest/list 响应中的 `custom`
给出版式数量与工具名称。读取返回完整单页源码、sourcePath、来源许可，以及每个素材的
相对引用和绝对本地路径。超出 maxChars 时 markdown 为 null，助手需读取 sourcePath 或
增大预算，不会收到可被误认作完整页面的截断源码。

```bash
fastppt theme custom-search --theme slidev-theme-academy --query "对比" --json
fastppt theme custom-read --theme slidev-theme-academy --id evidence-comparison --json
```

HTTP 对应 `GET /api/v1/themes/:themeId/custom` 和
`GET /api/v1/themes/:themeId/custom/:id`，查询参数与工具一致。
素材迁入文稿的 assets 目录后重写相对路径；保留文稿全局 frontmatter、主题选择和其他
页面。推荐版式不改变主题规则，版式 ID 不作为 Slidev layout 名使用。助手优先选择匹配
的当前主题版式，无匹配项时继续检索 resources 或自行编排。

旧主题没有 custom 目录时返回空列表；新建和 PPTX 导入主题自动创建空索引。内置主题均
提供 custom 目录，其中 Academy、Landing、Xiaomi 各有两个起始版式。后续可以按主题
补充，不要求为所有主题复制同一套通用结构。

custom 文件参与主题内容摘要和注册表版本计算。目录、索引、页面和素材变更后运行
`fastppt theme rescan --json`，或重启使用该主题的 MCP/CLI 运行时；旧快照会拒绝继续读取
变化后的推荐版式。索引校验会拒绝重复 ID、未注册 layout、多页源码、路径越界、符号链接
和缺失文件。模板随主题复制、安装与 CLI 打包，主题发布的 files 列表也应包含 custom。
目录收录只证明可发现和读取；迁移后仍需 format、validate 和预览检查，必要时验证可编辑
PPTX 导出。
