# FastPPT CLI core

The CLI and MCP invoke the same services, schemas, path policies and browser
capture delegates. Discover the current schema with `fastppt tools list --json`.
Every tool is callable as `fastppt tools call <tool_name> --input-file args.json`.
No source-tree scripts or guessed filesystem paths are needed.

```bash
fastppt theme list --json
fastppt theme manifest --theme slidev-theme-academy --json
fastppt theme rules --theme slidev-theme-academy --json
fastppt theme skill --theme slidev-theme-academy --harness codex --json
fastppt theme custom-search --theme slidev-theme-academy --query "对比 comparison" --json
fastppt theme custom-read --theme slidev-theme-academy --id evidence-comparison --json
fastppt skills install --json
fastppt deck read --path slides.md --json
fastppt deck write --path slides.md --content-file draft.md --revision <revision>
fastppt deck format --path slides.md
fastppt deck validate --path slides.md --json
fastppt render install
fastppt doctor --scope render --dir ./workspace
fastppt preview render --path slides.md --output ./preview
fastppt deck quality --path slides.md --all --json
fastppt deck overflow --path slides.md --slide 1 --json
fastppt deck export --path slides.md --output ./presentation.pptx --preview slidev --json
```

`--dir` scopes core operations to an existing workspace. Input/content files are
local staging inputs resolved relative to the shell's current directory; actual
core writes still use workspace-relative paths and the WorkspaceService policy.
JSON input must be an object. Named flags override JSON fields. `--json` returns
structured errors, and unsuccessful validation or inspection exits nonzero.
The default/max core tool timeout is 900000 ms; `--timeout` can shorten it.

Theme create/import/design, deck reads/writes/format/validation, assets and icons
work without the Gateway. Generation, PNG preview, inspections and editable PPTX
export automatically acquire a compatible runtime and an independent headless
Worker. Run `render install` once; no Web window is required. Existing services
are reused and user-started Gateways remain running. Interactive `preview start`
and image-production state still use an existing Gateway. Render commands refresh
changed theme bindings; `theme rescan` also updates a manually running registry.

Use `--runtime existing` to prohibit service startup, and explicit
`--capture web` for interactive/legacy capture. Source PNG preview needs headless.
`--browser-path /absolute/executable` probes an existing browser. Browser installation
is explicit, version-pinned, and never performed by ordinary postinstall/doctor.

`--slide`, `--slides 1,3-5`, and `--all` are mutually exclusive. Preview defaults
to all pages; inspections keep their existing single-page default. User output is
relative to cwd and may be outside the workspace. Output exists errors preserve
files; `--overwrite` replaces only this command's managed files. `--output-name`
must equal the output basename when both are supplied.

```bash
fastppt preview render --output ./preview --watch
fastppt preview render --slides 1,3-5 --output ./selected --format both
fastppt deck export --output ./deck.pptx --preview both --result-version 1 --json
fastppt preview render --file ./deck.pptx --engine libreoffice --output ./actual
fastppt deck export-status --job <id> --preview both --output ./review --json
fastppt deck export-review --job <id> --decision approve --output ./approved.pptx --json
```

Actual PPTX previews require LibreOffice and Poppler. They use the actual file,
verify page count and hashes, and record application/font/locale evidence.
Source PNG/PDF, native PPTX structure, application rendering, and application
editing remain separate states. `both` also produces a diagnostic difference
report; it always requires human interpretation. Source `--format pdf|both`
adds an explicitly labelled raster source PDF to the PNG delivery.

Review images are available before approval. Never approve automatically just to
read staging artifacts. `partial`, `review-required`, `needs-input`, quality errors
and unavailable engines exit nonzero. A saved PPTX remains available when its
optional application preview fails. Report the artifact and the failed stage.

Existing commands keep their default JSON shape; `--result-version 1` opts into
the versioned result. New commands default to a human summary and use versioned
JSON with `--json`; stdout contains one final object, without progress or terminal
escapes. `--human` selects summaries for existing commands. `--display` detects
supported terminals; CI/redirected output never emits image controls. Only explicit
`--open` invokes the system opener. Exit codes: 0 success, 1 unsuccessful, 130 cancel.
Watch keeps the last successful images with `stale` on failure; timeout applies
per round. Other command deadlines include preparation, capture and delivery.

## AI generation input

Save the following JSON as `generation.json`, adjusting the user's brief:

```json
{
  "harness": "codex",
  "title": "Product update",
  "prompt": "Create a presentation in product-update.md using the supplied profile.",
  "profile": {
    "version": 1,
    "conversationMode": "create-slide",
    "target": { "markdownPath": "product-update.md" },
    "artifactRoute": "generate",
    "audience": "Product team",
    "communicationIntent": "briefing",
    "narrativeMode": "briefing",
    "language": "en-US",
    "theme": { "mode": "registered", "themeId": "slidev-theme-academy" },
    "preservation": {},
    "reviewPolicy": "standard"
  }
}
```

Run `fastppt deck generate --input-file generation.json --json`. It returns a
session ID and generation run receipt. Follow with
`fastppt session wait --harness codex --session <id> --json`.
Active generation runs retain the temporary runtime after dispatch. Review the actual
run outcome, files and quality before declaring generation complete.

## Theme design input

`theme create` takes `{themeId, displayName, design}`; `theme design` takes
`{themeId, design}`. `design` is a versioned contract containing `foundation`
(colors, typography, geometry), `layouts`, `components`, and `rules`. Use the
schemas returned by `tools list`, and read the theme-creation Skill for review.
New themes are created exclusively; an existing theme ID causes an error.
