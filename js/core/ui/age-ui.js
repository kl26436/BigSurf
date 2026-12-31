// How old they are, asked once: a month and a year, before the terms. In the
// iPhone app Apple may know already. The server works out the group and keeps
// only that (functions/age.js): adult, 16 or 17 (no coach), or under 16 (not in).

import { AppState } from '../utils/app-state.js';
import { phoneApp } from '../utils/phone-app.js';
import { ageAnswer, agreedBefore, loadAgreements, saveAge } from '../data/agreements.js';
import { legalIsOn, SUPPORT_EMAIL } from '../features/legal.js';
import { showNotification } from './ui-helpers.js';

const ID = 'age-overlay';
const ASKED_APPLE = 'bigsurf-apple-age-asked'; // when, on this phone
const TOO_YOUNG = 'bigsurf-too-young';         // until when, so nobody goes back and picks another year
const DAY = 86400000;

const when = (key) => { try { return Number(localStorage.getItem(key)) || 0; } catch { return 0; } };
const keep = (key, at) => { try { localStorage.setItem(key, String(at)); } catch { /* asks again next time */ } };

/** @returns {Promise<boolean>} may they go on? Never asks in the middle of a workout, or without knowing it's needed. */
export async function askAge() {
    if (!legalIsOn() || !AppState.currentUser || AppState.currentWorkout || window.inProgressWorkout) return true;
    await loadAgreements();
    let age = ageAnswer();
    if (age === undefined) return true;

    const apple = await askApple(age);
    if (age && age.group !== 'under') {
        // Apple's lower answer counts, and a teen's birthday may have come.
        if (apple || (age.turns18 && grown(age.turns18))) age = await saveAge(apple ? { apple } : {}).catch(notSaved) || age;
        return age.group === 'under' ? stop(age) : true;
    }
    if (age) return stop(age);

    if (Date.now() < when(TOO_YOUNG) && !agreedBefore()) return stop(await saveAge({ apple: 'under' }).catch(notSaved) || { group: 'under' });
    if (apple === 'adult' || apple === 'under') {
        const saved = await saveAge({ apple }).catch(notSaved);
        if (saved) return saved.group === 'under' ? stop(saved) : true;
    }
    return askMonth(apple);
}

const notSaved = (e) => { console.error('❌ Saving their age group failed:', e); return null; };

/** The month they turn 18 is over. */
function grown(turns18) {
    const [y, m] = turns18.split('-').map(Number);
    return new Date() >= new Date(y, m, 1);
}

/** What Apple says, or undefined. Once on each phone; again after a month for a teen whose birthday month isn't known. */
async function askApple(age) {
    if (!phoneApp()?.age) return undefined;
    const last = when(ASKED_APPLE);
    if (last && age && !(age.group === 'teen' && !age.turns18 && Date.now() - last > 30 * DAY)) return undefined;
    const said = await phoneApp().age().catch(() => 'unknown');
    keep(ASKED_APPLE, Date.now());
    return said === 'unknown' ? undefined : said;
}

function show(title, body, foot) {
    document.getElementById(ID)?.remove();
    const el = document.createElement('div');
    el.id = ID;
    el.className = 'onboarding-overlay agree-overlay';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-labelledby', 'age-title');
    el.innerHTML = `
        <div class="onb-content">
            <img class="onb-mark" src="assets/brand/mark-256.png" alt="">
            <h1 class="onb-title" id="age-title">${title}</h1>
            ${body}
        </div>
        <div class="agree-foot">${foot}</div>`;
    document.body.append(el);
    return el;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function askMonth(apple) {
    const thisYear = new Date().getFullYear();
    const years = Array.from({ length: 100 }, (_, i) => thisYear - i);
    const el = show('When were you born?', `
            <div class="age-when">
                <label><span class="field-label">Month</span><select class="field-input" id="age-month"><option value="">Month</option>${MONTHS.map((m, i) => `<option value="${i + 1}">${m}</option>`).join('')}</select></label>
                <label><span class="field-label">Year</span><select class="field-input" id="age-year"><option value="">Year</option>${years.map((y) => `<option>${y}</option>`).join('')}</select></label>
            </div>
            <p class="age-note">We don’t keep this if you’re 18 or older. If you’re younger, we keep the month you turn 18.</p>`,
        '<button type="button" class="btn btn-primary" data-do="save">Continue</button><button type="button" class="btn-text" data-do="later" hidden>Not now</button>');
    return new Promise((resolve) => {
        const save = el.querySelector('[data-do="save"]');
        const later = el.querySelector('[data-do="later"]');
        later.addEventListener('click', () => { el.remove(); resolve(true); });
        save.addEventListener('click', async () => {
            const month = Number(el.querySelector('#age-month').value);
            const year = Number(el.querySelector('#age-year').value);
            if (!month || !year) { showNotification('Pick a month and a year', 'info'); return; }
            save.disabled = true;
            const saved = await saveAge({ month, year, ...(apple ? { apple } : {}) }).catch(notSaved);
            save.disabled = false;
            if (!saved) {
                // No signal at the gym: they can train, and it asks again next time.
                showNotification('Couldn’t save that. Try again', 'error');
                later.hidden = false;
                return;
            }
            if (saved.group === 'under') {
                keep(TOO_YOUNG, +new Date(year + 16, month, 1)); // the month after they turn 16
                resolve(stop(saved));
                return;
            }
            el.remove();
            resolve(true);
        });
    });
}

/** Under 16. A new account is gone already; one that was used can take its data along first. */
function stop({ erased = false }) {
    const wrong = `If you picked the wrong month or year, email ${SUPPORT_EMAIL}.`;
    if (erased) {
        const el = show('Big Surf is for 16 and older', `<p class="agree-leave__line">You can’t use it yet, and your account has been erased. ${wrong}</p>`,
            '<button type="button" class="btn btn-secondary" data-do="close">Close</button>');
        el.querySelector('[data-do="close"]').addEventListener('click', () => { el.remove(); window.signOutUser(); });
        return false;
    }
    show('Big Surf is for 16 and older', `<p class="agree-leave__line">You can’t use it yet. You can take a copy of your workouts, or erase everything. ${wrong}</p>`, `
            <div class="agree-leave">
                <button type="button" class="btn btn-secondary" onclick="exportWorkoutData(window.AppState)">Export my data</button>
                <button type="button" class="btn btn-secondary" onclick="signOutUser()">Sign out</button>
                <button type="button" class="btn btn-danger" onclick="confirmDeleteAccount()">Delete account</button>
            </div>`);
    return false;
}
