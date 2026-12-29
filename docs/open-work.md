# Open work

What's still open, in one list. It was gathered on December 29, 2026 from the older plans and reviews, which were then removed. Add new items here, not in a new plan file, and delete an item once it's done.

## Missing in the app

- **A workout left open for two weeks is only in History.** Home resumes today's, or a neighbouring day's saved in the last three hours, and offers to save an older one for 14 days. After that it shows in History as "Not finished".
- **No baseline for the coach's test talks.** `tests/coach-eval/baseline.json` doesn't exist, so a run can't be compared with an earlier one.
- **The lift screen doesn't say when a filled-in machine comes from another gym.**
- **No "use the other version today"** for a workout with an alternate exercise.
- **A form video can't be changed from the lift screen.**
- **What a gym is like is asked only in plan setup,** not on the first visit to a new gym.

## Needs a phone

- The list in [ux-shell-checklist.md](ux-shell-checklist.md), before each release.
- Launch speed on a real phone, never measured. The target is 1 to 1.5 seconds from a cold start (`?debug`, then `perfReport()`). Keeping whole versions in the service worker is worth building only if that turns out slow.
- The bottom bar's height on Coach compared with Home.
- The coach's proposals, plan changes and look-ups, tried in the gym.

## Check first, may already be fixed

- White on the green set button had a contrast of 2.3 to 1. The minimum for small text is 4.5 to 1.
- Setting an exercise's role and rep range in the workout editor.
- The coach saying which weeks add sets when it proposes a plan.
- The top card on Home using indigo in place of the brand color.
- Chips drawn with their own shape in place of `.chip`.
- Generic machines linked to exercises they don't suit.

## Ideas, not decided

- **The coach changing a plan without asking.** Only after enough real use, a check that its changes helped, and plans that adjust to missed days.
- The coach seeing the workout in progress, a scripted first talk, and one shape for all saved workouts.
- More than one plan at a time. Words in place of grades on the report card.
- Time zones: weekly jobs run on Chicago time for everyone.
- History as a list that draws only what's on screen, once someone has about 500 workouts showing.
- For the app stores: price, payments, the iPhone and Android projects, the store pages. Google Play asks a new personal account for 12 testers over 14 days. Apple wants a private sign-in option beside Google's.

## Decided, don't rebuild

- Equipment never blocks anyone. No gym badges, no "Works here" filter, no question about machines before a workout starts, no "You saved N machines" card.
- Effort is asked for the heaviest set only.
- No "week N of M".
- Don't load the exercise catalog from scratch again.
