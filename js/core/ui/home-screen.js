// Putting the app on an iPhone's Home Screen — core/ui/home-screen.js
//
// In a Safari tab an iPhone can't show the "rest is over" alert at all: Apple
// allows it only for an app opened from the Home Screen. Until Dec 2026 that
// was said only at the bottom of Settings, so someone new trained without
// alerts and never knew why. Android and computers don't need any of this.

import { AppState } from '../utils/app-state.js';
import { phoneApp } from '../utils/phone-app.js';
import { closeSheet, openSheet } from './sheet.js';
import { homeRowHtml } from './home-ui.js';

const SHEET = 'home-screen-steps';

/** Opened from its own icon, not in a browser tab. */
export const isInstalled = () => Boolean(phoneApp()) || Boolean(window.matchMedia?.('(display-mode: standalone)').matches) || navigator.standalone === true;

/** An iPad says it's a Mac, but a Mac has no touch screen. */
export const isAppleMobile = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/** Worth offering: an iPhone in a browser tab, and they haven't said no. */
export const offerHomeScreen = () => isAppleMobile() && !isInstalled() && !AppState.settings?.homeScreenDismissed;

/** The row on Home. '' when there's nothing to offer. */
export function homeScreenRowHtml() {
    if (!offerHomeScreen()) return '';
    return `
        <div class="home-hint" id="home-screen-row">
            ${homeRowHtml('Put the app on your Home Screen', 'It opens like an app and can buzz when rest is over', 'openHomeScreenSteps()')}
            <button type="button" class="home-hint__close" onclick="dismissHomeScreen()" aria-label="Dismiss"><i class="fas fa-times" aria-hidden="true"></i></button>
        </div>`;
}

export function openHomeScreenSteps() {
    const steps = [
        ['Tap Share in Safari', 'The square with an arrow. On newer iPhones, tap the three dots first.'], // copy-ok: the button's name on the phone
        ['Choose Add to Home Screen', 'It can be further down the list. Then tap Add.'], // copy-ok: the button's name on the phone
        ['Open it from its new icon', 'Sign in once more. Everything you’ve logged is there, even a workout you’re in the middle of.'],
    ];
    openSheet({
        id: SHEET,
        title: 'Put the app on your Home Screen',
        subtitle: 'About 20 seconds, once',
        bodyHTML: `<ol class="home-steps">${steps.map(([title, line], i) => `
            <li class="home-steps__one"><span class="home-steps__n" aria-hidden="true">${i + 1}</span><span><b>${title}</b>${line}</span></li>`).join('')}</ol>`,
        actions: [{ label: 'Got it', primary: true, onClick: 'closeHomeScreenSteps()' }],
    });
}

export function dismissHomeScreen() {
    document.getElementById('home-screen-row')?.remove();
    document.getElementById('aw-rest-ask')?.remove();
    import('./settings-ui.js').then((m) => m.updateSetting('homeScreenDismissed', true)).catch(() => {});
}

if (typeof window !== 'undefined') {
    window.openHomeScreenSteps = openHomeScreenSteps;
    window.dismissHomeScreen = dismissHomeScreen;
    window.closeHomeScreenSteps = () => closeSheet(SHEET);
}
