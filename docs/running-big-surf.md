# Running Big Surf

Steps for whoever runs the app. The rules the code must follow are in [CLAUDE.md](../CLAUDE.md). First-time Firebase setup is in [DEPLOYMENT.md](DEPLOYMENT.md).

## Problem reports

People send them with "Report a problem or idea": the megaphone on the lift screen, the first row of More, or Report in the error log. The code is `features/problem-reports.js` and `ui/problem-report-ui.js`.

- Only `Config.ADMIN_UID` sees the list in the app.
- `node scripts/pull-reports.mjs [days]` saves them to `backups/problem-reports/`.
- `Config.PROBLEM_REPORTS_ENABLED: false` takes the feature off the screen.

## Backups

Google backs up the whole Firestore database daily and keeps each backup 14 weeks. The last 7 days can also be recovered to the minute. Both are switched on in the Firebase project, not in this repo.

- `node scripts/backups.mjs` shows that they work, and brings back one person, everyone, or the shared lists. The steps are in [scripts/README-backup.md](../scripts/README-backup.md), the rules in `scripts/lib/person-restore.mjs`.
- `watchBackups` warns the admin when the newest backup is over 48 hours old.
- Sign-in accounts and Storage are not included. The body scan PDF goes straight to the function (`dexa-scan.js`), so nothing is in Storage today.

## Terms, privacy and support pages

The text is in `docs/legal/*.md`. The owner, support address and start date are in `features/legal.js`.

1. Change the text, the owner or the date.
2. Run `node scripts/build-legal-pages.mjs`. It writes `terms/index.html` and the other three, and refuses while a [bracket] is open.
3. Run `npm run check`. `legal-pages.test.js` fails if the pages and the text differ.

`--start YYYY-MM-DD` saves the day the pages go live and writes them. `--draft <folder>` writes them somewhere else, to look at first. With no `START_DATE`, the live app asks nothing and shows no links, while the dev site and localhost show them to try out.
