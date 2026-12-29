# Connecting your own Firebase project

This is for running your own copy of the app. Releases of bigsurf.fit follow the Deployment section of [CLAUDE.md](../CLAUDE.md).

As checked in, the code points at this app's two projects, the test copy and live. Do steps 1 to 3 before opening a local copy.

## 1. Create the project

In the [Firebase console](https://console.firebase.google.com):

1. Create a project and add a web app to it.
2. Under Authentication, turn on Google sign-in and add `localhost` to the authorized domains.
3. Create a Firestore database in production mode.
4. For DEXA reports, turn on Cloud Storage.
5. For Cloud Functions, move the project to the Blaze (pay as you go) plan.

## 2. Point the code at it

- `js/core/data/firebase-projects.js`: put your web app's settings in `LIVE_CONFIG`. A Firebase web config isn't a secret. The database rules protect the data.
- `js/core/data/test-copy.js`: set `TEST_COPY` to `null`, so every address uses your project.
- `.firebaserc`: remove `test` and `live`, make your project ID the `default`, and list your hosting sites under `prod` and `dev` for it. Without a `test` project, the guard that protects the live app from deploys is off.
- Admin account: after signing in once, put your user ID in `firestore.rules`, `functions/index.js` and `js/core/utils/config.js`.

Some files in `scripts/` name the live project too. Check a script before running it.

## 3. Deploy the database rules

```bash
npm install -g firebase-tools
firebase login
firebase deploy --only firestore
firebase deploy --only storage     # if you turned on Cloud Storage
```

The app can now run locally: `npx serve -l 8080`, then http://localhost:8080. The built-in exercise list comes from `data/exercises.json` until you load one into Firestore with `scripts/add-library-exercises.mjs`.

## 4. Cloud Functions (optional)

The coach, notifications, place names and Withings sync need these. Install their packages, then store four secrets. The deploy asks for any that are missing:

```bash
npm ci --prefix functions
firebase functions:secrets:set ANTHROPIC_API_KEY
firebase functions:secrets:set VAPID_PRIVATE_KEY
firebase functions:secrets:set WITHINGS_CLIENT_ID
firebase functions:secrets:set WITHINGS_CLIENT_SECRET
firebase deploy --only functions
```

`npx web-push generate-vapid-keys`, run inside `functions/`, makes a notification key pair. The public half goes in `functions/index.js` and `js/core/utils/push-notification-manager.js`.

The AI features cost money per use. Set a spending limit in the Claude Console.

## 5. Hosting

```bash
firebase deploy --only hosting:dev
firebase deploy --only hosting:prod
```

## If something doesn't work

- **Sign-in fails:** check that the address is in the authorized domains.
- **An old version keeps showing:** close every open copy of the app and open it again.
- **"Missing or insufficient permissions":** the rules in step 3 haven't been deployed to this project.
