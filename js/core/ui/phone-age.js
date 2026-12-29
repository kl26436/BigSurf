// Apple's age question, once on each phone. Apple says "18 or older", "under 18" or
// nothing at all; only "under 18" changes anything. Texas asks apps to listen to it.

import { AppState } from '../utils/app-state.js';
import { phoneApp } from '../utils/phone-app.js';

const ASKED = 'bigsurf-age-asked';
const ID = 'age-overlay';

const asked = () => { try { return localStorage.getItem(ASKED) === '1'; } catch { return false; } };

/** @returns {Promise<boolean>} may they go on? Never asks in the middle of a workout. */
export async function askAge() {
    if (!phoneApp() || asked() || AppState.currentWorkout || window.inProgressWorkout) return true;
    const age = await phoneApp().age().catch(() => 'unknown');
    if (age !== 'under') {
        try { localStorage.setItem(ASKED, '1'); } catch { /* asks again next time */ }
        return true;
    }
    showTooYoung();
    return false;
}

function showTooYoung() {
    if (document.getElementById(ID)) return;
    const el = document.createElement('div');
    el.id = ID;
    el.className = 'onboarding-overlay agree-overlay';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-labelledby', 'age-title');
    el.innerHTML = `
        <div class="onb-content">
            <img class="onb-mark" src="assets/brand/mark-256.png" alt="">
            <h1 class="onb-title" id="age-title">Big Surf is for adults</h1>
            <p class="agree-leave__line">You need to be 18 or older to use it. If that’s wrong, check the birthday on your Apple account and open the app again.</p>
        </div>
        <div class="agree-foot">
            <div class="agree-leave">
                <button type="button" class="btn btn-secondary" onclick="exportWorkoutData(window.AppState)">Export my data</button>
                <button type="button" class="btn btn-secondary" onclick="signOutUser()">Sign out</button>
                <button type="button" class="btn btn-danger" onclick="confirmDeleteAccount()">Delete account</button>
            </div>
        </div>`;
    document.body.append(el);
}
