// The terms, once: before the first workout, or the next time the app opens for
// someone who was here before them. Nothing about age or the release has a
// screen of its own; it's all in the one line they agree to. Someone of 16 or 17
// gives up no claims; that a parent has to be fine with it is in the terms, as in
// Strava's (Kevin's choice). age-ui.js asks the age.

import { AppState } from '../utils/app-state.js';
import { ageAnswer, agreedAsTeen, agreeToTerms, loadAgreements, termsAnswer } from '../data/agreements.js';
import { legalIsOn, OWNER } from '../features/legal.js';
import { legalLink } from './legal-links.js';
import { closeSheet, openSheet } from './sheet.js';

const OVERLAY = 'agree-overlay';
let _agreed = null;

const LIFTING = '<li><i class="fas fa-dumbbell" aria-hidden="true"></i><span>Lifting can injure you. You choose the weight, and you choose when to stop.</span></li>';
const DOCTOR = '<li><i class="fas fa-user-doctor" aria-hidden="true"></i><span>Nothing here is medical advice. Talk to a doctor first if you’re injured, pregnant or have a health condition.</span></li>';

const adultHTML = (justTurned) => `
    <div class="onb-content">
        <img class="onb-mark" src="assets/brand/mark-256.png" alt="">
        <h1 class="onb-title" id="agree-title">${justTurned ? 'You’re 18 now' : 'Before you lift'}</h1>
        ${justTurned ? '<p class="agree-leave__line">The coach is open to you. The terms for adults are a little different.</p>' : ''}
        <ul class="agree-list">
            ${LIFTING}${DOCTOR}
        </ul>
        <div class="agree-release"><b>Release of claims</b>As far as the law allows, you accept the risk of injury from training, and you give up any claim against ${OWNER} for injury, death or loss from training or from using Big Surf, including claims caused by the negligence of ${OWNER}. This doesn’t cover gross negligence or intentional harm.</div>
    </div>
    <div class="agree-foot">
        <p>I’m 18 or older, and I agree to the ${legalLink('terms', 'terms')}, including the release of claims, and to the ${legalLink('privacy', 'privacy policy')}.</p>
        <button type="button" class="btn btn-primary" onclick="agreeToTheTerms()">I agree</button>
        <button type="button" class="btn-text" onclick="openDontAgree()">I don’t agree</button>
    </div>`;

const teenHTML = () => `
    <div class="onb-content">
        <img class="onb-mark" src="assets/brand/mark-256.png" alt="">
        <h1 class="onb-title" id="agree-title">Before you lift</h1>
        <ul class="agree-list">
            ${LIFTING}${DOCTOR}
        </ul>
    </div>
    <div class="agree-foot">
        <p>I agree to the ${legalLink('terms', 'terms')} and the ${legalLink('privacy', 'privacy policy')}.</p>
        <button type="button" class="btn btn-primary" onclick="agreeToTheTerms()">I agree</button>
        <button type="button" class="btn-text" onclick="openDontAgree()">I don’t agree</button>
    </div>`;

/** Resolves once they may go on. Never in the way of a workout, and never without knowing they haven't agreed. */
export async function askForTerms() {
    if (!legalIsOn() || !AppState.currentUser) return;
    await loadAgreements();
    if (!ageAnswer()) return; // which words depends on it, so both come next time
    if (termsAnswer() !== null || AppState.currentWorkout || window.inProgressWorkout) return;
    if (document.getElementById(OVERLAY)) return;
    const overlay = document.createElement('div');
    overlay.id = OVERLAY;
    overlay.className = 'onboarding-overlay agree-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-labelledby', 'agree-title');
    overlay.innerHTML = ageAnswer().group === 'teen' ? teenHTML() : adultHTML(agreedAsTeen());
    document.body.append(overlay);
    await new Promise((resolve) => { _agreed = resolve; });
}

export function agreeToTheTerms() {
    // Saved on the phone at once, and sent when there's signal.
    agreeToTerms().catch((e) => console.error('❌ Saving that they agreed failed:', e));
    document.getElementById(OVERLAY)?.remove();
    _agreed?.();
    _agreed = null;
}

export function openDontAgree() {
    openSheet({
        id: 'dont-agree',
        title: 'You need to agree to use Big Surf',
        bodyHTML: `
            <p class="agree-leave__line">Your workouts stay saved. You can take a copy or erase them first.</p>
            <div class="agree-leave">
                <button type="button" class="btn btn-secondary" onclick="exportWorkoutData(window.AppState)">Export my data</button>
                <button type="button" class="btn btn-secondary" onclick="leaveWithoutAgreeing()">Sign out</button>
                <button type="button" class="btn btn-danger" onclick="confirmDeleteAccount()">Delete account</button>
            </div>`,
    });
}

export function leaveWithoutAgreeing() {
    closeSheet('dont-agree', { immediate: true });
    window.signOutUser();
}

if (typeof window !== 'undefined') {
    window.agreeToTheTerms = agreeToTheTerms;
    window.openDontAgree = openDontAgree;
    window.leaveWithoutAgreeing = leaveWithoutAgreeing;
}
