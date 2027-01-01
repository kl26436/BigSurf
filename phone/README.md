# The iPhone app

The same web files as bigsurf.fit, carried inside the app, in a native shell
([Capacitor](https://capacitorjs.com)). It opens without signal, and nothing it runs comes
from another server. The website itself still has no build step.

- `src/phone.js` is what the phone can do that a page can't: `window.phoneApp`. Web code asks
  for it through `js/core/utils/phone-app.js` and gets `null` in a browser.
- `build-web.mjs` copies the web app to `www/` and puts our copies of Firebase and Font
  Awesome in place of the ones from the web. It stops if anything is still loaded from outside.
- `ios/App/App/SurfPlugin.swift` has what no plugin does: Apple's age question, Withings'
  sign-in page, the chime, and the rest timer on the lock screen.
- `ios/App/App/RestCard.swift` starts, moves and ends that timer (a Live Activity), and
  `ios/App/RestTimer/` draws it. RestTimer is a target of its own with its own id at Apple,
  `fit.bigsurf.app.rest`. With the app asleep nothing can redraw the card on time, so what it says
  has to be right before and after 0:00; the alert keeps the time. Its buttons need iOS 17.
- `ios/App/App/HealthPlugin.swift` is Apple Health: a workout while it's going (iOS 26), saving, replacing
  and removing it, heart rate, calories, weigh-ins. What goes there and when is decided in
  `js/core/workout/health-link.js` and `js/core/features/health.js`. Heart rate and calories are read
  from Health each time and never stored by us, and nothing from Health reaches the coach. Both ids at
  Apple need the HealthKit capability. A simulated iPhone has no sensors: try it on a real one.
- `/clip/map` on the website is the gym map (Apple's), for the app and the website alike. It has to be
  live before an app version that uses it.
- `/clip` on the website plays form videos for the app; `index.html` hands Withings' answer to it.

A change to the website reaches the app with its next version in the App Store, not by
deploying. Server functions must keep working for the app versions people still have.

## Building

`.github/workflows/iphone.yml` does it on GitHub's Macs, free for a public repository.
Pushing a branch named `iphone-…` builds the app and opens it on a simulated iPhone (picture
under the run's artifacts). Actions → iPhone app → Run workflow, on `main`, sends the real app
to TestFlight, on live data. `npm run sync` prepares the files; it runs on Windows too and needs Node 24.

## Two apps on the phone

| | Big Surf Fit | Surf TEST |
| --- | --- | --- |
| Built from | `main`, by hand | `next`, on every push |
| Data and server | live | the test copy |
| Id at Apple | `fit.bigsurf.app` | `fit.bigsurf.app.test` (and `.test.rest`) |
| In the App Store | yes | never, TestFlight only |

The next version is made on `next` and reaches `main` only when the version before it is out.
While Apple has a version: fixes it asks for go on `main`; `next` can move freely; live functions,
rules and data stay as they are. Server code for `next` goes to the test copy
(`firebase deploy --only functions`), which has to have it before the test app needs it.
`make-test-app.mjs` makes the second app during the build. Server messages don't reach Surf TEST
unless the test Firebase project has the Apple push key; rest alerts do, the phone makes those.

Secrets for TestFlight, in the repository's `app-store` environment, limited to `main` and `next`:

| Name | What |
| --- | --- |
| `APPLE_TEAM_ID` | Team ID, from the Apple Developer membership page |
| `APP_STORE_KEY_ID`, `APP_STORE_ISSUER_ID`, `APP_STORE_KEY` | App Store Connect API key with the Admin role; the last one is the text of the `.p8` file |
| `GOOGLE_SERVICE_INFO` | the text of `GoogleService-Info.plist` from the live Firebase project |
| `GOOGLE_SERVICE_INFO_TEST` | the same from the test copy's Firebase project, for its app `fit.bigsurf.app.test` |

Never commit any of these. A new App Store version needs a higher `MARKETING_VERSION` in
`ios/App/App.xcodeproj/project.pbxproj`, the same for both targets; the build number counts by itself.
