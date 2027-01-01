// Turns this checkout into "Surf TEST": an app of its own on the phone, beside the real
// one, with its own id at Apple, icon and name. Only the iPhone workflow runs it, on a
// build that gets the test copy's data. Never commit what it changes.
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ios = join(dirname(fileURLToPath(import.meta.url)), 'ios/App');

/** Every place has to be found: half a test app could land on top of the real one. */
const change = (file, from, to, times) => {
    const path = join(ios, file);
    const parts = readFileSync(path, 'utf8').split(from);
    if (parts.length - 1 !== times) throw new Error(`${file}: "${from}" is there ${parts.length - 1} times, not ${times}`);
    writeFileSync(path, parts.join(to));
};

// The app and its lock screen timer, each in Debug and Release. Apple wants the timer's id to start with the app's.
change('App.xcodeproj/project.pbxproj', 'PRODUCT_BUNDLE_IDENTIFIER = fit.bigsurf.app', 'PRODUCT_BUNDLE_IDENTIFIER = fit.bigsurf.app.test', 4);
change('App/Info.plist', '<string>Big Surf Fit</string>', '<string>Surf TEST</string>', 1);
change('RestTimer/Info.plist', '<string>Big Surf Fit</string>', '<string>Surf TEST</string>', 1);
copyFileSync(join(ios, '../../src/test-icon.png'), join(ios, 'App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png'));
console.log('This is now Surf TEST (fit.bigsurf.app.test)');
