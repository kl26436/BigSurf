# Backups

Google takes a backup of the whole database every day and keeps each one 14 weeks.
On top of that, the last 7 days can be read back to the minute (point-in-time recovery).
`dev` and `prod` share that one database, so both are covered.

Not in the backups: sign-in accounts (Firebase Auth), files in Storage (the app uploads none),
code (GitHub) and secrets (Secret Manager). They live in the same Google project, so losing the whole
project loses them too; a hand-made file (below) now and then is the copy outside Google.

## Switch it on (once)
Needs the Blaze plan. In PowerShell, from the repo folder:
```
firebase firestore:backups:schedules:create --database "(default)" --recurrence DAILY --retention 14w --project workout-tracker-b94b6
firebase firestore:databases:update "(default)" --point-in-time-recovery ENABLED --delete-protection ENABLED --project workout-tracker-b94b6
```

## Is it working?
```
node scripts/backups.mjs status
```
Ends in GOOD, SET UP (first backup still to come), NOT FINISHED or PROBLEM. The `watchBackups` function
also looks every morning and sends the admin a notification when the newest backup is over 48 hours old.

## Rehearse, or look inside a backup (live data is only read)
`check` and `restore` need the service-account key, see "One-time setup" below.
```
node scripts/backups.mjs copy
node scripts/backups.mjs check
node scripts/backups.mjs restore <email>
node scripts/backups.mjs remove
```
`copy` puts the newest backup into a separate database, `restore-check`, that no phone can open.
`restore` without `--apply` is only a preview. `remove` deletes that copy and nothing else.

## One person lost something
They close the app everywhere. Then `copy` (or `copy 2026-12-30` for an older day), and:
```
node scripts/backups.mjs restore <email>                         # what would go back
node scripts/backups.mjs restore <email> --apply                 # records that are gone
node scripts/backups.mjs restore <email> --overwrite --apply     # changed records too
```
Anything newer than the backup stays. It also brings back things they deleted on purpose since then, so
read the preview, and narrow it with `--only workouts`. Each `--apply` prints an undo file:
`restore --undo <file> --apply`. Afterwards they open the app, Settings, Rebuild PRs.

Their account was deleted by mistake: they sign up again, then
`restore <start of their old id, from check> --to <their email> --apply`.

## Everyone's data is damaged
Same steps with `restore everyone` and `restore shared` (the built-in lists), both with `--overwrite` if records
were changed and not only deleted. The app keeps running and people who deleted their account stay deleted.

To go back to a minute from the last 7 days instead of a daily backup (say, just before a script went wrong), make
the copy with this in place of `copy`, whole minutes in UTC:
```
firebase firestore:databases:clone "(default)" restore-check --snapshot-time 2026-12-30T14:05:00Z --project workout-tracker-b94b6
```
Then `restore` as above (`check` is only for daily backups).

---

# One account to a file on this PC (before a data script)

`dev` (bigsurf-dev) and `prod` (workout-tracker-b94b6) share **one** Firestore, so
these operate on the real database. Use before any data migration.

## One-time setup
1. Firebase console → Project settings → **Service accounts** → **Generate new private key** → save the JSON.
2. Point the admin SDK at it:
   - bash: `export GOOGLE_APPLICATION_CREDENTIALS=/abs/path/serviceAccount.json`
   - PowerShell: `$env:GOOGLE_APPLICATION_CREDENTIALS="C:\path\serviceAccount.json"`

`firebase-admin` is already a root dependency, so run from the repo root.

## Back up
```
node scripts/backup-user-data.mjs kevin.laperriere@gmail.com
```
Writes `backups/bigsurf-backup-<uid>-<timestamp>.json` — every subcollection under
`users/{uid}` (workouts, workoutTemplates, equipment, locations, stats/personalRecords,
preferences, …) plus the user doc.

## Restore (pull back)
```
node scripts/restore-user-data.mjs backups/bigsurf-backup-<uid>-<ts>.json          # dry run
node scripts/restore-user-data.mjs backups/bigsurf-backup-<uid>-<ts>.json --apply  # write
```
Overwrites each backed-up doc to its snapshot state. Docs created *after* the
backup are left as-is (a migration rollback only reverts what it changed).

## In-app migration tools (console, `?debug` in URL, signed in)
- `await runEquipmentIdBackfill()` — dry run: plans the equipmentId backfill, writes nothing.
- `await runEquipmentIdBackfill({ apply: true })` — writes the **additive** backfill (equipmentId next to the name).
- `await undoEquipmentIdBackfill()` — strips every equipmentId we added (names untouched).
- `await snapshotPersonalRecords()` — copies the PR doc to `stats/personalRecords__backup_<ts>` (for the later PR re-key step).
- `await runLocationIdBackfill()` — dry run: plans the `equipment.locationIds[]` backfill (gym name → stable location id), writes nothing.
- `await runLocationIdBackfill({ apply: true })` / `await undoLocationIdBackfill()` — apply the additive locationIds stamp / strip it (names untouched either way).
