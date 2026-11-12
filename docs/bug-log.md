# Bug log

One entry per thing that looked wrong at the gym, newest first. The point is
that every report arrives with data: which build, which path, and the trace
the app already recorded. See `docs/action-plan-2026-10.md` §5.

**Where the data comes from**

- **Prefill / history card:** open the app with `?debug`, screenshot the overlay
  line on the last-session card, then copy the `autofill_trace` /
  `autofill_mismatch` entries from More → Error log (session-only — copy them
  before reloading).
- **Coach:** the turn is in the `coachTraces` collection (admin-only read;
  Firebase console → Firestore → `coachTraces`, filter by `userId` and
  `createdAt`). Paste the doc id.
- **Session intent:** every workout doc carries `sessionIntent` (deload / peak
  / build and why) — note it for progression reports.

**Weekly habit (10 min):** skim the Error log's `autofill_*` entries and the
week's `coachTraces`; move anything surprising in here.

## Template

```
### YYYY-MM-DD · <area: prefill | equipment | progression | coach> · <one-line symptom>
- Build: <SW version / commit>   Path: <hero | workouts tab | history repeat | resume | mid-session replace/add/equip>
- Expected / Saw:
- Trace: <autofill_trace / autofill_mismatch / coachTraces id>
- Screenshot of ?debug overlay (if prefill)
- Status: open | fixed in <commit> | not a bug
```

## Entries

### 2026-11-11 · prefill · Still more and more sets, after the 11/08 fix
- Build: prod, 001b1d7 (live since 11/09 05:04Z — prod `set-seeding.js` matched the commit)   Path: hero start, Leg Day — Strength (knee-smart)
- Expected / Saw: the plan's count / "continues to add more and more sets to my workouts". 47 s after start, 22 rows with numbers across 4 exercises.
- Trace: errorLogs `user-bug-report` 04:52:41Z. The start traces show every exercise autofilled **twice** at `start`, ms apart (also in the 11/06 report) — two starts overlapped.
- Root cause: 11/08 made the plan's `sets` drive the prefill, and four paths grew that number or applied the week's set change more than once.
  1. **Double start.** `startWorkout` had no single-flight guard, and its prefix (today's doc, GPS) takes seconds. A second Start tap ran a second start over the same session. Each run applied the week's set change, so a +1 week landed twice: 4 → 6.
  2. **"Keep current workout" still applied the week.** `startWithAdjustment` (plan hero) and the coach's `applySessionAdjustments` ran after `startWorkout` whether or not it started anything. Tapping Start with a workout running added the week's set to the running workout, one per tap.
  3. **Write-back counted rows.** ⋮ → Save as workout → Update workout (`updateExistingTemplate`) set `sets` to every row with numbers, including prefills you never did and warmups. Save as new (`normalizeWorkoutToTemplate`) counted every row. The completion screen's Update / Save as new / freestyle save wrote `orig.sets`, which already included the week's change. Each write grew the workout.
  4. **Session fields saved into the workout.** The completion paths spread `...orig`, so `_addedLive` (and `_rpeTarget`) landed on the saved row. On a row with `_addedLive`, `plannedSetCount` returns null on every later start, and the old history-count growth comes back for that lift.
- Fix:
  - `startWorkout` / `startFreestyleWorkout` are single-flight (`once('start-workout')`), and `startWorkout` resolves true only when a new session started. The plan hero and the coach apply nothing unless it did.
  - `applySetDeltaToExercise` stamps `_weekSetDelta` (persisted in `originalWorkout`). Every write-back uses `templateSetCount`: the session's planned count, which keeps add/remove-set taps, minus the week's change. Only an exercise added mid-workout counts the working sets you logged.
  - Reps and weight come from the last working set you logged (`lastWorkingSet`), never a warmup or an untouched prefill.
  - `validateTemplateData` strips every `_` field from saved rows, and `startWorkout` strips them from the clone, so a workout already carrying `_addedLive` heals on its next start.
- Test: `start-workout-once.test.js` covers keep-current → false with no set added to the running workout, a second tap ignored, and signed-out. Also `template-management.test.js` (templateSetCount, stripSessionFields, lastWorkingSet, live-session save), `validation.test.js` and `program-session.test.js` (`_weekSetDelta`).
- **Data — needs a look:** workouts already written with a grown count keep it, because the code can't tell 6 meant 4. Check Leg Day — Strength (knee-smart) and Push — Strength (heavy top set) in the editor and set the count back. The Firestore read to list them was blocked from Claude Code.
- Status: fixed (11/11, uncommitted)

### 2026-10-25 · equipment · No visible way to add a machine mid-workout
- Build: 8844b94…f9b3a60   Path: mid-session equip
- Expected / Saw: a one-tap "add new machine" (shipped 9ec3198) / nothing until you type a name — the AP-11 rewrite removed the always-visible "New machine" footer entry and showed the Add row only for a 2+ character query.
- Status: fixed in bf9877a ("Add a new machine at <gym>" row with an empty search; opens the in-place form, keyboard up)

### 2026-10-25 · shell · Keyboard up → only ~two exercises visible in the add-exercise sheet
- Build: up to 9f1bf6b   Path: mid-session add exercise
- Expected / Saw: a list to scroll / ~2 rows — sheet capped at 85dvh minus the keyboard, and header + search + chips + Cancel bar took the rest.
- Status: fixed in bf9877a (while a search field has focus the sheet uses the whole area above the keyboard; action bar, subtitle and handle hide). Confirm on the phone with ?debug (kb, vv on the HUD).

### 2026-10-26 · shell · Big gap above every subpage header (Plan page, exercise detail) — status-bar inset paid twice
- Build: 96a0a79 (CSS from ≥ dc54d24)   Path: Home → My plan; Home → main lift → exercise detail (any drill-down reached without a `setHeaderMode(false)`)
- Expected / Saw: one top bar / the logo header (`.header`, `utilities.css:231-245`, carries `--safe-top`) still showing on drill-downs, and under it the `.page-header--detail`, which SH-4 (dc54d24) also gave `--safe-top` (`page-header.css:27-34`). ≈59 px of dead space on an Island phone, ~145 px of logo bar above it. SH-4's premise ("`.d-header` had NO inset, so the back button sat under the Island") was only true on pages where the logo was hidden; on drill-downs the logo was paying the inset.
- Root cause: `navigateTo()` has no default header mode — `setHeaderMode(false)` is called in 7 individual cases (`navigation.js:271,279,393,522,532,542`) and `setHeaderMode(true)` only in `showDashboard` (`dashboard-ui.js:80`), so any view entered from the dashboard that isn't in the list (plan/block, exercise-detail, metric-detail, muscle-group, goals…) inherits the dashboard's logo. The doc comment on `setHeaderMode` already states the intended rule: logo on dashboard/history, hidden everywhere else.
- Fix: one line at the top of `navigateTo()`: `setHeaderMode(view === 'dashboard' || view === 'history')`; delete the 7 per-case calls. Keep the inset on `.page-header` — with the logo hidden it IS the top bar, and it has to clear the Island when it sticks. Do not remove the inset from `.page-header--detail` to "fix" the gap; that reintroduces the 9/10 report.
- Test: `tests/unit/nav-header-mode.test.js` — after `navigateTo('plan')` / `('exercise-detail')` / `('equipment')` / `('settings')` `#main-header` is hidden; after `('dashboard')` / `('history')` shown; `enterSection` applies the same rule; only `true` shows it.
- Status: fixed in 539b43c — `LOGO_VIEWS` + `applyHeaderMode()` in `navigation.js`, called from `routeToView` and `enterSection`; the 7 per-case calls removed; `setHeaderMode('equipment')`-style string calls (which were truthy → logo shown over Equipment, Settings, Plate calculator) can't happen anymore. Suite green apart from the mirror/fixture tests that need `functions/`, which weren't in the run.

### 2026-10-26 · design-system · Main-lifts card: movement-pattern pills render as bare text
- Build: 96a0a79 JS + pre-96a0a79 CSS   Path: Home → Main lifts card, bottom strip
- Expected / Saw: six small pills (Squat 3 · Hinge 3 …, `.vol-badge--muted/good/low`) / unstyled 22 px white text. The markup is right (`dashboard-ui.js:1210-1212` emits `.vol-badge`, CSS at `dashboard-v2.css:691-706`); the phone had the previous `dashboard-v2.css`, which only knows `.vol-chip` (renamed by DS-4 in 96a0a79).
- Root cause: version skew by design in the service worker. `.js` → network-first (`service-worker.js:201-204`, always fresh); `.css` → cache-first with background refresh (`:207-218`), so **the first launch after every deploy runs new JS against the previous CSS**, and the SW cache name (`big-surf-v8.15-offline`, last bumped 6f8b66b) wasn't bumped for DS-1…5 / TP-6 / PF-0…4 either. Any class rename across JS and CSS shows up broken for one launch — exactly the DS-4 rename.
- Fix: route same-origin `.css` through `networkFirst(request, request, 'text/css')` like `.js` — Firebase already serves both `no-cache`, so the cost is one conditional GET per file, and the two can never skew. Keep cache-first for images. Then the CACHE_NAME bump only matters for the offline precache list, not for correctness.
- Guardrail: `scripts/sw-check.mjs` in `npm run check` — fail when a path in `STATIC_ASSETS` changed in the diff but `CACHE_NAME` didn't; and the DS-5 lint's class-rename rule: a CSS class removed in `styles/` must have zero remaining references in `js/` in the same commit (already true here — the skew was the SW, not the rename).
- Status: fixed (11/08, uncommitted). Same-origin `.css` is now `networkFirst(…, 'text/css')` like `.js`, and `CACHE_NAME` is now `v8.16`.
  - **Found on the way:** the precache list still named `styles/components/metric-card.css`, which fad64fe deleted on 10/27. `cache.addAll` rejects on one 404, and `skipWaiting()` sat behind it, so the next service-worker change would have installed and then sat in "waiting" instead of taking over. That would have happened with this fix. Install now precaches file by file (`allSettled`) and always calls `skipWaiting`.
  - **Guardrail:** `tests/unit/service-worker.test.js` runs the real worker in a fake scope. It checks that CSS goes network-first, that a missing file can't block install, that every precache path exists, and that the precache CSS matches the `styles/index.css` imports in order. 4 of its 6 tests fail on the old file.
  - The "bump `CACHE_NAME` when `STATIC_ASSETS` changes" rule wasn't needed: with JS and CSS both network-first, the cache name no longer matters for correctness.

### 2026-10-28 · shell + coach + lift screen · In-app report: nav raised on Coach; can't remove a set; coach chips throw
- Build: dev, before 2e230aa   Path: Home → Coach; active workout set row; coach "Build my report card" / "Machine's taken"
- Expected / Saw: three things in one report (errorLogs `user-bug-report`, 02:24Z).
  1. Nav sits higher on Coach than on Home.
  2. Swipe-to-remove a set did nothing.
  3. Coach chips threw `Unexpected identifier 's'` (2× `window.onerror`, 00:39Z): `escapeAttr` turned `'` into `&#39;`, which the browser decodes back before parsing the handler.
- Trace: the `?debug&snap&persist` walk the same night (03:45–04:01Z) was Safari, not the home-screen app (`standalone: false`), and shows the nav flush on every page (`gap 0`) — so it doesn't show the bug.
- Status: (2) and (3) fixed in 2e230aa (`escapeJsArg`, swipe from anywhere). (1) probably fixed in 8072ccf (home-screen app's document kept just taller than the screen). **Needs a phone check:** open the app from the home-screen icon with `?debug&snap&persist`, visit Home and then Coach, and check that both snapshots show the same `nav h@top` with `gap 0`. Close this entry when they match.
- Side note, fixed (11/08, uncommitted): the More-menu snapshots reported "1 control defect: Back covered at its centre". That's the open sheet covering the page, as intended. The HUD now skips controls under `[inert]` (`isMeasurableControl`, tested in `shell-hud-controls.test.js`).

### 2026-11-02 · lift screen · Rest countdown stops after a trip to Home and back
- Build: prod   Path: active workout → back arrow → Home → active pill / Continue → active workout (report says "Amin page" — Main page, i.e. Home)
- Expected / Saw: the countdown keeps going / frozen until something re-renders. Third report of this class (7/10, 7/22).
- Trace: errorLogs `user-bug-report` 04:58:47Z, Freestyle — Core. Three `autofill_trace: Hanging Leg Raise · resume` in 23 s (04:57:56, :58:13, :58:19) — each return ran the cold-resume path, not the in-memory one.
- Root cause: `continueInProgressWorkout()` (`workout-session.js:1548`) takes the in-memory branch only when `AppState.currentWorkout && !window.inProgressWorkout`. But a live workout always has `window.inProgressWorkout` set (start, every logged set, reorder), so that branch is dead. Every pill tap runs the cold-resume path instead, which:
  - restores `savedData` from the snapshot;
  - shows the page with `enterSection`, which skips `showActiveWorkout()` and its `resumeRestTimerIfActive()` / `startDurationTimer()`;
  - re-runs autofill for every exercise;
  - and only then calls `renderActiveWorkout()`, which restarts the timers.
  The interval was cleared on the way out (`awConfirmExit` → `cleanup()`), so the banner sits frozen for the length of the Firestore reads. The `.then` chain has no `catch`, so if autofill rejects, it never restarts. The same path also drops you back on exercise 1 (`currentExerciseIdx = 0`).
- Fix: a workout is live when `AppState.currentWorkout` is set and it isn't a history edit (`!window.editingHistoricalWorkout`). It then goes through `navigateTo('active-workout')`, which already revives both timers and keeps you on the exercise you were on. The cold path stays for a real reload, and it now renders even if the autofill read fails (added a `.catch`).
- Test: `tests/unit/resume-live-workout.test.js` covers three cases: live → straight back with the same `savedData`; history edit open → cold resume; reload → cold resume.
- Status: fixed (11/08, uncommitted)

### 2026-11-06 · prefill · Workouts start with too many sets (Smith machine 6, plan says 4)
- Build: prod   Path: hero start, Push — Strength (heavy top set)
- Expected / Saw: the plan's 4 sets / 6 rows; "every time since the recent updates".
- Trace: errorLogs `user-bug-report` 04:23:04Z; start traces at 04:22:17Z. Smith-machine sessions weren't pulled — the next step is to read that lift's last 3 workout docs (set count, `type`, `sessionIntent.setDelta`).
- Root cause (from the code): since 9ec3198 (10/23, "rows match the last-session card"), a lift with history gets **one row per set saved last session**. `seedSetsFromLastSession` maps `lastSets`, and `mergeSeededSets` keeps the longer list. The template's `sets` is ignored. Two ways that reaches 6:
  - **Warmups count.** `getLastSessionDefaults` keeps every set with reps or weight (`data-manager.js:374`), warmups included. 2 warmups + 4 working sets → 6 rows.
  - **Ratchet.** A manual week override with `setDelta` (`applyOverrideSetDelta` → `applySetDeltaToExercise`, `program-session.js:225`) pushes extra rows on top of the history-seeded rows. Log them all, and next session's history is already 4 + delta, so the delta lands again: 4 → 5 → 6.
  Either way, once a session has extra rows, they repeat forever.
- Third cause, found while fixing: seeded rows dropped the set's `type`. A warmup you marked last session came back as an unmarked row and was logged as a working set, so the working count grew every session.
- Fix:
  - `seedSetsFromLastSession(…, { targetSets })` sets the number of working rows. Last session's extras are dropped, a short list repeats its last working set, and warmups are carried along without counting toward the target.
  - Every seeded row keeps its `type`.
  - `plannedSetCount(exercise)` in active-workout-ui.js passes the plan's `sets` for template, plan and coach slots. It passes `null` (last session's count stands) for freestyle sessions and for exercises added or swapped in mid-workout. Those carry `_addedLive`, which `saveWorkoutData` writes into `originalWorkout` so it survives a reload.
  - The week's set delta still runs after seeding, so a +1 week shows 5 rows and the next session starts again from 4.
- Test: set-seeding.test.js — extras dropped, short list padded, "+1 week doesn't compound", no plan = history count, light-session target path, warmup keeps its type.
- Status: fixed in 001b1d7 — but not all of it: it came back 11/11 on that build. Four more causes (a double start, a week applied to a kept workout, write-backs that counted rows, saved session fields) are in the 2026-11-11 entry.

### 2026-11-06 / 11-08 · equipment · Autofill equipment leak warnings (2)
- Build: prod   Path: start
- Trace: `Shoulder Press Machine` picked `Watson Echo Strength — Shoulder Press`; last session (8/31) surfaced `Watson Shoulder Press`. `Seated Row Machine` picked `Newtech OnHim — Adjustable Low Pulley`; last session (8/19) surfaced `Mega Mass Super Row`. Both `missingFromLibrary: true`, same gym, `notLinkedToExercise: false`.
- Read: these are 2–3-month-old sessions written under machine names that no longer exist in the library (renamed or merged since). The `sameMachine` gate keeps their numbers off the rows, so this is noise, not a bad prefill. But the warning fires on every start that reaches one.
- Fix: `maybeLogEquipmentLeak` now skips the case where a machine is already picked and `sameMachine` is false. There, no numbers seed, nothing is written onto the exercise, and the card names the source machine. The detector still fires when nothing is picked, because that's where history equipment gets adopted (the 6/9 and 7/21 class).
- Not done: carrying old history across a rename. If "Watson Shoulder Press" is the machine now called "Watson Echo Strength — Shoulder Press", its summer sessions don't count as the same machine, because they have no `equipmentId`. Running the `?debug` equipmentId backfill (`equipment-id-migration-runner.js`, dry run first) would link them. That's a data step for you to decide, not a code fix.
- Status: fixed (11/08, uncommitted)

### 2026-11-08 · lift screen · Leaving the workout and coming back lands on exercise 1, not where you were
- Build: prod   Path: active workout → Home (or anywhere) → back; also after a coach change, a machine edit, an exercise rename, the Workouts tab while a workout runs, and resume after a reload
- Expected / Saw: back on the exercise you were on (2 sets into the 3rd, or skipped to the 4th) / the first exercise, every time.
- Root cause: `renderActiveWorkout()` started with `currentExerciseIdx = 0`, and it runs on every one of those paths (the cold resume, `showWorkoutSelector`, `coach-live` apply, `equipment-quick-edit`, the `exerciseRenamed` listener). The position was never remembered. Separately, `removeExerciseAt` didn't shift the index when an earlier exercise was removed, so you slid onto the next one.
- Fix:
  - Every change of exercise goes through `setExerciseIdx()`, which also writes `savedData.currentExerciseIdx`. That field saves with the workout, and a jump saves too, so a reload keeps the position.
  - `renderActiveWorkout()` opens at `resumeExerciseIdx(savedData, exercises)`: the stored position if it's valid. Otherwise (a doc saved before this) it's the last exercise with a logged set, or the next one if that one is finished. A fresh workout opens on exercise 1.
  - A history edit starts at the top, and finishing a workout drops the field from the doc.
  - The 11/02 fix (Home → back no longer re-renders at all) covers the common path; this covers all the others.
- Test: `tests/unit/lift-screen-position.test.js` — jump to the 4th + re-render stays on the 4th; fresh workout opens on the 1st; removing an earlier exercise keeps you on yours; history edit opens on the 1st; the fallback cases.
- Status: fixed (11/08, uncommitted)
