# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

**Big Surf Fit** is a mobile-first web app for planning and tracking gym workouts, with a Firebase backend:
- A plan that keeps going: made from a few questions, by the coach, or a week people set themselves
- Ready-made workouts by body part, level, time and gear, and "Add as I go"
- The lift screen: sets, rest, machines and gyms, with the exercise following the machine
- An exercise library with pictures, muscles, steps and progress
- History, records, goals, body weight, DEXA and a weekly report card
- An AI coach

## Tech Stack

- **Frontend**: Vanilla JavaScript (ES6 modules), HTML5, CSS3
- **Backend**: Firebase (Firestore for data, Firebase Auth for authentication)
- **Testing**: Vitest (`npm test` to run, `npm run test:watch` for watch mode)
- **No build process**: Direct ES6 module imports in browser
- **CDN**: Firebase SDK 10.7.1, Font Awesome 6.0.0. Maps are Apple's (MapKit JS), only inside `clip/map/index.html`, a page of its own shown in a frame by `js/core/ui/gym-map.js`. What Apple finds (names, addresses, positions) may be shown beside its map but never saved, only a place's id (`placeId` on a gym); saved positions come from the phone, a pin the person moved, OpenStreetMap or a shared gym. No chart library — every chart is hand-rolled inline SVG in `js/core/features/charts/`

## Application Architecture

### Core State Management

The application uses a centralized state object (`AppState`) located in [js/core/utils/app-state.js](js/core/utils/app-state.js):
- All global state lives in `AppState` object
- No external state management library
- Direct property mutation pattern
- State is exported and imported where needed

### Module Structure

**`npm run files` prints every file with what it says about itself; `npm run files -- plan` only the ones that mention "plan".** It reads each file's header comment, so it can't go out of date: start a new file with one plain sentence saying what it's for, and don't add a file list here.

| Folder | What's in it |
|---|---|
| `js/main.js` | Entry point; puts handlers on `window` |
| `js/core/data/` | Firestore reads and writes, caches, catalogs, migrations, import and export |
| `js/core/features/` | The rules. Mostly pure, tested, no DOM; some are copied to `functions/` (see Mirrored rule modules) |
| `js/core/ui/` | Pages and sheets |
| `js/core/workout/` | The lift screen, starting and finishing, editing past workouts |
| `js/core/utils/` | State, dates, config, errors, names, push |
| `functions/` | Cloud Functions: the coach, the Sunday job, notifications |

New features split the same way: rules in `features/<name>.js` (pure, tested), screens in `ui/<name>-ui.js`, styles in `styles/pages/<name>.css`.

Two are generated in part: a catalog machine's `pattern` in `equipment-catalog.js` (re-run `scripts/stamp-catalog-patterns.mjs` after editing) and the preload lines in `index.html` (`npm run build:preload` after adding or removing a module).

The live machine catalog (`equipmentCatalog/`) holds more than `equipment-catalog.js`: add to it with `scripts/load-catalog-facts.mjs`, never re-seed it.

### Progress and its pages

1. **Progress** (`progress-ui.js`), one of the library's four tabs: sets per muscle, what's going up, stuck or down →
2. **One muscle** (`renderMusclePage`, same file) →
3. **One exercise** (`exercise-detail-ui.js`): How, Progress, Equipment

The library's tabs are Exercises, Progress, Machines and Gyms (`library-switcher.js`). Gyms (`gyms-page-ui.js`) is the only place to find or add a gym or open a gym's page. The drop-down on Machines only switches which gym's machines show.

Body weight and body composition have their own (`metric-detail-ui.js`, `composition-detail-ui.js`). Home has no stats beyond one progress line. Math comes from `js/core/features/metrics/aggregators.js` and `js/core/features/exercise-trends.js`; all charts are the SVG primitives in `js/core/features/charts/`. Back navigation uses the navStack in navigation.js.

### CSS Architecture

`styles/index.css` imports everything; the order matters. Tokens, then `components/` (shared pieces: [styles/components/README.md](styles/components/README.md) says which to use when), then `pages/`, then `utilities.css`.

- `tokens.generated.css` is the brand kit's file: never edit it, copy it again from the kit. `tokens.css` holds only what the kit doesn't have, and never redeclares one of its names (brand-tokens.test.js).
- `fonts.css`: self-hosted Barlow 400–700 and Barlow Condensed 800. `index.html` preloads two; the service worker keeps them all.

### Test Structure

Tests use Vitest and IMPORT THE REAL SOURCE MODULES — do not re-implement logic in tests. Conventions:
- Pure modules (config.js, streak-tracker, training-insights, ui-helpers math) import directly.
- Modules whose import graph pulls Firebase use `vi.mock('../../js/core/data/firebase-config.js', ...)` backed by the shared in-memory factory in [tests/fixtures/firestore-mock.js](tests/fixtures/firestore-mock.js) (supports doc/collection/getDocs/setDoc/query/where/orderBy). Mock `ui-helpers.js` when the graph touches the DOM at import time.
- Server code (`functions/*.js`) gets [tests/fixtures/admin-db-mock.js](tests/fixtures/admin-db-mock.js) — an Admin-SDK fake (set/merge, where `== != >= <= > < in`, orderBy, limit, `snap.ref`) that records every write in `db.writes`.
- Coach executors return errors via `asToolError` / `toolError` only — `{error:{code, message, hint?}}`, never a bare string (tested).
- DOM tests opt into jsdom per file with a first-line `// @vitest-environment jsdom` (see page-lock / sheet tests); the default environment stays node.
- A few tests still mirror logic that only exists inline in render functions (or in deliberately-unexported active-workout functions). Those carry a `// MIRRORS: <file>#<function> (lines N-M)` header — keep them in sync when touching the source, or better, extract+export the function and convert the test.
- Adding `export` to an existing internal function purely for testability is allowed (zero runtime impact — nothing in the app imports it).
- [window-wiring.test.js](tests/unit/window-wiring.test.js) statically verifies every inline `onclick` handler (index.html + JS template strings) resolves to a `window.*` assignment — it will fail your PR if you render a handler without wiring it.
- `npm run test:coverage` reports real coverage over js/core/**.

Tests are in `tests/unit/`, one file per module or concern; shared mocks and data are in `tests/fixtures/`.

### Function Exposure Pattern

Since the app uses inline `onclick` handlers in HTML, all interactive functions are assigned to the `window` object in [main.js](js/main.js):

```javascript
// Example pattern in main.js
import { startWorkout } from './core/workout/workout-core.js';
window.startWorkout = startWorkout;
```

When adding new UI functions that are called from HTML:
1. Export the function from its module
2. Import it in [main.js](js/main.js)
3. Assign it to `window` object

Exception: handlers referenced only from a module's OWN template strings should be window-assigned at the bottom of that module instead (`window.myHandler = myHandler;`) — prod caches JS for a year, and a same-file assignment can't be version-skewed away from its template the way main.js wiring can. Either way, [window-wiring.test.js](tests/unit/window-wiring.test.js) fails if a rendered handler resolves to nothing.

## Firebase Data Model

### Collections Structure (Schema v3.0)

```
users/{userId}/
  ├── workouts/{docId}         # Workout sessions (unique ID per workout)
  ├── workoutTemplates/{templateId} # Custom workout templates (NOT "templates")
  ├── customExercises/{id}     # Custom exercises created by user
  ├── exerciseOverrides/{id}   # Per-user edits to global-library exercises
  ├── hiddenExercises/{id}     # Global-library exercises the user hid
  ├── equipment/{equipmentId}  # Saved equipment: locations[] (gym names) + locationIds[]
  │                            #   (stable location ids, dual-written) + exerciseVideos map
  │                            #   + looked-up facts (scripts/load-machine-facts.mjs): uses [{exercise, pattern, basis, how?}],
  │                            #   startingWeight {status: published|measured|unknown, lb, source…}, weightStep {value, unit}
  ├── locations/{locationId}   # Saved gym locations with GPS (id = location_<ts>_<rand>)
  ├── stats/
  │   └── personalRecords      # PR store: exercisePRs keyed exercise → equipment KEY
  │                            #   (mixed: equipment doc id OR legacy name; entries carry
  │                            #   denormalized equipmentName — see pr-tracker.js)
  ├── goals/{id}               # TP-1: type/metric/key/target/unit/direction/by/eventId/status + baseline {value,date}
  │                            #   (measured at creation, never typed) — goal-progress.js#normalizeGoal is the shape
  ├── events/{id}              # TP-1: name, date, kind (look|perform|other), peakWeeks, lighterBefore
  ├── reportCards/{weekKey}    # TP-2: weekKey = the covered week's Monday; { card, narrative, chosenOption, applied }
  ├── agreements/{id}          # { kind: 'terms'|'coach', yes, version, at }: one added per answer, never changed (rules)
  │                           # /age = { kind: 'age', group: 'adult'|'teen'|'under', turns18? }: server only (functions/age.js)
  ├── meta/sync                # TP-6 j: { serverWriteAt, serverWriteBy } — stamped after any server write the phone must re-read
  ├── plan/current             # TP-3: cadence {buildWeeks, lighterWeek}, horizonWeeks, sessionMinutes, rotationPolicy
  │                            #   ('ask'|'auto'), paused, name — NOT the split (that stays in preferences/weekPlan)
  └── preferences/
      ├── settings             # User settings (weight unit, rest timer, weekly goal, etc.)
      └── favorites            # Favorite exercises array
```

### Workout Document Structure

```javascript
{
  workoutType: "Chest – Push",           // Template name
  date: "2025-01-15",                    // YYYY-MM-DD format
  startedAt: "2025-01-15T10:30:00.000Z", // ISO timestamp
  completedAt: "2025-01-15T11:45:00.000Z", // null if incomplete
  cancelledAt: null,                     // ISO timestamp if cancelled
  totalDuration: 4500,                   // seconds
  location: "Downtown Gym",              // GPS-detected location
  exercises: {
    exercise_0: {
      name: "Bench Press",
      equipment: "Hammer Strength Flat",
      equipmentId: "equipment_1765..._abc",  // stable equipment doc id — dual-written at save
                                             // (confident matches only; may be absent — name is the fallback)
      sets: [
        { reps: 10, weight: 135, originalUnit: "lbs", type: "working", completed: true },
        { reps: 8, weight: 145, originalUnit: "lbs", type: "working", completed: true }
      ],  // set.type: "working" | "warmup" | "dropset" | "failure"
      notes: "Felt strong today",
      completed: true
    }
  },
  version: "3.0",
  lastUpdated: "2025-01-15T11:45:00.000Z"
}
```

### Date Handling

**Critical**: The app has strict date handling requirements to prevent timezone bugs:
- All workout dates stored as `YYYY-MM-DD` strings (no timestamps)
- Use `AppState.getTodayDateString()` to get current date in local timezone
- Document IDs use unique format: `{date}_{timestamp}_{random}`
- Query by `date` field, not `completedAt` (which changes on edit)

## Key Development Patterns

### Weight Unit System

The app supports both lbs and kg with per-exercise unit tracking:
- `AppState.globalUnit` - Default unit for new exercises (configurable in Settings)
- `AppState.exerciseUnits` - Map of exercise index to unit preference
- All weights stored in Firestore with `originalUnit` field
- Use `displayWeight(weight, storedUnit, displayUnit)` from [ui-helpers.js](js/core/ui/ui-helpers.js) for display conversion — rounds kg to nearest 0.5
- Use `convertWeight()` for raw conversion
- History views and charts always convert to user's preferred unit via `displayWeight()`
- **Changing a machine's `baseWeight` changes its history.** A set on a machine with one stores the total in `weight`, plus `_plateWeight` and `_equipBaseWeight`; sets logged while it was 0 hold plates only and would read as totals. `scripts/load-machine-facts.mjs` rewrites them (`withBase` in `scripts/lib/machine-facts-plan.mjs`). The equipment page doesn't yet, so don't fill one in there on a machine that has history

### Equipment & Location Tracking

- Equipment can belong to multiple locations (array field)
- Location auto-detected via GPS on workout start (500m radius matching)
- Location stays editable all workout; the first-set stamp only gates the once-per-workout equipment↔gym auto-association
- Equipment auto-associated with location when first set logged

### Modal Management

All modals defined in [index.html](index.html) and managed via `openModal()`/`closeModal()` in [ui-helpers.js](js/core/ui/ui-helpers.js):
- Accepts element reference or ID string: `openModal('workout-completion-modal')`
- Handles both `<dialog>` and `<div class="modal">` elements
- Built-in focus trapping (Tab cycles within modal)
- Escape key closes modal
- Restores focus to previously focused element on close
- Z-index scale defined as CSS tokens: `--z-sticky` (10) through `--z-toast` (700) in [tokens.css](styles/tokens.css)

### Config & Magic Numbers

All hardcoded values centralized in [config.js](js/core/utils/config.js):
- `Config.ABANDONED_WORKOUT_TIMEOUT_HOURS`, `Config.DEFAULT_REST_TIMER_SECONDS`, `Config.GPS_MATCH_RADIUS_METERS`, etc.
- `CATEGORY_ICONS` and `CATEGORY_COLORS` for consistent styling across screens
- `getCategoryIcon(category)` — case-insensitive icon lookup with fallback
- `debugLog()` — console.log gated behind `?debug` URL param
- User-configurable values (rest timer, weekly goal, weight unit) load from Firestore via `loadUserSettings()` in [settings-ui.js](js/core/ui/settings-ui.js) and override Config at runtime

### Settings & User Preferences

Settings stored in Firestore: `users/{userId}/preferences/settings`
- Loaded on auth with `loadUserSettings()`, merged with `DEFAULT_SETTINGS`
- Each setting saves immediately via debounced Firestore write
- Onboarding flow runs on first login (checks `hasCompletedOnboarding` flag)

### Days moved for once
The coach can move a few days ("I'm flying on Friday"). The plan doc never changes: the dates are kept in `settings.movedDays` (`features/moved-days.js`, mirrored) and end on their own.

- To ask what's on a day, use `currentWeekPlan()` / `planNow()` in `week-plan.js`, or `workoutOn(plan, date)`. Never read `AppState._weekPlan.days` for "what's on Thursday". Editing the plan does use the saved days.
- When days are moved, `usual` on the week view holds the plan's own days. Whatever repeats the plan into later weeks reads `usual`.
- `move-days.js` works out the coming days and what's kept. `functions/move-days-talk.js` is the coach's side and only offers. `own-plan-ui.js` saves it, `coach-panel.js` draws the card.

### In-Progress Workout Detection

On launch, `checkForInProgressWorkoutEnhanced` looks for an unfinished workout dated today, however old, and Home offers to resume it. Nothing closes one left open on an earlier day (docs/open-work.md).

## Common Development Tasks

### Adding a new exercise field

1. Update exercise objects in `AppState.exerciseDatabase`
2. Modify save logic in [data-manager.js](js/core/data/data-manager.js) (look at `saveWorkoutData`'s normalizedData mapping)
3. Update UI in [active-workout-ui.js](js/core/workout/active-workout-ui.js) (the only lift screen)
4. Update the exercise's sheet in [template-selection.js](js/core/ui/template-selection.js) (`exerciseSheetHTML`)
5. Check that changing a past workout keeps it: [past-workout.js](js/core/features/past-workout.js)

### Adding a new top-level page / section

1. Add HTML section to [index.html](index.html) with a unique `id` ending in `-section`
2. Add the id to the `SECTION_IDS` array in [navigation.js](js/core/ui/navigation.js) (controls hide/show on `navigateTo`)
3. Add a `case` to `routeToView()` in navigation.js that un-hides the section + sets bottom-nav state
4. If using inline `onclick`, export functions from your module → import in [main.js](js/main.js) → assign to `window`

### Editing a template / creating a new workout

The editor lives on its **own page** (`#workout-editor-section`), not inline in the list. The workout-selector list is read-first — tapping a row opens the editor page. All flows route through `showWorkoutEditor(templateId)` (template-selection.js), which sets `activeEditorTemplateId` and `navigateTo('workout-editor')`; `renderActiveWorkoutEditor()` is self-sufficient (loads gym context + history + rebuilds `loadedTemplates`).
- `editTemplate(templateId)` → `expandTemplateInSelector(templateId)` → `showWorkoutEditor(templateId)` (opens the editor page)
- `createNewTemplate()` → prompts for name → saves blank template to Firestore → refreshes `AppState.workoutPlans` → opens the editor page on the new id
- `saveWorkoutAsTemplate(workoutData)` → prompts for name → converts via `normalizeWorkoutToTemplate` → saves → opens the editor page

The editor page (in `template-selection.js`: `renderWorkoutEditorPage`) has rename, sets/reps/weight steppers, equipment picker, notes, last-session meta, `schedulePendingTemplateEdit` autosave. A row (`.te-row`) is a picture and one line; tapping it opens `workout-exercise-sheet`, which holds the steppers, similar exercises, move and remove (both with Undo). Day, type, copy, archive and delete are in the "…" sheet; edit handlers re-render via `refreshEditorOrList()` (editor page if open, else the list). Back button = `closeWorkoutEditor()` (flushes pending edits, then `navigateBack`). Don't reintroduce inline-in-list expansion.

### Ready-made workouts

**A week someone sets themselves** is the saved week plan, same shape. `isOwnWeek` (week-plan.js) says whose it is: never a plan in order, one with a running program, or one holding `planOwned` workouts. `currentWeekPlan()` marks it `byHand` (never saved): then a missed day is offered on Home, not moved, and an open day stays open. Every day is kept there and nowhere else: change it through own-week-ui.js, not `suggestedDays` (which only seeds a first week). [completion-week.js](js/core/workout/completion-week.js) asks "Do this every Monday?" after a workout.

**A plan built by hand while one is running** ([hand-plan.js](js/core/features/hand-plan.js), hand-plan-ui.js) is a draft in `preferences/handPlan` with copies of its workouts inside it. Nothing there may write to `workoutTemplates` or `preferences/weekPlan`: only "Use this plan" does, through `usePlan()`, which keeps the plan before. The workout page edits a draft's workout through `showDraftWorkout({ save })`. `daysFrom` on a weekday plan and its program is the day it began: earlier days that week weren't missed.

The rules and exercise lists are in [ready-workouts.js](js/core/features/ready-workouts.js) (pure, tested): 19 kinds × easy/medium/hard × 20/30/45/60 minutes × gym/dumbbells/no equipment. An exercise never goes above its level's `learn`. `openReadyWorkout(kind, level, minutes, gear)` opens one on the one-workout page as an unsaved draft (`readyMade`); nothing is saved until "Save to my workouts". Starting one passes `workout` to `startWorkout`, so its session has `templateId: null` and the plan stays as it is.

### Modifying Firebase schema

1. Update save functions in [data-manager.js](js/core/data/data-manager.js)
2. Increment `version` field in workout documents
3. Add migration logic in [schema-migration.js](js/core/data/schema-migration.js)
4. A new `users/{uid}` collection goes in `EXPORT_COLLECTIONS` and in `import-plan.js` (restored, or left out with a reason); a test fails otherwise
5. If adding a new collection or invalidation surface, also update `clearAllWorkoutsCache()` callers (workout complete, delete, etc.)

### Adding a bottom sheet

**Every sheet uses the primitive:** `openSheet({ id, title | titleHTML, titleColor, subtitle, bodyHTML, footerHTML | actions, search, size, dismissible, onClose, className, bodyId, bodyClass, keepFooter, closeButton })` from [sheet.js](js/core/ui/sheet.js) → `{ el, body, search, close, setBody, setFooter }`; also `closeSheet(id)`, `sheetById(id)`. It owns keyboard inset, safe areas, the pinned search field, page lock, `inert` behind, focus, Escape, swipe-down, stacking, the open-time backdrop guard (iOS phantom click) and the system-back step — don't re-implement any of those. A `size: 'full'` sheet gets a close button by itself; pass `closeButton: false` only when its own buttons close it.

```js
openSheet({
    id: 'my-sheet',
    title: 'Which gym?',                      // escaped; titleHTML for markup
    bodyHTML: rows,                           // list rows use the .js-row pattern
    actions: [                                // labels are HTML — escape user text
        { label: 'Close', onClick: 'closeMySheet()' },
        { label: 'Save gym', onClick: 'saveMySheet()', primary: true },
    ],
    onClose: () => { /* runs once on EVERY dismissal — put the outcome/cleanup here */ },
});
```

- Re-opening the same `id` replaces the sheet in place (silently — no `onClose`), so re-render by calling `openSheet` again or `setBody`. Never set `inert` by hand: a leak makes the whole app ignore taps.
- Footer labels name the action (`Close`, `Keep current`, `Start workout`), never `Cancel`; dismiss buttons stay neutral (no `danger`).
- `navigateTo()` closes every open sheet (`closeAllSheets`), firing each `onClose`.
- The page lock ([page-lock.js](js/core/ui/page-lock.js)) is derived from the DOM: a new overlay root that isn't a `.sheet`/`dialog` must be added to its `OVERLAY_SELECTOR`, and never write `body.style.overflow`.

**Pages, not sheets:** show a full-page section with `navigateTo(view)`; a flow that paints a page itself and must keep its sheets open uses `enterSection(view)` (navigation.js) so the back stack and the system-back guard see it. Backs call `navigateBack()` — never a fixed destination, never a direct `.hidden` toggle on a `SECTION_IDS` section.

For add-exercise / equipment / similar shared flows, prefer the parameterized helpers (`openSharedAddExerciseSheet`, `openSharedEquipmentSheet` in [active-workout-ui.js](js/core/workout/active-workout-ui.js)) — they take an `onSelect` callback so the same sheet works from any context.

### Handlers that write: one run per tap

Writes are local-first and can take up to 5 s to resolve on bad signal (`commitWrite`), so a second tap during the wait runs the handler again. Any handler that writes (save, create, add, apply, delete) runs through `once(key, fn, { button, label: 'Saving…' })` from [busy.js](js/core/ui/busy.js): re-entry while `key` runs is ignored, the button is disabled and says what's happening, and it's restored even on error. After a save, repaint from the state you already hold instead of reloading every collection. Older handlers with ad-hoc flags (`inFlight`, `saving`, `btn.disabled`) migrate to it as they're touched.

### Problem reports

A report is an `errorLogs` doc with `kind: 'problem-report'` and `sentAt` but no `timestamp`, so the error log neither lists nor trims it. `open: true` keeps it on the owner's Needs you list until Done. Anything that deletes from `errorLogs` must skip that kind. Reading them and switching the feature off: [docs/running-big-surf.md](docs/running-big-surf.md).

### Shared gyms and machines

The rules are `features/shared-gyms.js` (mirrored), and `functions/shared-library.js` is the only thing that writes `sharedGyms`, `gymReports` and `catalogSuggestions`. It reads the person's own saved gym and machines and never trusts what the phone sends. A shared doc never holds a uid, a date or a home gym. A gym picked from Apple's map (`placeId`) is listed at once, by that id alone: its position goes along only when `placeChecked`, which `tellPlace` (ui/shared-gym-ui.js) sets after Apple has the gym there too. Apple's own position is never saved. `functions/machine-lookup.js` looks new machines up in the background; its spending limits are at the top of the file. `features/machine-finds.js` works out which listed machine a typed one is (one certain match fills itself in, otherwise the machine's page asks); when none fits, `functions/own-machines.js` looks the owner's up online. Neither replaces what a person typed or chose. `tests/unit/shared-gym-people.test.js` plays out what several people do at one gym, phone code against server code: run it after any change to these rules, and add new situations there.

### Backups

Google backs up Firestore every day; `watchBackups` (functions/backup-watch.js) warns when that stops. Sign-in accounts and Storage are not in the backups. Nothing uploads to Storage today; if that changes, it needs its own backup. How to check and restore: [docs/running-big-surf.md](docs/running-big-surf.md).

### Asking before anything goes to Anthropic

Every function that calls Anthropic asks `requireCoachYes` / `saidYesToCoach` (functions/coach-yes.js) before the daily limit and the call; the Monday review and the report card do too. No answer means no. `coach-yes.test.js` fails for a new call that doesn't ask. Never log what someone wrote or scanned, or an answer's text: its length is enough.

On the phone: `coachAnswer()` (data/agreements.js) is true, false, null (never asked) or undefined (not known yet), and only `true` may send. Ask with `openCoachAsk('coach' | 'photo' | 'scan')` (ui/coach-ask.js). After a no, hide the coach's buttons and hints; everything else still works. The coach is for 18 and older: hide what leads to it behind `coachIsForMe()` (it opens the moment `turns18` has passed). Everyone gives a birth month once (`ui/age-ui.js`), under 16 can't get in, and only the server decides the group. The coach panel shows the question in place of the box to type in.

### Terms, privacy and support

`features/legal.js` is the one place for who runs Big Surf, the support address, the start date and the page addresses. A new `START_DATE` asks everyone to agree again (`ui/agree-ui.js`, before setup), so change it when the owner's name or the terms change. The four addresses skip the service worker (`PLAIN_PAGES`), or the app would open instead.

The text is in docs/legal/*.md, never in the built pages. After changing the text, the owner or the date, run `node scripts/build-legal-pages.mjs`; `legal-pages.test.js` fails if they differ. The steps: [docs/running-big-surf.md](docs/running-big-surf.md).

### Asking to join, and what the coach may cost

While Big Surf is being tested, new people ask and Kevin answers in More, Needs you (`ui/needs-you-ui.js`, with everything else that waits for the owner). `data/needs-you.js` says what waits, and `functions/needs-you.js` counts the same for the 6 PM alert: change both. Everyone is under People there. `appSettings/access.askFirst` is the switch, `access/{uid}` the answer; functions/access.js has the story. The database rules (`isIn()`) and every callable (`requireIn`) enforce it, so a new callable needs `await requireIn(context)` right after the sign-in check (`access.test.js` fails otherwise). A new collection rule uses `isIn()` or `isOwner()`, never just `request.auth != null`.

Every call to Anthropic opens a budget (`budgetFor`), adds what it used (`budget.add`) and settles it in a `finally` (functions/ai-budget.js holds the limits in dollars). `ai-budget.test.js` fails otherwise. A refusal says `until: 'day' | 'month' | 'off'`; `limitWords()` has the words. People Kevin hasn't marked as friends (`isFriend` in functions/access.js) share a small part of the money, so they never use up the friends' part; `appSettings/coach.strangers: false` turns the coach off for them. A paid coach later is one more kind of person in `budgetFor`.

### Server writes the phone must see (TP-6 j)

The coach's tools and the Sunday roll write through the Admin SDK, so the phone's cached workouts / week plan / program don't know. Any new server-side write path the user should see must stamp `users/{uid}/meta/sync` (`serverWriteAt`, `serverWriteBy`); the client's `server-sync.js` re-reads. A client re-read after a server write uses `refreshAfterServerWrite()` — never a bare `getUserWorkoutTemplates()` (a cache fallback there is the stale copy; `lastTemplatesFromServer` / `AppState._templatesStale` track it).

**Home and the Plan page read one header (TP-6 c).** Home's plan line is `planSummaryLine(buildPlanTimeline(...).header)` over `loadPlanSummary()` (plan.js, session-cached; `clearPlanCache()` after any plan write). Never render "week N of M" — say the week's kind.

**One coach.** One panel (`js/core/ui/coach-panel.js`), opened by the bottom bar's Coach button and the one at the top of a workout; no other button opens it or sends it words (`tests/unit/one-coach.test.js`). A screen says what the coach knows and can change there by being a "page" (`coach-here.js` picks it). One conversation a day, `coachHistory/talk_<day>`: the server writes `messages` before its last event, the app adds `talk` after it with merge. What it would change is marked with `data-coach-day` and waits for a tap.

**Any gym, any machine (TP-7).** What's mapped at a gym is what's *remembered* there, never what's *possible*. User-facing pickers and the coach call `rankRotationCandidates({ widen: true, level })` (tier 1 this gym → 2 another gym → 3 the movement on generic gear, equipment `null` = "pick the machine there"); the engine that writes machines automatically (`selectRotation`, the roll) stays tier 1. A trip is an event `kind: 'travel'`; its sessions carry `sessionIntent.travel` and stay out of a lift's series unless it was the same machine.

**Alternates (TP-8).** A template row's `alternates` switch on `plan.varietyCadence` (default biweekly); `variantForWeek` / `resolveWeekExercises` is the only place that decides — start, Plan page and coach all call it. A write path that rebuilds template rows must keep the stored row's fields (`role`, `pattern`, `alternates`, `rotatedFrom`) — see `updateExistingTemplate`.

**Swaps are written, not described (TP-6 f/l).** A plan's "what's new" must match the workouts: `create_program` applies `swaps` + `rationale.changed` via `resolveSwaps`; the rotation engine never proposes what a slot just moved off (`rotatedOutOf`, `ROTATION_MEMORY_DAYS`).

### Mirrored rule modules (client ↔ functions/)

Server-only (not mirrored): `functions/coach-routing.js` — model routing per turn + `coachTraces` doc builder (top-level collection, admin-only read); `functions/coach-prompts.js` — system prompts, model per tier, `buildModeRequest`; `functions/coach-loop.js` — `runCoachToolLoop`, THE tool loop (coachChatStream and the AP-20 eval both call it — change the loop there, never inline). `functions/weekly-review.js` — `buildWeeklyReviewRequest` (the review's prompt + data; index.js only sends/saves/pushes). `functions/plan-roll.js` — `loadPlanData` / `rollPlanForUser` (the Sunday job rolls the next wave before the card; the plan tools read the same load). `functions/report-card-request.js` — `buildReportCardRequest` / `reportCardDoc` (the Sunday card's data load + the one cheap model turn; index.js `sundayReportCard` / `requestReportCard` send, save, push).

`functions/` deploys standalone and can't import `js/`, so pure rule modules are COPIED: session-intent, progression, training-rules, progress-scoreboard, coach-rules, coach-guards, fuzzy-match, coach-outcomes, week-targets, movement-patterns, exercise-taxonomy, exercise-rotation, gym-profile, shared-gyms, plain-language, body-stats, goal-progress, report-card, block-view, plan-timeline, plan-roller, plan-sessions. Edit the client file, then `node scripts/sync-mirror.mjs js/core/features/<m>.js functions/<m>.js`; `movement-patterns-mirror.test.js` fails on drift. A mirrored module may import ONLY other mirrored siblings (`import { a } from './x.js'`) — never ui-helpers, Config, AppState or Firebase.

### Touching active-workout code

Active workout is the most user-critical surface. Two safety patterns:
- When changing the equipment picker or add-exercise sheet, prefer adding a parallel `openShared*` API rather than refactoring `awOpenEquipmentSheet` / `awAddExercise` directly. The duplication is deliberate.
- Every equipment doc is written by `FirebaseWorkoutManager#getOrCreateEquipment` (pass `knownEquipment` = the warm cache); typed names go through `planInlineEquipment` first. Don't add a create path that calls `saveEquipment` directly. Exercises a person picked go in `exerciseTypes`; ones the app worked out go in `suggestedExercises`, which never land next to links a machine already has.
- After any change, verify: change-equipment, replace-exercise, add-exercise from menu, and complete-workout flows. The auto-save path is `debouncedSaveWorkoutData` — confirm it still fires.
- Render pads blank rows before autofill lands. Any path that changes what an exercise slot IS (exercise, equipment, intent) must call `loadAutofillForExercise(idx, { reseed: true, trigger })` so untouched rows refill (`mergeSeededSets`); start/resume use fill-only-if-blank so program adjustments aren't undone. Every autofill emits a quiet `autofill_trace` (Error Log page, session-only); `?debug` adds an overlay line on the last-session card and an `autofill_mismatch` warning when untouched rows don't match the card.
- **One lift on two machines is two series** (AU-12): pass `{ machine: { name, id } }` to `buildExerciseSessions` / scoreboard series; "same machine" is `progression.js#sameMachine` (id, then `machineKey` name) — never write another definition.
- **Light sessions** (AU-10): `isRecoveryWorkout` reads label, intent and notes (`workoutNotes` or 2+ exercise notes); `buildExerciseSessions` also skips a noted session under 85 % of the lift's 4-week best, and an un-noted dip under 75 % that is followed within 14 days by a return to ≥ 90 %. Skips are on `sessions.lightSkipped`.
- **`progressionTarget(…, intent, today)`** (AU-11): pass `today` (stale → `reacquaint`); every action is in `PROGRESSION_ACTIONS` — a new action must be handled by every consumer (the characterization test in progression-crosscheck.test.js enforces it).
- Today's deload/peak/build lives on `savedData.sessionIntent` (session-intent.js). A week override (`settings.weekOverride`, legacy `manualDeload` — read both via `weekOverrideOf`) beats the program week. Progression, seeding, the card nudge and dashboard insights read it — don't re-derive "is this a deload" from labels or the program elsewhere; use `isRecoveryWorkout(w)` for completed docs.

### Notifications (Web Push) key

The public key sits in `push-notification-manager.js` and `functions/index.js` (a test keeps them equal); the private key is only in Secret Manager. Replace them only with `node scripts/new-push-key.mjs`. A phone's subscription is locked to the key it was made with, and `ensureSubscription` renews it when the app opens. So **never deploy hosting or functions from a branch older than the last key change**: phones would move back to the old key and notifications would stop with no error on screen. Merge `main` in first. `PUSH KEY MISMATCH` in the functions log means this happened.

## Debugging

Debug utilities in [debug-utilities.js](js/core/utils/debug-utilities.js):
```javascript
window.runAllDebugChecks()    // Comprehensive health check
window.debugWeeklyStats()     // Check weekly workout counting
window.debugFirebaseWorkoutDates()  // Workout date consistency
console.log(window.AppState)  // Full app state
```

## Code Style Guidelines

- Use ES6+ features (arrow functions, destructuring, async/await)
- All async functions use `async/await`, not raw Promises
- Use `debugLog()` from config.js instead of bare `console.log()` — only outputs with `?debug` URL param
- Keep `console.error()` with emoji prefixes (❌) for actual errors
- Error handling: try/catch with `showNotification()` for user feedback; use severity levels ('silent', 'warn', 'error')
- Comments: Explain "why", not "what"

## Design System Rules

These rules are canonical for all new CSS and JS that renders markup. `npm run check` enforces the ones a script can read; the counts only go down.

### One way to do each thing

Look here first. If a screen needs something that isn't in the table, build it once as a shared piece and add a row.

| To… | Use | Not |
|---|---|---|
| Choose a body part or muscle, to filter | The picture strip, `drawMuscleStrip` (muscle-pictures.js): a body part opens into its muscles, the first tile goes back to all | Text chips, a dropdown |
| Filter by anything else (movement, kind of gear) | A "Filters" button that opens a sheet of chips; the button shows when one is on | A second row of chips on the page |
| Tag something in a form (body part, kind of gear) | `.chip` in `.chips` | The picture strip |
| Pick one of 2 to 4 (level, unit, tabs in a page) | `.segmented` | Chips |
| Show exercises to choose from, or the exercises in an opened workout | `exerciseGridHtml` / `exerciseTileHtml`: two across, hold to see it move | Rows with an icon |
| Show an exercise in a one-line list | `exercisePicHtml` | A dumbbell or category icon |
| Show a workout in a list | One clean picture for its type (push, pull, legs…), `workoutTypePicHtml`, beside its name and one line. Never an exercise's picture | A category icon, several pictures in a row |
| Search machines | `findMachines` (catalog-search.js): forgives typos | A new `includes()` filter |
| Offer a change that could be for once or for good | Two buttons, **Just today** and **From now on**, and just today unless they say otherwise | "This time only", "Every time" |
| Let someone take back what they just did | Do it at once, then `showNotification(said, 'success', null, { label: 'Undo', onClick })` | A confirm first, a toast of your own |
| Take back something from earlier | A button that says **Put it back** | "Undo" with nothing to say what |
| Throw something away (cancel a workout, delete, discard, remove, disconnect) | Red words, no fill: `.btn-danger`, `danger: true` in a sheet, `.srow-name--danger` in a menu. Last on the page or in the menu. Then one of the two, never both: `confirmSheet({ destructive: true })` for something big (cancel a workout, delete), Undo for something small that one tap does | A grey or teal button, a filled red one, a red Close or Back |
| Ask before something big, or that can't be undone | `confirmSheet`, and then nothing: no Undo, and no "Deleted" when they can see it's gone. A message after it only for what they can't see (it failed, or it changed something else too) | A confirm and then a toast |
| Show a list of rows (machines, gyms, settings, workouts to pick) | One box with thin lines: `.group` around `.srow` or `.row-card` rows. Picture rows on a page may go without the box (`.row-card--flat`) | A rounded box around every row (`rowsWithoutABox`), an icon that's the same on every row |
| Pick which exercise something is | `pickExerciseFor` (move-exercise-sheet.js): likely ones first, with pictures and search | A dropdown, a list of names |
| Say a list is empty, or didn't load | `.empty-state` on a page, `.empty-state-compact` in a sheet or section (copy rule 7) | A `*-empty` class of your own |
| Show that it's loading | `.skeleton` blocks in the shape of what's coming | A spinner on an empty page |

**What you train on is a "machine".** "Equipment" only for kinds of it (`Equipment type`, `No equipment`), and for a rack, bar or bench through `gearWord()` (`equipmentInUi`).

**Pictures show what a thing is; they aren't decoration.** An opened workout, the library and picking a muscle: big and two across. A list: one small picture per row. Home: one at most. Settings, More and forms: none. A muscle figure is for a muscle, never for an exercise, since two chest exercises would look the same.

**Ask, don't block.** When something looks wrong (this machine doesn't do that exercise, a weight is far off), say so in one line with a tap to fix it, and let them go on.

**Few taps, one door.** The usual next step is one tap and the only `.btn-primary` on the screen. An action has one place on a page. What only some people need goes behind "Change", "…" or "More", not on the page.

### Pattern rules (what to reach for)

1. **One row pattern, one card pattern.** Every list item with `[picture or icon][title/subtitle][trailing]` uses `.row-card` (or a modifier like `.row-card--flat`). Every "section hero" card uses `.hero-card`. Don't create new `*-row` / `*-item` / `*-card-list` classes for the same shape. Canonical patterns live in [styles/components/cards.css](styles/components/cards.css).
2. **One page header.** `.page-header` (in [components/page-header.css](styles/components/page-header.css)) is the pinned page header (back + title + optional actions + safe-area-inset); a tab root omits the back. The back button is read out as `Back`, or `Back to …`. Every header is the same height, and a page has `--pad-page` (16 px) at the sides once: from `.content-section-body` or `.app-container`, not again inside. A `.page-footer` button on a page sits above the bottom menu by itself. **One section head:** `.sec-head` (`h3` + `__meta` / link / `__action`; `--compact` on Home and Plan) and `.group-label` for grouped settings (`--band` for a sticky list group). Uppercase labels use `--tracking-eyebrow`.
3. **One chip/pill pattern.** An interactive chip is `.chip` (+ `.chip--sm`, `.active`, category `cat-*`, `chip--add` / `chip--favorite`, `.chip-remove`) from [components/chips.css](styles/components/chips.css); chip variants live there. A non-interactive status label is a *badge* — name it `*-badge` (`vol-badge`). A selectable card is not a chip (`.onb-option`). `chipClassesOutsideChipsCss` in design-audit counts the remaining local chip shapes (the workout pill, day circles, set chips…) and only goes down.
3b. **One button vocabulary (DS-3).** `.btn` + `.btn-primary` | `.btn-secondary` | `.btn-ghost` | `.btn-success` | `.btn-danger`; `.btn-text` / `.btn-text-small`; `.btn-icon` (+ `.btn-icon--filled`, always with `aria-label`); sizes `.btn-sm` / `.btn-lg`, width `.btn-block`. All defined in [components/buttons.css](styles/components/buttons.css) and nowhere else (`buttonRulesOutsideButtonsCss: 0`; [button-vocab.test.js](tests/unit/button-vocab.test.js) checks markup). **Take one of these before making a button of your own** (`buttonsOfTheirOwn` only goes down): a look of its own misses every later rule about color, size and tapping. A component's own button shape gets a component name (`.tpl-start`, `.exlib-add-btn`), never `.btn-*`. `.btn-danger` is for what throws something away, and is always red. Dismiss buttons are `.btn-secondary` / `.btn-ghost`, never red — see the color semantics at the top of [tokens.css](styles/tokens.css).
4. **One search field.** The placeholder says what it finds and ends in `…` (`Search exercises…`). Every search input is a `.field-search` (icon + input, `--sticky` when pinned, `.field-search__clear` + `--with-clear` for a clear button) from [components/fields.css](styles/components/fields.css); `openSheet({ search })` renders it for sheets. `searchInputsOutsideFieldSearch: 0`.

1b. **What a row promises (UD-3).** A list item is a `.row-card` (grouped settings / menus: `.srow` inside `.group`). Its trailing slot says what a tap does: **chevron = opens a page · value only = static · control (play / toggle / ⋯) = acts on the row.** No `cursor: pointer` / `:active` press on a row without a handler; no handler on a row without a chevron or a control. Menus in sheets are `<button class="srow srow--clickable srow--button">` rows.
4b. **One shell (SH-5).** New bottom sheet → `openSheet()` ([sheet.js](js/core/ui/sheet.js)). New page header → `.page-header`. Never write `env(safe-area-inset-top)` (use `var(--safe-top)`), a new `position: fixed; bottom: 0` overlay root, or `body.style.overflow` outside the primitives (`sheet.css`, `page-header.css`, `tokens.css`, `page-lock.js`). `npm run audit:design:strict` now includes the shell budgets from [shell-audit.js](scripts/shell-audit.js); they only go down. Before a prod promote, run [docs/ux-shell-checklist.md](docs/ux-shell-checklist.md) on the phone.

### Token rules (what to never hard-code)

5. **No raw color literals in page/component CSS.** `pages/*.css` and `components/*.css` (other than `tokens.css`) must use `var(--*)` for color. For tints not in tokens, add a token to [styles/tokens.css](styles/tokens.css) — don't inline the RGBA. A `var(--name)` that doesn't exist drops the whole line without a word (`tokensThatDontExist`).
6. **No raw font sizes, in pages or components.** `font-size:` values use the `--font-2xs` / `--font-xs` / `--font-sm` / `--font-base` / `--font-md` / `--font-lg` / `--font-xl` / `--font-2xl` / `--font-3xl` scale only. Snap to nearest; don't add `0.82rem` as a one-off. What each size is for:

   | Text | Size and weight | Color |
   |---|---|---|
   | Big title, hero number, big stat | `--font-xl` and up, display face | `--text-strong` |
   | Page title | `--font-lg`, 700 | `--text-strong` |
   | Row or card title | `--font-md`, 600 | `--text-strong` |
   | Section head (`.sec-head h3`), a button | `--font-base`, 700 / 600 | `--text-strong` |
   | Text to read | `--font-base` | `--text-main` |
   | The line under a title | `--font-sm` | `--text-muted` |
   | Label, badge, count | `--font-xs`; `--font-2xs` only for eyebrows and badges | `--text-muted` |

   Barlow is loaded at 400, 500, 600 and 700. 800 is the display face's alone (`unloadedFontWeights`).
6b. **Two faces (brand tier 3).** Everything is Barlow (`--font`, inherited — form controls too). The display face is for the wordmark, big titles (xl and up), hero numbers and big stats only: `font-family: var(--font-face-display)` + `font-weight: var(--font-display-weight)` + `letter-spacing: var(--tracking-display)`; a title adds `text-transform: uppercase` (the string stays sentence case), a number adds `font-variant-numeric: tabular-nums` and never uppercases (units stay `lb`). Never on rows, body or anything under `--font-lg`. [brand-tokens.test.js](tests/unit/brand-tokens.test.js) pins the faces, the preloads, the precache and these rules.
7. **No raw radii.** `border-radius:` uses `--radius-xs` / `--radius-sm` / `--radius-md` / `--radius-lg` / `--radius-pill`. The sheet's top corners are `var(--bs-component-sheet-radius)` (24px, the brand kit's), never a raw `24px 24px 0 0`.
8. **No inline styles in JS.** No `style="..."` in template strings; no `element.style.*` except for truly dynamic values (width %, transform translate, SVG coordinates) — and those should use CSS custom properties (`style.setProperty('--progress', pct + '%')` referenced by `width: var(--progress)` in CSS). For static colors/spacing/layout, create a utility class in [utilities.css](styles/utilities.css) (see `.text-primary`, `.text-muted`, `.btn-block`) or a component-internal class.

### Structural rules (what to keep clean)

9. **One namespacing convention: BEM-ish (`block__element--modifier`).** Decided convention for this codebase:
   - **Block**: kebab-case, scoped with a short prefix when tied to a specific screen (`aw-pill`, `home-week`, `muscle-pick`). Visual primitives (like `.chip`, `.row-card`) go unscoped.
   - **Element**: two underscores (`ex-tile__pic`, `row-card__title`).
   - **Modifier**: two hyphens (`row-card--flat`, `ex-tile--in`, `js-row--done`).
   - **Legacy hyphen-only classes** (`recent-workout-item`, `workout-picker-item`) are acceptable where they exist; rename them to BEM when doing neighboring work. Don't create new hyphen-only compound classes for new code.
   - **Single-word utility classes** (`.text-primary`, `.btn-block`, `.hidden`) are fine — BEM applies to components, not utilities.
10. **No duplicate class declarations across files.** A class is defined in **exactly one** file. If you find the same selector in two files, consolidate before adding new code.
11. **No styles without a user.** When a screen goes, its CSS goes with it (`cssClassesNobodyUses`).

## User-Facing Copy Rules

These rules govern every string that ships to the user — page titles, button labels, placeholders, empty states, notifications, confirmation dialogs, error messages, and tooltips. Source-code identifiers (function names, class names, Firestore field names) follow code conventions and are exempt.

### 1. Sentence case, always

All user-facing strings use sentence case. This is the single rule that resolves ~80% of drift in the codebase.

**Sentence case:** `Add exercise`, `Save as template`, `Workout details`, `Continue workout`, `Choose equipment`.

**Exceptions** (only these):
- **Brand names:** `Withings`, `DEXA`, `Big Surf`, `Google`, `Firebase`.
- **Acronyms:** `PR`, `GPS`, `BW`, `AI`, `URL`.
- **Proper-noun categories** when treated as named labels rather than verbs: `Push`, `Pull`, `Legs`, `Core`, `Cardio`, `Arms`, `Shoulders`. (When the same word is a verb in a sentence, lowercase: `Add to your push day`.)
- **User-entered content:** never re-case what the user typed.

**Anti-pattern lint:** `git grep -nE '[A-Z][a-z]+ [A-Z][a-z]+'` in `js/` and `index.html` surfaces almost all violations.

### 2. Talk like a person

- Use contractions: `can't` not `cannot`, `couldn't` not `could not`, `don't` not `do not`, `it's` not `it is`.
- Drop "please" from instructions. `Pick a date` not `Please pick a date`. Politeness ≠ tone.
- Drop "successfully" from success messages. `Workout deleted` not `Workout deleted successfully` — past tense IS the success.
- Drop "Are you sure" from confirms. `Delete this workout?` is enough. Put consequences on a second line.

### 3. Action-first labels

CTAs and confirm dialogs name the action, not the question.

- ✓ `Delete 3 files?` ✗ `Are you sure?`
- ✓ `Delete workout` (button) ✗ `OK`
- ✓ `Keep workout` (button) ✗ `Cancel`
- ✓ `Save changes` ✗ `Submit`
- ✓ `Add exercise` ✗ `+`

### 4. Punctuation

- **Ellipsis:** Always `…` (single character), never `...` (three dots). Loading states, placeholders, and truncation all use the proper character.
- **Em dash:** Always `—` for separating clauses, never `-` or `--`. Hyphens stay for compound words.
- **Apostrophes:** straight (`'`), like the rest of the code.
- **Exclamation marks:** Use sparingly, only for genuinely exciting moments (PR celebration, streak milestone). Success toasts do not get exclamations. `Workout saved` not `Workout saved!`.

### 5. Notifications (`showNotification`)

- **Success:** Past-tense statement, no exclamation. `Workout deleted`, `Withings connected`, `${name} created`.
- **Error:** Lead with what failed in plain language, then how to recover if known. `Couldn't save — try again`. Don't surface raw error messages.
- **Warning:** State the constraint, not the rejection. `Add at least one exercise` not `Cannot save: no exercises`.
- **No "please".** Verb-first instruction. `Pick a date`, not `Please select a date`.
- **No "successfully".** Past tense IS the success.
- **One canonical phrasing per concept.** Field-required = `Add a [thing]`. Pick = `Pick a [thing]`.

### 6. Confirmation dialogs

- **Question names the action and target.** `Delete workout from April 12?` not `Are you sure?`
- **Consequence on a second line, conversational.** `This can't be undone.` not `This action cannot be undone.`
- **Buttons name the actions.** `Delete workout` / `Keep workout`, not `OK` / `Cancel`.
- **Use the in-app primitive, never native dialogs.** `confirmSheet()` / `promptSheet()` from [confirm-sheet.js](js/core/ui/confirm-sheet.js) — promise-based bottom sheets rendered as top-layer `<dialog>`s (they stack above any open modal). `confirmLabel` is required and must name the action; pass `destructive: true` for delete/discard. Native `confirm()`/`alert()`/`prompt()` were fully migrated in 2026-07 — don't reintroduce them (`alert` → `showNotification`).
- **Tell the truth about consequences.** Don't say `All progress will be lost` if the data is preserved.

### 7. Empty states

Three parts, in order:
1. **What this is.** `No workouts this month`.
2. **Why it's empty.** (Often implicit; skip if obvious.)
3. **How to start.** `Complete a workout and it will show up here.`

Never just say "Nothing here" or show an icon alone. The same words every time:

| When | Say |
|---|---|
| Nothing there yet | `No goals yet`, then how to start |
| A search or filter found nothing | `No exercises match`, then what to try |
| It didn't load | `Couldn't load your plan`, then `Check your connection and try again.` |
| It didn't save (a toast) | `Couldn't save your week — try again` |

### 8. Time and relative dates

- **Verb form for workouts:** `Last done 3 days ago`.
- **Noun form for named events:** `Last DEXA: 3 weeks ago`.
- **Dense data rows:** `Last: 10×135 · 3d ago` — colon form, abbreviated.
- **Spell out units in display copy** when ambiguous: `42 min · 18 sets`, not `42m · 18 sets`. Abbreviations OK in dense data rows where context is clear.
- **Use `Intl.RelativeTimeFormat`** when generating relative dates in code, so localization gets correct plurals.

### 8b. Plain words, not jargon (TP-0)

Numbers stay; jargon goes. Say **estimated max**, **effort (out of 10)**, **lighter week**, **build week / push week**, **stuck**, **main lifts**, **plan** — never e1RM, RPE, deload, block, rung, MEV/MRV, accumulate/intensify, primaries. Use the formatters in [plain-language.js](js/core/features/plain-language.js) (`effortTag`, `weekKindLabel`, `describeStuck`, `describeStrengthChange`…). Identifiers keep their names (`isDeloadTarget`, `intent.mode === 'deload'`). `npm run audit:design:strict` fails on any banned word in visible text (budget `jargonInUiStrings: 0`, [scripts/jargon-audit.js](scripts/jargon-audit.js)); a deliberate exception carries `// copy-ok: <reason>`. The same words govern every context line the coach is told to quote — the eval's `no-jargon` checks cover the answer and the context.

### 8c. Never compose a number in a template — call the formatter (UD-4)

| What | Formatter | Reads |
|---|---|---|
| a set | `formatSet(set, unit)` (ui-helpers.js) | `6 × 185 lb` · `6 × 185 lb · effort 8/10` · `12 reps` — reps first, always |
| a unit word | `unitLabel(unit)` (ui-helpers.js) | `lb` / `kg` — never a literal `lb`/`lbs` in a template |
| a date | `formatDateShort(d)` (date-helpers.js) | `Tue, Oct 14` (year added when it isn't this year) |
| "… ago" | `formatRelative(d, { dense })` (date-helpers.js) | dense `3d ago` (data rows) · sentence `3 days ago` / `yesterday` (Intl.RelativeTimeFormat) |
| a duration | `formatDuration(seconds)` (date-helpers.js) | `42 min` · `1 h 5 min` |

Mirrored modules (functions/ copies) can't import these; their few "… ago" strings are counted in `relativeTimeImplementations` ([scripts/ux-audit.js](scripts/ux-audit.js)). That audit's budgets (rows, heads, backs, routes, "… ago" builders, unit literals, the word table below) ride `audit:design:strict` and only go down.

### 9. Terminology

The user thinks "workouts." Keep "template" as a code-side concept; never expose it.

| Code term | User-facing term |
|---|---|
| `template`, `workoutTemplate` | `workout` |
| `Workout Library` | `your workouts` |
| `superset group A/B/C` | `Superset A` |
| `defaultReps`, `defaultSets` | `Default reps`, `Default sets` |
| `location`, `locations[]` (the place you train) | `gym` — "location" only for the phone's position (GPS, permission) |
| `equipment` doc | `machine`: `Add a machine`, `Edit machine`. `Equipment` is only the tab, and kinds of gear (`No equipment`) |
| `program`, `block` | `plan` |
| weigh-in entry | `Log weight` |
| the AI, in code sometimes `trainer` | `your coach`; the button is `Coach`. Never `trainer` (a Functional Trainer is a machine) |

### 10. Aria and accessibility copy

- **Every icon-only button needs `aria-label`.** Sentence case. `aria-label="Move up"`, not `aria-label="up"`.
- **Status pills** need `aria-label="Completed"` / `"Cancelled"` / `"Incomplete"`.
- **Live-region announcements** for autosave / reorder / delete with undo: `aria-live="polite"`, message form `${item} ${action}.`. Example: `Cable Fly removed.`

### 11. Lint pass before merging UI changes

`npm run lint:copy` ([scripts/copy-lint.js](scripts/copy-lint.js)) checks every rule above against VISIBLE text only — title case, "please", `...`, "cannot", "Are you sure", "successfully", `!` on success toasts, Cancel/OK/Submit buttons (and confirm sheets without a `cancelLabel`), "template", native dialogs, icon-only buttons without `aria-label`. It's in `audit:design:strict` (`copyRuleHits: 0`). A deliberate exception (a stored data key, a CSV header) carries `// copy-ok: <reason>`.

## Deployment

Two Firebase projects, so a try-out can't touch real data:

- **Test copy** (the `test` project in `.firebaserc`, also the default): its own database, sign-in, functions, storage and notification key. `dev` hosting goes here, with no-cache headers. The app shows TEST COPY at the top.
- **Live** (`workout-tracker-b94b6`): bigsurf.fit. Changed only through `scripts/deploy-live.mjs`; `scripts/deploy-guard.mjs` runs before every deploy and stops the rest.

Two names one dash apart: `bigsurfdev` is the test copy's project and site; `bigsurf-dev` is the old dev site in the live project, switched off on Dec 29, 2026. The test copy's own address is `dev.bigsurf.fit`.

If `js/core/data/test-copy.js` says `null`, the test copy isn't connected yet: dev and live still share one database and one set of functions, and the guard is off.

The page picks its project by its address (`js/core/data/firebase-projects.js`): bigsurf.fit, live's web.app address and the phone app are live; everything else is the test copy, so an address the app wasn't told about never touches real data. A new address for live goes in `LIVE_HOSTS` there first. Never put a project id, bucket name or server address anywhere else in `js/` or `functions/`.

**Google sign-in stays on the app's own address** in a browser tab (`SIGN_IN_ADDRESSES` in the same file), in the same tab on an iPhone. A new address needs `https://<address>/__/auth/handler` on the Google web client first (Google Cloud, Clients, Authorized redirect URIs), or nobody can sign in there. The test copy's two (`site` and `domain` in `test-copy.js`) count too; `node scripts/check-sign-in.mjs` asks Google whether they're allowed. Opened from its Home Screen icon, sign-in still goes through firebaseapp.com. The service worker must leave `/__/` alone.

Hosting serves JS, CSS and `index.html` with `no-cache` (check with the server before use). There are no hashed file names, so a longer cache would leave people on old files after a deploy.

**Always deploy to `dev` first, never directly to `prod`.**

```bash
# Regenerate the modulepreload block first (a test fails if it's stale)
npm run build:preload

# To the test copy (no --project: it's the default)
firebase deploy --only firestore     # rules and indexes, when they changed
firebase deploy --only functions     # when functions/ changed
firebase deploy --only hosting:dev

# To live, ONLY on Kevin's go. The first run says what would change and prints the second.
node scripts/deploy-live.mjs hosting functions
node scripts/deploy-live.mjs hosting functions --go <commit>
```

`deploy-live.mjs` wants a clean tree, a pushed commit, and that same commit on the test site. Don't pass `--go` or `--untested`, or set `BIGSURF_LIVE_COMMIT`, unless Kevin said to go live.

Data scripts work on the project their key belongs to and print which one. Try one on the test copy first, with `GOOGLE_APPLICATION_CREDENTIALS` set to the test key. `scripts/fill-test-copy.mjs` puts fresh data in the test copy; it only reads live.

Each hosting deploy runs `scripts/stamp-version.mjs` first (firebase.json `predeploy`), which writes `version.json` (git commit + time, not committed). The build shows at the bottom of Settings, and a page left open compares it to the server's when you come back (`js/core/utils/app-update.js`). The same script writes `app-files.json`, every file of the build: the service worker puts all of them in one cache per build, and a launch opens that when it's the live build or nothing answers within 3 seconds. One launch runs on one build, never a mix; don't add per-file timeouts.

**Workout saves:** change `AppState.savedData`, then call `debouncedSaveWorkoutData` or `saveWorkoutData`. Both put the workout on the phone before returning (`workout-copies.js`). Deleting a workout must also call `dropCopy`, or it comes back. Change a workout that isn't the running one with `patchWorkout` (data-manager.js): it counts as a save, so no older copy can undo it. When the phone can't store anything, `workout-sync.js#sendStraight` sends workouts past Firestore's cache. The ways a set gets lost are played out in `tests/unit/keep-every-set.test.js`: add new ones there.

**After changing a completed workout, call `historyChanged(AppState)`** (data-manager.js): it drops every cached copy and refills `AppState.workouts`, which the exercise, muscle and machine pages read.

Bare `firebase deploy` and `firebase deploy --only hosting` stop with an error, because the test project has no `prod` target. Name the part you want.

## Quality Checks Before Declaring Work Done

After meaningful changes, run the relevant subset before saying a task is complete:

| Change type | Run |
|-------------|-----|
| JS render-function / feature / data-layer | `npm test` + `npm run lint` + `npm run audit:design` |
| Pure data file (catalog seed, fixtures) | Verify data loads; skip Vitest/lint |
| CSS-only (tokens, components, restyle) | `npm run audit:design` (catches raw colors, untokenized font sizes, duplicate classes) |
| HTML structure | `npm run audit:design` + manual smoke test |
| Sheets, overlays, headers, back/close buttons | `npm run audit:shell:strict` (budgets in scripts/shell-audit.js only go down) |
| Coach prompt, tool, context or loop change | `npm run eval:coach` (needs `ANTHROPIC_API_KEY`; `EVAL_ONLY=id1,id2` to iterate) — no new regressions vs tests/coach-eval/baseline.json; then `EVAL_UPDATE_BASELINE=1` and commit the baseline. `npm run eval:coach:check` (also the pre-push hook — `npm run hooks:install`) fails while the coach is newer than the baseline |

**One command:** `npm run check` = lint + `audit:design:strict` (tokens, copy, buttons, chips, jargon, shell, UX budgets from `scripts/ux-audit.js`) + the modulepreload check + the test suite. The rules under "One way to do each thing" are counted by [scripts/standards-audit.js](scripts/standards-audit.js) (run it alone to see every hit). `npm run audit:design:strict` is the must-pass variant. `npm run lint` allows 11 warnings and no errors: if you fix one, lower `--max-warnings` in package.json; never raise it. Pre-existing failures on `main` are noted but not fixed as part of unrelated work.

## Important Notes

- **Firebase SDK version**: Locked to 10.7.1
- **State lives in memory and Firestore.** `localStorage` and `sessionStorage` hold only what belongs to one device: a copy of the workout being saved (`workout-copies.js`), small flags. Don't keep anything there that people would miss on another phone
- **Pages, sheets, confirm sheets**: features are routed pages (`navigateTo` / `enterSection`), bottom sheets (`openSheet`) and `confirmSheet`; `dialog.modal` remains only for a few legacy overlays (`oldPopups` only goes down)
- **Offline-first Firestore**: `firebase-config.js` turns on the persistent IndexedDB cache (memory fallback) and exports LOCAL-FIRST `setDoc`/`updateDoc`/`deleteDoc`/`writeBatch().commit` — they resolve once the write is on the device (`'synced'`, or `'queued'` offline / after 5 s with no ack; see [offline.js](js/core/data/offline.js) `commitWrite`) and still reject real refusals. Don't wrap writes in retry loops (the SDK retries queued writes itself) and don't import write functions from the SDK directly. Reads that must survive no signal use `readWithCacheFallback` (data-manager / firebase-workout-manager `readDocs`); `getDocsFromServer` throws offline, so never call it bare. Network-only features (coach, AI tools) check `isOnline()` / `isOfflineError()` and show `NEEDS_CONNECTION_COPY`
- **Exercise history cached**: `getLastSessionDefaults()` uses session-level Map cache; cleared on workout start/complete

## Key Technical Patterns

1. **Copy templates before changing them**: `JSON.parse(JSON.stringify())`
2. **Cross-module callbacks**: `window` flags for modal communication
3. **Count workout days with a Set**, not the number of workouts
4. **Form video**: machine and exercise > machine > exercise > none (`resolveFormVideo()` in form-video.js)
5. **Moving a machine to another exercise** updates workouts and templates in one batch (`reassignEquipment()` in data-manager.js)
6. **Streaks**: `streak-tracker.js` is the one implementation; `stats-tracker.js` calls it

## Open work

What's still open, and what was decided against, is in [docs/open-work.md](docs/open-work.md). New open items go there, not in a new plan file. Social features are on hold. Shared gym and machine lists are being designed.

## Speed

- `loadAllWorkouts` keeps its answer for 5 minutes per person; `clearAllWorkoutsCache()` drops it. The same array comes back until then, so anything keyed on that array (a WeakMap) can be reused.
- **Measure with `?debug`:** `perfMark('label')` (config.js) at each step; `perfReport()` (also `window.perfReport`) prints the timing table. Launch and `renderDashboard` are already marked.
- **Launch is one parallel batch** (`setupAuthenticationListener`): settings ∥ plans ∥ PR doc ∥ today's workout, with `loadAllWorkouts` warming the cache. Anything a user can't see (migrations, push registration) runs AFTER the dashboard paints; whole-collection migrations are flag-gated on settings (`schemaV3Checked`, `equipmentBaseWeightChecked`). Don't put a new await in front of `hideLoadingScreen()`.
- **Dashboard reads are one `Promise.all`**, each session-cached (`makeSessionCache` for weigh-ins, scans, the report-card row; `loadPRData()` returns the loaded doc — pass `{ force: true }` to re-read). Every write to a cached collection clears its cache (`clearBodyWeightCache`, `clearDexaCache`). The skeleton shows only before the first paint (`#dashboard-content[data-rendered]`).
- **`loadAllWorkouts` answers from the device first** (`getDocsFromCache`), then one single-flight server read refreshes it and dispatches `bigsurf:data-changed` (`{ what }`) when the fingerprint changed; the dashboard repaints on that event. `{ fresh: true }` waits for the server.
- **`modulepreload`:** `index.html` lists the static import graph between `<!-- modulepreload:start/end -->`. Adding or removing a static import changes it — run `npm run build:preload` (perf-launch.test.js fails while it's stale).
- Recent workouts in History load in pages but aren't virtual-scrolled: slow past about 500 on screen.
- `firebase-workout-manager.js#getUserWorkouts` reads from the server on purpose, so deletes show.
