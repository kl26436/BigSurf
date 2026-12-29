// Asking before anything goes to Anthropic: the same question in the coach
// (coach-panel.js draws it there), before a machine photo and before a body scan.

import { answerCoach } from '../data/agreements.js';
import { legalLink } from './legal-links.js';
import { closeSheet, openSheet } from './sheet.js';
import { showNotification } from './ui-helpers.js';

const ANTHROPIC = '<b>Anthropic</b>, the company that makes the AI';
const ASKS = {
    coach: {
        title: 'Turn on your coach?', yes: 'Turn on coach', no: 'No thanks',
        body: `<p>Your coach is AI, not a person. It can plan with you, swap exercises and look back at your week.</p>
            <p>To answer, it sends what you tell it, your workouts, goals, injuries, body numbers and gyms to ${ANTHROPIC}. We don’t add your name or email.</p>
            <p>A yes also covers your weekly review, naming a machine from a photo and reading a body scan (the whole file, with anything printed on it).</p>`,
    },
    photo: {
        title: 'Let AI look at your photo?', yes: 'Turn on and take a photo', no: 'Pick from the list instead',
        body: `<p>The photo goes to ${ANTHROPIC}, which names the machine. We don’t keep the photo.</p>
            <p>A yes also turns on your coach and weekly review, and lets AI read a body scan. Those send your workouts, goals, injuries, body numbers and gyms too.</p>`,
    },
    scan: {
        title: 'Let AI read your scan?', yes: 'Turn on and read it', no: 'Type the numbers in instead',
        body: `<p>The whole file goes to ${ANTHROPIC}, with anything printed on it, like your name or date of birth. We keep the numbers, not the file.</p>
            <p>A yes also turns on your coach and weekly review, and lets AI name a machine from a photo. Those send your workouts, goals, injuries, body numbers and gyms too.</p>`,
    },
};

/** @param {'coach'|'photo'|'scan'} kind */
export function askHTML(kind, { title = false } = {}) {
    const a = ASKS[kind];
    return `<div class="coach-ask">
        ${title ? `<h3 class="coach-ask__title">${a.title}</h3>` : ''}
        ${a.body}
        <button type="button" class="btn btn-primary" data-do="coach-yes">${a.yes}</button>
        <button type="button" class="btn btn-secondary" data-do="coach-no">${a.no}</button>
        <p class="coach-ask__more">Change it any time in Settings. ${legalLink('privacy', 'Privacy policy')}</p>
    </div>`;
}

/** Turn it on, and say so when that didn't work. @returns {Promise<boolean>} */
export async function turnOnCoach() {
    try {
        await answerCoach(true);
        return true;
    } catch (e) {
        console.error('❌ Turning on the coach failed:', e);
        showNotification(e.said || 'Couldn’t turn it on. Try again', 'error');
        return false;
    }
}

const SHEET = 'coach-ask';
/**
 * @param {'coach'|'photo'|'scan'} kind
 * @param {{onYes?: () => void, onNo?: () => void}} [then] - onYes runs inside the
 *   tap, because a phone only opens the camera from one; the yes may still be on its way.
 */
export function openCoachAsk(kind, { onYes, onNo } = {}) {
    const { body } = openSheet({ id: SHEET, title: ASKS[kind].title, bodyHTML: askHTML(kind) });
    body.addEventListener('click', (e) => {
        const does = e.target.closest('[data-do]')?.dataset.do;
        if (does === 'coach-yes') { turnOnCoach(); closeSheet(SHEET); onYes?.(); }
        // Only this time: it says nothing about the coach.
        if (does === 'coach-no') { closeSheet(SHEET); onNo?.(); }
    });
}
