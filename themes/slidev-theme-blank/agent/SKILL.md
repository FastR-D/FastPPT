---
name: fastppt-theme-blank
metadata:
  id: fastppt-theme-blank
  version: 0.1.0
description: Create, edit and review decks using slidev-theme-blank.
---

# Theme authoring

Read theme-rules.md and theme-design.json. Start from the registered `blank` layout (or `cover`); the design tokens are optional defaults.

## Design system

This is a blank theme: the tokens below are neutral defaults, not constraints. Compose each slide freely with HTML and CSS and introduce colours, type and spacing as the content needs, keeping CSS scoped to the slide.

### Foundation

- canvas: `#FFFFFF`
- ink: `#111827`
- muted: `#6B7280`
- primary: `#1F2937`
- accent: `#2563EB`
- surface: `#F8FAFC`
- border: `#E5E7EB`
- heading font: `Noto Sans SC`
- body font: `Noto Sans SC`
- density: balanced; maximum 6 purposeful colours per slide.
- image treatment: No preset frame, crop, filter or overlay; the agent decides the treatment per slide.

### Visual review loop

1. Open the generated `theme-samples/<theme-id>.md` deck in FastPPT Preview.
2. Call `review_theme_design_samples` and inspect all reported quality or overflow issues.
3. If a structural issue appears, call `design_theme_system` again with a revised complete design contract, then regenerate the samples.

## Registered layouts

- `blank`: Empty full-bleed canvas with no preset structure; the agent composes the whole slide freely with HTML and CSS.
- `cover`: Optional minimal title slide with only a title and subtitle; the agent controls all styling.

## Registered components

- No signature components registered.

## Blank layout notes

`blank` keeps a default safe margin so plain Markdown never touches the slide edge. For a full-bleed composition set `--blank-padding: 0` on the slide, or position children with `position: absolute; inset: 0`.
