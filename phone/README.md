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
- `/clip/map` on the website is the gym map (Apple's), for the app and the website alike. It has to be
  live before an app version that uses it.
- `/clip` on the website plays form videos for the app; `index.html` hands Withings' answer to it.

A change to the website reaches the app with its next version in the App Store, not by
deploying. Server functions must keep working for the app versions people still have.

## Building

`.github/workflows/iphone.yml` does it on GitHub's Macs, free for a public repository.
Pushing a branch named `iphone-…` builds the app and opens it on a simulated iPhone (picture
under the run's artifacts). Actions → iPhone app → Run workflow, on `main`, sends a build to
TestFlight. `npm run sync` prepares the files; it runs on Windows too and needs Node 24.

Secrets for TestFlight, in the repository's `app-store` environment, limited to `main`:

| Name | What |
| --- | --- |
| `APPLE_TEAM_ID` | Team ID, from the Apple Developer membership page |
| `APP_STORE_KEY_ID`, `APP_STORE_ISSUER_ID`, `APP_STORE_KEY` | App Store Connect API key with the Admin role; the last one is the text of the `.p8` file |
| `GOOGLE_SERVICE_INFO` | the text of `GoogleService-Info.plist` from the live Firebase project |
| `GOOGLE_SERVICE_INFO_TEST` | the same from the test copy, only for builds on test data |

Never commit any of these. A new App Store version needs a higher `MARKETING_VERSION` in
`ios/App/App.xcodeproj/project.pbxproj`, the same for both targets; the build number counts by itself.
