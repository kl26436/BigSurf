// What someone new sees instead of the app while people have to ask to join:
// ask, waiting, or no. It opens the app by itself once Kevin lets them in.

import { AppState } from '../utils/app-state.js';
import { askToJoin, watchAnswer } from '../data/access.js';
import { isOnline, NEEDS_CONNECTION_COPY } from '../data/offline.js';
import { SUPPORT_EMAIL } from '../features/legal.js';
import { once } from './busy.js';
import { nowApprover } from './needs-count.js';
import { closeAllSheets } from './sheet.js';
import { escapeHtml, showNotification } from './ui-helpers.js';

const ID = 'join-overlay';
let _state = null;
let _watching = false;
let _open = () => window.location.reload();

const WORDS = {
    ask: {
        title: 'Ask to join',
        lines: [
            'Big Surf is being tested, so people are let in a few at a time.',
            'The creator of Big Surf will see your name and email address.',
        ],
    },
    waiting: {
        title: 'You’re on the list',
        lines: [
            'Thanks! We’ve asked the creator of Big Surf to let you in. They’ll see your name and email address.',
            'This screen opens the app once you’re in. You can close it and come back later.',
        ],
    },
    no: {
        title: 'You can’t join right now',
        lines: [`Big Surf is only open to a few people while it’s being tested. Questions? Write to ${SUPPORT_EMAIL}.`],
    },
};

function html(state) {
    const { title, lines } = WORDS[state];
    return `
        <div class="onb-content join">
            <img class="onb-mark" src="assets/brand/mark-256.png" alt="">
            <h1 class="onb-title" id="join-title">${title}</h1>
            ${lines.map((l) => `<p class="join__line">${l}</p>`).join('')}
        </div>
        <div class="agree-foot">
            <p class="join__who">Signed in as ${escapeHtml(AppState.currentUser?.email || 'you')}</p>
            ${state === 'ask' ? '<button type="button" class="btn btn-primary" onclick="sendJoinRequest(this)">Ask for access</button>' : ''}
            <button type="button" class="btn-text" onclick="signOutUser()">Use a different account</button>
        </div>`;
}

function paint(state) {
    if (state === _state) return;
    _state = state;
    let el = document.getElementById(ID);
    if (!el) {
        el = document.createElement('div');
        el.id = ID;
        el.className = 'onboarding-overlay';
        el.setAttribute('role', 'dialog');
        el.setAttribute('aria-modal', 'true');
        el.setAttribute('aria-labelledby', 'join-title');
        document.body.append(el);
    }
    el.innerHTML = html(state);
}

function onState(state) {
    if (state === 'in') _open();
    else paint(state);
}

function watch() {
    if (_watching) return;
    _watching = true;
    watchAnswer(AppState.currentUser.uid, onState).catch((e) => { _watching = false; console.error('❌ Waiting for an answer failed:', e); });
}

/** @param {'ask'|'waiting'|'no'} state */
export function showAskToJoin(state, { open } = {}) {
    if (open) _open = open;
    paint(state);
    if (state !== 'ask') watch();
}

/**
 * Someone who's in, for as long as the app is open: taken out, or picked as an approver, they see it at once.
 * The rules and the functions refuse them from that moment either way.
 * @returns {Promise<() => void>} stops watching
 */
export function watchForRemoval(uid, { open } = {}) {
    return watchAnswer(uid, (status, own) => {
        if (AppState.currentUser?.uid !== uid) return;
        nowApprover(status === 'in' && own?.approver === true);
        if (status !== 'no') return;
        closeAllSheets({ immediate: true }); // an open one would lie on top
        showAskToJoin('no', { open });
    });
}

export const sendJoinRequest = (button) => once('join', async () => {
    if (!isOnline()) return showNotification(NEEDS_CONNECTION_COPY, 'info');
    try {
        const state = await askToJoin();
        if (state === 'full') return showNotification('Lots of people asked today. Try again tomorrow.', 'info');
        onState(state);
        if (state !== 'in') watch();
    } catch (e) {
        console.error('❌ Asking to join failed:', e);
        showNotification('That didn’t go through. Try again.', 'error');
    }
}, { button });

if (typeof window !== 'undefined') window.sendJoinRequest = sendJoinRequest;
