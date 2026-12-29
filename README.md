# Big Surf

A workout tracker for the phone: plan your training, log it at the gym, and see whether it's working. It keeps track of which gym and which machine you used, so your numbers compare like with like.

**Live at [bigsurf.fit](https://bigsurf.fit)**, with a Google account.

## What it does

- **Plans that keep going**: made from a few questions, talked through with the coach, or built by hand. They run on fixed days or in order.
- **Lifting**: one exercise at a time, with last time's numbers filled in, a rest timer, supersets and a plate calculator.
- **Machines and gyms**: finds your gym by GPS and remembers which machines are there. When you switch machines, the exercise follows.
- **Ready-made workouts** by body part, level, time and gear, or add exercises as you go.
- **Exercise library** with pictures, muscles, steps and your own history.
- **Progress**: sets per muscle, trends, personal records, goals and a weekly report card.
- **Body**: weight, measurements and DEXA scans, with optional Withings sync.
- **An AI coach** that reads your training history, answers questions and suggests changes for you to accept.
- **Works without signal**: workouts are saved on the phone and sync later. The coach needs a connection.
- **Your data**: export it, import it, or delete your account from Settings.

## Tech stack

| Part | What it uses |
|---|---|
| App | Plain JavaScript (ES modules), HTML and CSS. No framework and no build step |
| Installable | Web app manifest and a service worker |
| Sign-in | Firebase Authentication, with Google |
| Database | Cloud Firestore, with its on-device cache for working offline |
| Server | Firebase Cloud Functions on Node.js 22 |
| Files | Cloud Storage, for DEXA reports and exercise clips |
| Hosting | Firebase Hosting |
| AI | Anthropic's Claude, called only from Cloud Functions |
| Notifications | Web Push |
| Maps and places | Apple Maps (MapKit JS), addresses from OpenStreetMap |
| Charts | Hand-written SVG, no chart library |
| Tests and checks | Vitest, ESLint, Prettier and the project's own design checks |

## How it fits together

```
Phone (index.html, js/, service worker)
  ├── Firebase Authentication   who you are
  ├── Firestore                 reads and writes your own data, limited by firestore.rules
  └── Cloud Functions           anything that needs a secret or a schedule
        ├── Claude              the coach, machine photos, DEXA reports
        ├── Withings            weight sync
        ├── OpenStreetMap       place names
        └── Web Push            rest timer and weekly messages
```

- **Rules are kept apart from screens.** Training rules in `js/core/features/` are mostly pure functions with tests. Pages in `js/core/ui/` and `js/core/workout/` draw them.
- **Some rules run in both places.** Cloud Functions can't import from `js/`, so those files are copied into `functions/` by `scripts/sync-mirror.mjs`, and a test fails if a copy drifts.
- **The coach works through tools.** It looks up history and proposes changes with a fixed set of functions, and the limits on what it may change are enforced in code (`functions/coach-guards.js`).
- **API keys stay on the server**, in Secret Manager.

## Project structure

```
index.html            The app's page
service-worker.js     Offline copy of the app, and notifications
manifest.json         Install details
js/
  main.js             Entry point
  core/data/          Firestore reads and writes, caching, sync, import and export
  core/features/      Training rules: plans, progress, records, goals, machines
  core/ui/            Pages and sheets
  core/workout/       The lifting screen, finishing and editing workouts
  core/utils/         Shared helpers, state and settings
styles/               CSS: tokens, components, pages
assets/               Logo, icons and fonts
data/                 Fallback exercise list
functions/            Cloud Functions: coach, weekly jobs, notifications, integrations
firestore.rules       Who can read and write what (storage.rules for files)
scripts/              Deploys, backups, data loading and code checks
tests/                Unit tests, shared test data and coach evaluations
docs/                 Guides, open work and legal texts, listed in docs/README.md
```

`npm run files` lists every module with one line on what it does. `npm run files -- plan` shows only those that mention "plan".

## Data model

Everything a person logs is under their own user ID, and only they can read it from the app.

```
users/{userId}/
  workouts/             Logged workouts, any number a day
  workoutTemplates/     Saved workouts
  programs/, plan/      The training plan
  equipment/            Machines
  locations/            Gyms
  customExercises/      Their own exercises
  exerciseOverrides/    Their changes to built-in exercises
  hiddenExercises/      Built-in exercises they hid
  stats/                Personal records
  measurements/, dexa/  Body data
  goals/, events/       What they're training for
  reportCards/          Weekly report cards
  coachHistory/         Conversations with the coach
  preferences/          Settings
exercises/              Built-in exercises (read-only)
exerciseGuides/         How to do them (read-only)
equipmentCatalog/       Machines by maker (read-only, except for the admin)
```

This leaves out a few bookkeeping collections. Document shapes are in [CLAUDE.md](CLAUDE.md), and access is set by [firestore.rules](firestore.rules).

## Running it

You need [Node.js](https://nodejs.org) 22.

```bash
git clone https://github.com/kl26436/BigSurf.git
cd BigSurf
npm install
npm ci --prefix functions
npm test
```

The tests don't need a Firebase account.

**The checked-in settings point at this project's own Firebase projects:** a local copy opens the test copy, and bigsurf.fit is live. To use your own data, first connect your own Firebase project by following [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). Then serve the folder and open http://localhost:8080:

```bash
npx serve -l 8080
```

## Commands

| Command | What it does |
|---|---|
| `npm run check` | Lint, design rules, preload list and unit tests in one go |
| `npm test` | Unit tests |
| `npm run lint` | ESLint |
| `npm run audit:design:strict` | Design and wording rules |
| `npm run build:preload` | Updates the preload list in `index.html` after adding or removing a module |
| `npm run eval:coach` | Tests the coach against the real AI. Needs an API key and costs money |

## More documentation

- [CLAUDE.md](CLAUDE.md): architecture, conventions and design rules. The most detailed and current guide to the code.
- [docs/README.md](docs/README.md): the other documents, and how to read the older plans.
- [styles/components/README.md](styles/components/README.md): the shared interface pieces.

## License

All rights reserved. The code is here to read, not to reuse: see [LICENSE](LICENSE).
