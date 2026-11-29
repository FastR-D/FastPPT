---
name: fastppt-ppt-generate
description: Generate, revise, validate and export a FastPPT presentation using the CLI and registered theme Skills. Use for end-to-end PPT creation, AI deck generation, or editable PPTX delivery from a FastPPT workspace.
---

# Generate a presentation

Pair this Skill with `$fastppt` and the selected theme-specific Skill. The base
Skill owns slide quality, evidence, image production and editable visuals.
Use `fastppt tools list --json` for the authoritative schemas and
the installed base Skill’s `references/cli.md` for command examples.

1. Inspect the workspace with `fastppt tools call get_workspace --json` and
   registered themes with `fastppt theme list --json`. Use the explicit theme
   from the user's brief or session profile. Read its manifest, rules and Skill.
2. Run `fastppt skills install --json` if the required Skills are missing.
   Report installation conflicts and preserve modified Skills.
3. Convert the brief into a communication goal, argument spine, evidence needs
   and slide jobs. Reuse supplied audience, language and review preferences.
   Search the confirmed theme's recommended compositions with
   `search_theme_custom`; use `read_theme_custom` to migrate a fitting page's
   source, scoped CSS and assets while replacing sample content. Preserve the
   target deck's global frontmatter. Fall back to general resources or a new
   theme-native composition when no candidate fits.
4. For local authoring, write Slidev Markdown using
   `fastppt deck write --path slides.md --content-file draft.md --json`.
   When revising, read the current revision and supply `--revision` to prevent
   overwriting concurrent edits. Never silently replace existing content.
5. For generation by a managed Agent, prepare JSON with
   `harness` (`codex` or `claude`), `prompt`, optional `title`, and a complete
   `profile` matching `SessionDeckProfileSchema`. Use the generation example in
   the CLI reference; include the chosen theme and target Markdown path.
   Run `fastppt deck generate --input-file generation.json --json`.
   The command dispatches a background run. Retain its session/run IDs and
   wait with `fastppt session wait --harness codex --session <id> --json`.
   The CLI prepares the runtime and keeps active generation runs alive.
   A dispatch receipt is not evidence of a completed deck. Handle approvals,
   failures and requested user input through the managed session.
6. Run `deck format` and `deck validate` for the target path. Resolve errors.
   Run `fastppt preview render --path <path> --output ./preview --json`.
   Run `fastppt render install` once if the managed browser is absent, and
   `fastppt doctor --scope render` for diagnostics. No Web window is required.
   Use `deck quality` and `deck overflow` with `--all` or selected pages.
   Inspect actual rendered pages, line wrapping and internal collisions.
7. When the user requests PPTX delivery, run
   `fastppt deck export --path slides.md --output ./presentation.pptx --json`.
   The command waits for headless capture, conversion and validated download
   and returns the downloaded local artifact path. Report that exact path.
   Never substitute a queued job ID or a screenshot deck for editable delivery.
   Use `--preview both` only when actual PPTX previews are requested and
   LibreOffice/Poppler are available. Source PNGs, PPTX structure, application
   rendering and application editing are separate evidence. Inspect the
   difference report; font substitution and geometry flags require review.
   Handle `review-required` with export-status/export-review; never approve
   automatically to obtain review images. Preserve delivered PPTX on partial
   preview failure and report the unsuccessful additional stage.
8. Report edited files, validation and quality results, and remaining limitations.
   If preview or capture is unavailable, report the unverified stage clearly.
