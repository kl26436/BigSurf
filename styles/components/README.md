# Components Quick Reference

**Before writing new CSS**, check here to see if a pattern already exists. The rules this enforces are pinned in [CLAUDE.md § Design System Rules](../../CLAUDE.md).

## When you need…

| You need… | Use | File |
|---|---|---|
| A list item with `[icon][title/subtitle][trailing]` | `.row-card` (+ modifier) | [cards.css](cards.css) |
| A one-prominent-card-per-metric hero | `.hero-card` | [cards.css](cards.css) |
| A section header inside a full-page view (back arrow + title + action) | `.page-header` + `.page-header__back` / `__title` / `__save` | [page-header.css](page-header.css) |
| A section label between fields in a form | `.sec-head` (+ optional `.count` / `.sec-head__action`) | [page-header.css](page-header.css) |
| A horizontal chip/pill selector | `.chip` (+ `.chip.active`, `.chip.cat-push` / `.cat-pull` / …) | [chips.css](chips.css) |
| A search input with icon | `.field-search` (+ optional `.field-search--sticky` for modals) | [fields.css](fields.css) |
| A labeled form input | `.field` wrapping `.field-label` + `.field-input` | [fields.css](fields.css) |
| A `±` stepper for numeric input | `.stepper-card` + `.stepper-row` + `.stepper` | [fields.css](fields.css) |
| Primary solid-pill save button in page header | `.page-header__save` | [page-header.css](page-header.css) |
| Circular back button in page header | `.page-header__back` | [page-header.css](page-header.css) |
| Full-width primary CTA (page footer) | `.btn-primary` (+ `.btn-full`, or inside `.page-footer`) | [buttons.css](buttons.css) |
| Compact secondary button | `.btn-secondary` + `.btn-sm` | [buttons.css](buttons.css) |
| Icon-only button (non-destructive) | `.btn-icon` (44px) or `.btn-icon.btn-icon--filled` (on a card) | [buttons.css](buttons.css) |
| 2-4 option exclusive segmented toggle | `.segmented` with `<button>` children (add `.active`) | [segmented-control.css](segmented-control.css) |
| On/off toggle for a preference | `.toggle` with `.on` class for state | [fields.css](fields.css) |
| Grouped list of interactive rows (settings, detail pages) | `.group` + `.srow` (icon + info + optional right) | [grouped-rows.css](grouped-rows.css) |
| An empty page | `.empty-state` + `.empty-state-icon` / `-title` / `-description` / `-actions` | [empty-states.css](empty-states.css) |
| An empty sheet or section | `.empty-state-compact` (+ `.empty-state-hint`) | [empty-states.css](empty-states.css) |
| Something loading | `.skeleton`, `.skeleton-card` | [empty-states.css](empty-states.css) |
| A button that throws something away | `.btn.btn-danger` (red words, no fill); `.btn-text.btn-danger` for a small one | [buttons.css](buttons.css) |
| Picking a body part or muscle | `.muscle-row`, filled by `drawMuscleStrip` | [muscle-pictures.css](muscle-pictures.css) |
| Exercises with pictures, two across | `.ex-grid` of `.ex-tile` (`exerciseGridHtml`) | [exercise-grid.css](exercise-grid.css) |
| One exercise's animation, steps and muscles | `.guide-clip`, `.guide-section` | [exercise-guide.css](exercise-guide.css) |
| A bottom sheet | `openSheet()`, never your own markup | [sheet.css](sheet.css) |
| An ask before something, or for a name | `confirmSheet()` / `promptSheet()` | [confirm-sheet.css](confirm-sheet.css) |
| A message at the bottom, with Undo | `showNotification()` | [toast.css](toast.css) |
| A choice row inside a sheet | `.js-row` | [quick-edit-sheet.css](quick-edit-sheet.css) |
| The Workouts, Exercises, Progress tabs | `.compact-tabs` | [library-tabs.css](library-tabs.css) |
| A gym or machine card | `.gym-card`, `.machine-line` | [gym-card.css](gym-card.css) |
| A tip shown once | `.first-use-tip` | [first-use-tip.css](first-use-tip.css) |
| 1M / 3M / 1Y above a chart | `.range-filter` | [range-filter.css](range-filter.css) |
| Workout completion summary modal | `.completion-summary` + `.completion-stat` / `.completion-prs` | [completion-summary.css](completion-summary.css) |
| Inline body-weight banner during a workout | `.bw-banner` (+ `.bw-banner--prompt` when unset) | [bodyweight.css](bodyweight.css) |

## Don't reinvent

These patterns have been consolidated — don't create new classes for them:

- **Rows**: not `.recent-workout-item`-style compound classes; use `.row-card` + modifier
- **Section headers**: `.sec-head` (`h3` + optional `.sec-head__meta` / link / `.sec-head__action`; `--compact` on Home and the Plan page, `--inset` on edge-to-edge drill-downs) or `.group-label` (grouped settings; `--band` for a sticky list group). Not `.stats-section-header` / `.dash-section-head` / `.d-sec-head` / `.section-header` (all deleted).
- **Search inputs**: not `.history-search-input-wrapper` / `.exercise-search-wrapper` / `.aw-sheet__search` (all migrated); use `.field-search`
- **Save button**: not `.btn-save` (migrated); use `.page-header__save`
- **Back button**: not `.btn-back` / `.back-btn` (migrated); use `.page-header__back`

## Naming

BEM-ish: `block__element--modifier`.

- **Block**: kebab-case, short prefix when screen-specific (`aw-pill`, `bp-card`, `dash-template-row`). Visual primitives unscoped (`.chip`, `.row-card`).
- **Element**: `block__element` (two underscores).
- **Modifier**: `block--modifier` (two hyphens).
- **Utility classes** (`.text-primary`, `.btn-block`, `.hidden`): exempt from BEM — they describe a property, not a component.

## Tokens (never hard-code)

All in [tokens.css](../tokens.css). A few you'll reach for:

| Category | Scale |
|---|---|
| Font size (what each is for: CLAUDE.md rule 6) | `--font-2xs` · `--font-xs` · `--font-sm` · `--font-base` · `--font-md` · `--font-lg` · `--font-xl` · `--font-2xl` · `--font-3xl` |
| Radius | `--radius-xs` · `--radius-sm` · `--radius-md` · `--radius-lg` · `--radius-pill` |
| Space | `--space-2` … `--space-80` |
| Color | `--primary` / `-bg` / `-border` / `-dark`; `--success` / `--danger` / `--warning` (+ `-bg` / `-border` variants); `--text-strong` / `-main` / `-muted` / `-secondary` |
| Category tint | `--cat-push` / `-pull` / `-legs` / `-core` / `-cardio` / `-arms` / `-shoulders` (+ `-bg` variants) |
| State | `--state-current` / `-done` / `-incomplete` / `-cancelled` (+ `-bg` variants) |
| Animation | `--anim-fast` / `-normal` / `-slow`; `--ease-out-expo` / `-back` / `-spring` |
| Z-index | `--z-sticky` (10) · `--z-header` (100) · `--z-overlay` (350) · `--z-modal` (500) · `--z-toast` (700) |

If you want a value that doesn't exist, **add it to tokens.css** — don't inline the RGBA.

## Running the audit

```bash
node scripts/design-audit.js          # shows all metrics vs budget
node scripts/design-audit.js --list   # lists the actual offending lines
node scripts/design-audit.js --strict # exits 1 if any budget exceeded (for CI)
```

`node scripts/standards-audit.js` lists every place that still does something its own way.

The budgets are at the top of each script, with what they mean. They only go down: when you beat a number, lower it. Never raise one to get a change through.
