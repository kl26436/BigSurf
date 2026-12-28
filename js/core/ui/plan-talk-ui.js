// Talking to the trainer under a plan that isn't started yet. The plan stays in
// view, changes while they talk, and Undo puts it back. Nothing is saved until
// "Use this plan", except what they say their gym has, which is remembered like
// the "Found it" button does.
//
// The page draws the plan again after each change. The box is one element that
// moves along, so the words being typed and the talk stay put.

import { AppState } from '../utils/app-state.js';
import { Config, debugLog } from '../utils/config.js';
import { turnsFor } from '../features/plan-talk.js';
import { escapeHtml } from './ui-helpers.js';

/** The server says what it's doing as it goes; this long without a word means it's gone. */
const QUIET_MS = 75000;
const FAILED = 'That didn’t go through. Try again.';
const TOO_MANY = 'That’s all your trainer can answer today. You can talk again tomorrow. Changes you make yourself still work.';

let _talk = null;  // the one on the screen
let _page = null;  // what plan-start-ui.js lets it do
let _box = null;

/** @returns {object} an empty talk about one plan. msgs: { who, text, status, lines, undo, undone, failed, remembered } */
export const newTalk = () => ({ msgs: [], picked: null, seen: null, words: '', stop: null });

export const talkIsBusy = () => Boolean(_talk?.stop);

/** The page is going away, or another plan is opened: an answer still coming isn't wanted any more. */
export function stopTalk() {
    _talk?.stop?.();
    if (_talk && _box) _talk.words = _box.querySelector('textarea').value;
    _talk = null;
}

/**
 * @param {{el: HTMLElement}} sheet - openSheet()
 * @param {object} talk - newTalk()
 * @param {{plan: Function, screen: Function, asks: Function, since: Function, change: Function}} page
 */
export function putTalk(sheet, talk, page) {
    _box ||= makeBox();
    const input = _box.querySelector('textarea');
    if (_talk !== talk) input.value = talk.words;
    _talk = talk;
    _page = page;
    sheet.el.insertBefore(_box, sheet.el.querySelector('.sheet__footer'));
    draw();
}

/** They want to say something about this exercise. */
export function askAbout(picked) {
    if (!_talk) return;
    _talk.picked = picked;
    draw();
    _box.querySelector('textarea').focus();
}

function makeBox() {
    const box = document.createElement('section');
    box.className = 'plan-talk';
    box.setAttribute('aria-label', 'Your trainer');
    box.innerHTML = `
        <div class="plan-talk__log" role="log" aria-live="polite"></div>
        <div class="plan-talk__asks"></div>
        <div class="plan-talk__about" hidden></div>
        <form class="plan-talk__form">
            <textarea class="plan-talk__input" rows="1" maxlength="1200" aria-label="Tell your trainer what you’d change" placeholder="Tell your trainer…"></textarea>
            <button type="submit" class="btn btn-primary">Send</button>
        </form>`;
    const form = box.querySelector('form');
    const input = box.querySelector('textarea');
    form.addEventListener('submit', (e) => { e.preventDefault(); send(input.value); });
    input.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
        e.preventDefault();
        send(input.value);
    });
    input.addEventListener('input', () => fit(input));
    input.addEventListener('focus', () => setTimeout(toLatest, 400)); // once the keyboard is up and the talk has less room
    box.addEventListener('click', (e) => {
        const b = e.target.closest('[data-do]');
        if (!b || !_talk) return;
        if (b.dataset.do === 'ask') send(b.textContent.trim(), { typed: false });
        if (b.dataset.do === 'not-about') { _talk.picked = null; draw(); }
        if (b.dataset.do === 'undo') undo();
    });
    return box;
}

/** The box grows with the words, up to a few lines. */
function fit(input) {
    input.style.height = 'auto';
    if (input.scrollHeight) input.style.height = `${input.scrollHeight + 2}px`;
}

/** The latest change, while the plan is still as that change left it. */
const undoable = () => {
    const m = _talk.msgs.findLast(x => x.undo && !x.undone);
    return m && !_talk.stop && _page.plan() === m.after ? m : null;
};

function undo() {
    const m = undoable();
    if (!m) return;
    m.undone = true;
    m.undo();
    draw();
}

function messageHTML(m, canUndo) {
    if (m.who === 'me') return `<div class="plan-talk__me">${escapeHtml(m.text)}</div>`;
    return `
        ${m.text ? `<div class="plan-talk__it">${escapeHtml(m.text)}</div>` : ''}
        ${m.status ? `<div class="plan-talk__it plan-talk__it--wait">${escapeHtml(m.status)}</div>` : ''}
        ${m.lines?.length ? `<div class="plan-talk__did"><span>${escapeHtml(m.undone ? 'Put back the way it was.' : m.lines.join(' '))}</span>${canUndo ? '<button type="button" class="btn btn-secondary btn-sm" data-do="undo">Undo</button>' : ''}</div>` : ''}
        ${m.remembered?.length ? `<div class="plan-talk__it plan-talk__it--wait">Your coach will remember: ${escapeHtml(m.remembered.join(' '))}</div>` : ''}`;
}

function draw() {
    const { msgs, picked } = _talk;
    const last = undoable();
    const log = _box.querySelector('.plan-talk__log');
    log.innerHTML = msgs.map(m => messageHTML(m, m === last)).join('');
    log.hidden = !msgs.length;
    const asks = _box.querySelector('.plan-talk__asks');
    asks.hidden = msgs.length > 0 || Boolean(picked);
    asks.innerHTML = asks.hidden ? '' : _page.asks().map(t => `<button type="button" class="chip" data-do="ask">${escapeHtml(t)}</button>`).join('');
    const about = _box.querySelector('.plan-talk__about');
    about.hidden = !picked;
    about.innerHTML = picked ? `<span>About ${escapeHtml(picked.name)}</span><button type="button" class="btn-icon" data-do="not-about" aria-label="Not about this exercise"><i class="fas fa-times" aria-hidden="true"></i></button>` : '';
    _box.querySelector('[type="submit"]').disabled = Boolean(_talk.stop);
    toLatest();
}

/** Their last words at the top, so a long answer is read from its start. */
function toLatest() {
    const log = _box.querySelector('.plan-talk__log');
    const mine = [...log.querySelectorAll('.plan-talk__me')].at(-1);
    if (mine) log.scrollTop = mine.offsetTop - log.offsetTop;
}

async function send(raw, { typed = true } = {}) {
    const words = raw.trim();
    const talk = _talk;
    const page = _page;
    if (!talk || talk.stop || !words) return;
    const input = _box.querySelector('textarea');
    const picked = talk.picked;
    const body = {
        mode: 'plan', question: words, unit: AppState.globalUnit || 'lbs', today: AppState.getTodayDateString(),
        messages: turnsFor(talk.msgs, words, talk.seen ? page.since(talk.seen) : []), talk: page.screen(picked),
    };
    const answer = { who: 'it', text: '', status: 'Thinking…' };
    talk.msgs.push({ who: 'me', text: picked ? `${picked.name}: ${words}` : words }, answer);
    talk.picked = null;
    if (typed) { input.value = ''; fit(input); input.blur(); } // the keyboard goes, so the plan is in view when it changes
    const start = page.plan();
    let gone = false;
    const quit = new AbortController();
    talk.stop = () => { gone = true; quit.abort(); };
    const show = () => { if (_talk === talk) draw(); };
    show();

    const got = {
        status: (ev) => { answer.status = ev.text || 'Thinking…'; },
        delta: (ev) => { answer.text += ev.text || ''; answer.status = ''; },
        remembered: (ev) => { answer.remembered = (ev.notes || []).filter(n => typeof n === 'string'); },
        done: (ev) => { answer.text = ev.fullText || answer.text; },
        action_card: ({ card }) => {
            if (card?.kind !== 'plan_change') return;
            const made = page.change(card);
            if (!made) { debugLog('plan talk: a change that can’t be used', card); return; }
            const first = answer.undo;
            Object.assign(answer, { after: made.after, lines: page.since(start), undo: first ? () => { made.undo(); first(); } : made.undo });
            if (!answer.lines.length) answer.lines = ['Your gym’s gear is up to date.'];
        },
    };
    let problem = '';
    try {
        await ask(body, quit, (ev) => { if (gone) return; got[ev.type]?.(ev); show(); });
    } catch (e) {
        problem = e.said || FAILED;
        if (!gone) debugLog('plan talk failed:', e);
    }
    talk.stop = null;
    answer.status = '';
    if (problem) {
        // What did change stays, with its Undo; only the words are missing.
        if (answer.lines) answer.text = 'I changed the plan, but the rest of my answer got lost.';
        else {
            Object.assign(answer, { text: gone ? 'You left before I could answer.' : problem, failed: true });
            const mine = _talk === talk ? input.value : talk.words;
            if (!mine && typed) { talk.words = words; if (_talk === talk) { input.value = words; fit(input); } }
            if (!talk.picked) talk.picked = picked;
        }
    }
    talk.seen = page.plan();
    show();
}

/** Send it, and pass on each event as it comes in. Throws unless the answer is whole. */
async function ask(body, quit, onEvent) {
    let timer;
    const alive = () => { clearTimeout(timer); timer = setTimeout(() => quit.abort(), QUIET_MS); };
    alive();
    try {
        const token = await AppState.currentUser?.getIdToken?.();
        if (!token || !Config.COACH_STREAM_URL) throw new Error('not signed in');
        const resp = await fetch(Config.COACH_STREAM_URL, {
            method: 'POST', signal: quit.signal, body: JSON.stringify(body),
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        });
        if (resp.status === 429) throw Object.assign(new Error('daily limit'), { said: TOO_MANY });
        if (!resp.ok || !resp.body) throw new Error(`coach stream: ${resp.status}`);
        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        for (;;) {
            const { value, done } = await reader.read();
            if (done) throw new Error('the answer was cut off');
            alive();
            buffer += decoder.decode(value, { stream: true });
            const parts = buffer.split('\n\n');
            buffer = parts.pop();
            for (const part of parts) {
                const line = part.split('\n').find(l => l.startsWith('data:'));
                if (!line) continue;
                const ev = JSON.parse(line.slice(5));
                if (ev.type === 'error') throw Object.assign(new Error(ev.message || 'coach error'), { said: ev.message });
                onEvent(ev);
                if (ev.type === 'done') return;
            }
        }
    } finally {
        clearTimeout(timer);
    }
}
