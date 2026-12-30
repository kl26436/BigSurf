// The coach. One panel, opened by one button, over whatever screen they're on.
//
// It holds the day's one conversation (features/coach-day.js keeps it and says
// what it was). What the coach knows and can change comes from the screen, as a
// "page": the plan they're on (own-plan-ui.js), a plan they're trying out
// (plan-start-ui.js), a running workout (coach-live.js), and everything else
// (ai-coach-ui.js). coach-here.js picks it. They look and work the same.
//
// It sits above the bottom bar and folds away; the conversation and any words
// not sent yet stay. In a full sheet, which covers the bar, it's docked under
// the sheet's body and folds down to one line.
//
// Until they say yes nothing is sent (data/agreements.js), and the question is
// here in place of the box to write in. After a no it only comes back when they
// open the coach themselves.
//
// A page:
//   via, on            'own' | 'plan' | 'live' | 'chat' · where that is, "on Home"
//   about              { label } what it's about unless they say otherwise
//   hello() asks() extra(el)   first words · things to try · something of its own above those
//   send(words, about) the page asks and answers itself, with bubble() and settle()
// or, for a plan:
//   plan()             what's there now, the same object while nothing changed
//   screen(picked) turns(msgs, words)   what goes along with a message
//   change(card) since(before)          one being tried out changes as they talk
//   offer(card) show(offer) take(offer, how)   the one they're on only gets an offer
//   whole              the page that answers what this one can't
//   ready(words)       looks up what it needs before it can send them
// An offer can draw itself: card(button), with tap(value) for what's tapped in it
// The part with the whole log has forDays(): the plan they're on, for moving days

import { AppState } from '../utils/app-state.js';
import { answerCoach, coachAnswer, coachIsOff, coachSaidYes, loadAgreements } from '../data/agreements.js';
import { Config, debugLog } from '../utils/config.js';
import { checkSignal, isOnline, isOfflineError, NEEDS_CONNECTION_COPY } from '../data/offline.js';
import { limitFrom, limitWords } from '../features/coach-limits.js';
import { formatCoachResponse } from '../features/coach-markdown.js';
import { micButtonHtml, stopSpeaking, ttsToggleHtml } from '../features/coach-voice.js';
import { aboutDays, aboutNow, needsWholeCoach } from '../features/coach-pick.js';
import { askHTML, turnOnCoach } from './coach-ask.js';
import { confirmSheet } from './confirm-sheet.js';
import { clockOf, dayOf, dayOfTalk, earlierRow, fromSaved, linesFor, linesOf, lookingBack, talkDoc, talkId } from '../features/coach-day.js';
import { escapeAttr, escapeHtml, showNotification } from './ui-helpers.js';

/** The server says what it's doing as it goes; this long without a word means it's gone. */
const QUIET_MS = 75000;
/** How far a finger goes before it's a swipe. */
const SWIPE_PX = 40;
const FAILED = 'That didn’t go through. Try again.';
const TOO_MANY = 'That’s all your coach can answer about your plan today. You can talk again tomorrow. Changes you make yourself still work.';
const UP_TO_DATE = 'Your gym’s gear is up to date.';
const PUT_BACK = 'Put back the way it was.';

let _box = null;
let _talk = null;     // today's conversation
let _page = null;     // what the screen lets it do
let _open = false;
let _off = false;     // they tapped the x: not about this screen
let _asked = false;   // something was said since it opened here
let _view = null;     // { rows } the list of earlier talks, or { doc, msgs, title, when } one of them
let _dock = null;     // { was: page, open } while it's in a sheet
let _dockOpen = true; // how they left it under a plan
let _shown = 20;      // earlier talks in the list
let _fromList = false; // today's talk, opened from that list, so it can be deleted too

// ── Today's conversation ─────────────────────────────────────────────

const today = () => AppState.getTodayDateString();
const uid = () => AppState.currentUser?.uid || null;

/**
 * msgs: { who, text, at, on, via, status, lines, undo, undone, failed, remembered, offer, end, said, did, changed, node, page }
 * end: what became of an offer: 'today' | 'once' | 'always' | 'days' | 'now' | 'answered' | 'no' | 'over', none while it's open
 * node: drawn by the page that answered, instead of from the words
 */
function talk() {
    if (_talk && _talk.who === uid() && (_talk.day === today() || _talk.stop)) return _talk;
    _talk = { who: uid(), day: today(), msgs: [], picked: null, words: '', stop: null, saving: false, news: '', loaded: null, saved: Promise.resolve() };
    return _talk;
}

/** The day's lines, for the page that's asking. */
export const todaysLines = () => talk().msgs;
export const talkIsBusy = () => Boolean(_talk?.stop);
export const coachDay = () => talk().day;
/** Where something said to the part with the whole log was said. */
export const wholeOn = () => ({ via: 'chat', on: (_page?.whole || _page)?.on || '' });

/** Another person, or a test: nothing of this conversation stays on the screen. */
export function forgetTalk() {
    _talk?.stop?.();
    _talk = null; _page = null; _view = null; _dock = null;
    _open = false; _off = false; _asked = false; _dockOpen = true;
    _box?.remove();
    _box = null;
    marks();
}

const store = () => import('../data/firebase-config.js');

let _reading = null;
/** The pictures on a card: the page behind may not have read the list of them yet. Drawn again once it's there. */
function readPictures() {
    _reading ||= import('../features/exercise-guides.js')
        .then(async (g) => { if (!g.guidesLoaded() && await g.loadGuideIndex()) draw(); })
        .catch((e) => debugLog('coach: pictures not read', e)) // an extra: the next card tries again
        .finally(() => { _reading = null; });
}

/** What was said earlier today, and Monday's review when it came today. */
function load(t = talk()) {
    if (!t.who) return Promise.resolve(false);
    t.loaded ||= (async () => {
        const { db, doc, getDoc, collection, query, orderBy, limit, getDocs } = await store();
        const [mine, recent] = await Promise.all([
            getDoc(doc(db, 'users', t.who, 'coachHistory', talkId(t.day))),
            getDocs(query(collection(db, 'users', t.who, 'coachHistory'), orderBy('timestamp', 'desc'), limit(5))),
        ]);
        const was = mine.exists() ? mine.data() : null;
        const lines = fromSaved(was?.talk);
        const review = recent.docs.map(d => d.data()).find(d => d.type === 'weekly_review' && dayOf(d) === t.day && d.response);
        const fresh = review && !lines.some(m => m.text === review.response) ? [{ who: 'it', text: review.response, at: review.timestamp, via: 'chat', from: 'your coach', review: true }] : [];
        t.msgs.unshift(...[...lines, ...fresh].sort((a, b) => String(a.at || '').localeCompare(String(b.at || ''))));
        (await import('../features/ai-coach-ui.js')).pickUp({ messages: was?.messages, at: was?.timestamp, review: fresh[0]?.text || null });
        return true;
    })().catch((e) => {
        debugLog('coach: earlier today not read', e);
        t.loaded = null; // the next one asks again
        return false;
    });
    return t.loaded;
}

/** Kept as it goes, so another screen, another phone or tomorrow has it. */
function keep(t = _talk) {
    if (!t?.who) return;
    t.saved = t.saved.then(async () => {
        if (!(await load(t))) return; // writing now would drop what was said before
        const { db, doc, setDoc } = await store();
        const data = talkDoc(t.msgs, t.day, new Date().toISOString());
        if (data) await setDoc(doc(db, 'users', t.who, 'coachHistory', talkId(t.day)), data, { merge: true });
    }).catch((e) => console.error('❌ Saving the talk with the coach failed:', e));
}

/** For tests, and before signing out. */
export const talkSaved = () => _talk?.saved || Promise.resolve();

/** The change that waits for an answer, or undefined. There's never more than one. */
const openOffer = (t = _talk) => t?.msgs.find(m => m.offer && !m.end);
function dropOffer(t, end = 'over') { for (const m of t.msgs) if (m.offer && !m.end) m.end = end; }

/** The plan isn't what the offer was for any more. */
export function offerIsOver() {
    if (!openOffer()) return;
    dropOffer(_talk);
    draw();
}

// ── Opening, folding, and where it sits ──────────────────────────────

/** The Coach button. */
export const toggleCoach = () => (_open && !_dock ? foldCoach() : openCoach());

export async function openCoach() {
    if (!uid()) return;
    const t = talk();
    makeBox();
    if (!_dock) {
        if (_box.parentElement !== document.body) document.body.append(_box);
        _box.classList.remove('coach-panel--docked');
    }
    Object.assign(t, { news: '' });
    _view = null;
    _fromList = false;
    const again = _open;
    _open = true;
    if (!again) _asked = false;
    draw({ latest: true });
    announce();
    load(t).then((ok) => { if (ok && _talk === t) draw({ latest: !_asked }); });
    if (coachAnswer() === undefined) loadAgreements().then(() => { if (_talk === t) draw(); });
    if (!_dock) await readScreen();
}

/** They haven't said yes. Unknown (no signal yet) isn't a no: the question waits until it's known, and send() checks. */
const isOff = () => coachAnswer() === false || coachAnswer() === null;

/** What the coach can do where they are now. */
async function readScreen() {
    const t = _talk;
    const { coachHere } = await import('./coach-here.js');
    const page = await coachHere();
    if (_talk !== t || _dock) return;
    if (_page?.via !== page.via || _page?.on !== page.on) { _off = false; t.picked = null; }
    _page = page;
    draw();
}

/** Out of the way. The conversation and any words not sent yet stay, and an answer still comes. */
export function foldCoach() {
    if (!_box || !_open) return;
    _open = false;
    if (_dock && !_page?.quiet) _dockOpen = false;
    _view = null;
    _box.querySelector('textarea').blur(); // the keyboard goes too
    stopSpeaking();
    draw();
    announce();
}

export const coachIsOpen = () => _open && !_dock;

/** Under the plan or the cards of a full sheet, which covers the bottom bar. */
export function dockCoach(sheet, page) {
    const t = talk();
    makeBox();
    const again = _dock && _page?.via === page.via && _page.on === page.on; // the same plan, drawn again after a change
    if (!_dock) _dock = { page: _page, open: _open };
    if (_page?.via !== page.via) { t.picked = null; _off = false; }
    _page = page;
    _view = null;
    if (!again) _asked = false;
    _open = page.quiet || (isOff() && !again) ? false : _dockOpen; // the question isn't pushed at anyone
    _box.classList.add('coach-panel--docked');
    sheet.el.insertBefore(_box, sheet.el.querySelector('.sheet__footer'));
    sheet.el.addEventListener('click', planTapped, true); // the same listener is only ever added once
    draw({ latest: true });
    load(t).then((ok) => { if (ok && _talk === t) draw({ latest: !_asked }); });
}

/** The sheet closed: back over the page, the way it was. */
export function undockCoach() {
    if (!_dock || !_box) return;
    const { page, open } = _dock;
    _dock = null;
    _talk.picked = null;
    Object.assign(_talk, { news: '' });
    _page = page;
    _open = open;
    _box.classList.remove('coach-panel--docked');
    document.body.append(_box);
    draw();
    announce();
}

/** The back gesture closes this first. */
function announce() {
    try { document.dispatchEvent(new CustomEvent('bigsurf:layer')); } catch { /* no DOM */ }
}

/** They want to say something about this exercise. write: they said so, instead of only tapping it */
export function askAbout(picked, { write = true } = {}) {
    if (!_talk || !_box) return;
    _talk.picked = picked;
    if (picked) { _open = true; _off = false; if (_dock) _dockOpen = true; }
    draw();
    if (write) _box.querySelector('textarea').focus();
}

const talked = () => _talk.msgs.some(m => m.who === 'me');

/** They're back to looking at the plan, so the talk makes room. The tap still does what it always did. */
function planTapped(e) {
    if (_dock && _talk && talked() && _open && e.target.closest('.sheet__body')) foldCoach();
}

/** While it's open, a tap on a day or an exercise says what it's about instead of opening it. */
function pageTapped(e) {
    if (!_open || _dock || !_page?.pick || isOff() || _box.contains(e.target)) return;
    const picked = _page.pick(e.target);
    if (!picked) return;
    e.preventDefault();
    e.stopPropagation();
    askAbout(picked, { write: false });
}

function swipes(box) {
    let from = null;
    box.addEventListener('touchstart', (e) => {
        const log = e.target.closest('.coach-panel__log');
        // Inside the talk a swipe scrolls it, until there's nothing above.
        from = e.touches.length === 1 && (e.target.closest('.coach-panel__head') || (log && log.scrollTop <= 0)) ? e.touches[0] : null;
    }, { passive: true });
    box.addEventListener('touchend', (e) => {
        const to = e.changedTouches[0];
        const down = from && to ? to.clientY - from.clientY : 0;
        const across = from && to ? Math.abs(to.clientX - from.clientX) : 0;
        from = null;
        if (!_talk || Math.abs(down) < SWIPE_PX || Math.abs(down) <= across) return;
        if (down > 0 && _open) foldCoach(); else if (down < 0 && !_open) unfold();
    });
}

/** A docked one, open again. */
function unfold() {
    _open = true;
    if (!_page?.quiet) _dockOpen = true;
    _talk.news = '';
    draw({ latest: true });
}

function makeBox() {
    if (_box) return _box;
    _box = document.createElement('section');
    _box.className = 'coach-panel';
    _box.id = 'coach-panel';
    _box.setAttribute('aria-label', 'Coach');
    _box.innerHTML = `
        <div class="coach-panel__head">
            <button type="button" class="coach-panel__bar" data-do="fold"><i class="fas fa-comment-dots" aria-hidden="true"></i><span></span></button>
            <span class="coach-panel__voice"></span>
            <button type="button" class="btn-icon" data-do="delete" aria-label="Delete this talk"><i class="fas fa-trash" aria-hidden="true"></i></button>
            <button type="button" class="btn-icon" data-do="earlier" aria-label="Earlier talks"><i class="fas fa-history" aria-hidden="true"></i></button>
            <button type="button" class="btn-icon coach-panel__fold" data-do="fold" aria-label="Fold away"><i class="fas fa-chevron-down" aria-hidden="true"></i></button>
        </div>
        <div class="coach-panel__log" id="coach-chat-messages" role="log" aria-live="polite"></div>
        <div class="coach-panel__offer" aria-live="polite"></div>
        <div class="coach-panel__extra"></div>
        <div class="coach-panel__asks"></div>
        <div class="coach-panel__turn-on"></div>
        <form class="coach-panel__form">
            <div class="coach-panel__about" hidden></div>
            <div class="coach-panel__line">
                <textarea class="coach-panel__input" id="coach-panel-input" rows="1" maxlength="1200" aria-label="Tell your coach" placeholder="Tell your coach…"></textarea>
                ${micButtonHtml('coach-panel-input')}
                <button type="submit" class="coach-panel__send" aria-label="Send"><i class="fas fa-arrow-up" aria-hidden="true"></i></button>
            </div>
            <p class="coach-panel__note">Your coach is AI and can be wrong. Not medical advice.</p>
        </form>`;
    const form = _box.querySelector('form');
    const input = _box.querySelector('textarea');
    _box.querySelector('.coach-mic')?.setAttribute('type', 'button');
    form.addEventListener('submit', (e) => { e.preventDefault(); send(input.value); });
    input.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
        e.preventDefault();
        send(input.value);
    });
    input.addEventListener('input', () => fit(input));
    input.addEventListener('focus', () => setTimeout(toLatest, 400)); // once the keyboard is up and the talk has less room
    _box.addEventListener('click', (e) => {
        const b = e.target.closest('[data-do]');
        if (!b || !_talk) return;
        const does = b.dataset.do;
        if (does === 'fold') { if (_open) foldCoach(); else unfold(); }
        if (does === 'earlier') showEarlier();
        if (does === 'more') { _shown += 20; showEarlier(); }
        if (does === 'back') backFrom();
        if (does === 'talk') openEarlier(b.dataset.id);
        if (does === 'ask') send(b.textContent.trim(), { typed: false });
        if (does === 'not-about') notAbout();
        if (does === 'undo') undo();
        if (does === 'coach-yes') { b.disabled = true; turnOnCoach().then((on) => { if (!on) b.disabled = false; }); }
        if (does === 'coach-no') {
            answerCoach(false).catch((err) => console.error('❌ Saving a no to the coach failed:', err));
            foldCoach();
        }
        if (does === 'delete') deleteTalk();
        if (does.startsWith('offer-')) answerOffer(does.slice(6));
        if (does.startsWith('card-')) tapInCard(does);
    });
    if (!document.documentElement.dataset.coachTaps) {
        document.documentElement.dataset.coachTaps = '1';
        document.addEventListener('click', pageTapped, true);
        document.addEventListener('bigsurf:coach-answer', () => draw());
    }
    const log = _box.querySelector('.coach-panel__log');
    for (const by of ['touchmove', 'wheel']) log.addEventListener(by, () => { _follow = false; }, { passive: true });
    new MutationObserver(() => { if (_follow) goToLatest(); }).observe(log, { childList: true, subtree: true, characterData: true });
    swipes(_box);
    return _box;
}

function notAbout() {
    if (_view?.doc) { _view = null; draw({ latest: true }); return; }
    if (_talk.picked) _talk.picked = null; else _off = true;
    draw();
}

/** The box grows with the words, up to a few lines. */
function fit(input) {
    input.style.height = 'auto';
    if (input.scrollHeight) input.style.height = `${input.scrollHeight + 2}px`;
}

// ── What a page says for itself ──────────────────────────────────────

/** @returns {HTMLElement} the line, for the page to fill as the answer comes. meta: { text, did, changed, passing } */
export function bubble(who, html, meta = {}) {
    const t = talk();
    makeBox();
    const node = document.createElement('div');
    node.className = who === 'user' ? 'coach-msg coach-msg--user coach-panel__me' : 'coach-msg coach-msg--bot coach-panel__it';
    node.innerHTML = html;
    const { via = 'chat', on = '' } = meta.via ? meta : _page?.via === 'own' ? _page.whole : _page || {};
    t.msgs.push({ who: who === 'user' ? 'me' : 'it', text: '', at: new Date().toISOString(), on, via, node, ...meta });
    _asked = true;
    draw({ latest: true });
    return node;
}

const lineOf = (node) => _talk?.msgs.find(m => m.node === node);

/** The answer is whole, or a card was answered: what to keep of it. */
export function settle(node, what) {
    const m = lineOf(node);
    if (!m) return;
    Object.assign(m, what);
    if (!_open) _talk.news = 'Your coach answered';
    keep();
    draw();
}

/** They said no to a card, so it goes. */
export function dropLine(node) {
    if (!_talk) return;
    _talk.msgs = _talk.msgs.filter(m => m.node !== node);
    draw();
}

/** A card came in while the answer is still being written: the answer stays last. */
export function keepLast(node) {
    const { msgs } = _talk;
    const i = msgs.findIndex(m => m.node === node);
    if (i < 0) return;
    msgs.push(...msgs.splice(i, 1));
    draw();
}

/** @param {(() => void)|null} stop - an answer is coming, or it's over */
export function answering(stop) {
    talk().stop = stop;
    draw();
}

/**
 * They tapped an answer instead of writing one, and the app did it. It goes in
 * the talk, so it can be undone there and the coach knows about it.
 * @param {string} words - what the tap says
 * @param {{text: string, change: () => {after: object, undo: () => void}|null}} did - change: null when there was nothing to do
 */
export function tapped(words, { text, change }) {
    const t = _talk;
    const page = _page;
    if (!t || t.stop) return;
    const start = page.plan();
    const upToDate = !page.seen || !page.since(page.seen).length;
    const made = change();
    const where = { at: new Date().toISOString(), on: page.on, via: page.via, page };
    t.msgs.push({ who: 'me', text: words, ...where }, { who: 'it', tap: true, text, ...where, ...(made ? { after: made.after, undo: made.undo, lines: linesSince(page, start) } : {}) });
    t.picked = null;
    _asked = true;
    if (upToDate) page.seen = page.plan(); // the talk says what changed, so it isn't news later
    if (!_open) t.news = made ? 'Changed. See it or undo' : 'Nothing changed. See why';
    draw({ latest: true });
    keep();
}

/** What a change did, in a line or more. One that leaves the plan alone was about their gym. */
function linesSince(page, start) {
    const lines = page.since(start);
    return lines.length ? lines : [UP_TO_DATE];
}

// ── Offers and Undo ──────────────────────────────────────────────────

/** The latest change, while the plan is still as that change left it. */
const undoable = () => {
    const m = _talk.msgs.findLast(x => x.undo && !x.undone);
    return m && !_talk.stop && !_talk.saving && m.page.plan() === m.after ? m : null;
};

async function undo() {
    const t = _talk;
    const m = undoable();
    if (!m) return;
    m.undone = true;
    dropOffer(t); // it was for the plan as it is now
    m.page.show?.(null);
    const back = m.undo();
    t.saving = Boolean(back?.then);
    draw();
    if (t.saving) {
        try {
            await back;
        } catch (e) {
            console.error('❌ Undo failed:', e);
            m.undone = false;
            showNotification(e.said || 'Couldn’t put it back — try again', 'error');
        }
        t.saving = false;
        if (_talk === t) draw();
    }
    keep(t);
}

/** A tap inside a card: another day of it, or an answer to what it asks. */
function tapInCard(does) {
    const m = openOffer();
    if (!m?.offer.tap || _talk.stop || _talk.saving) return;
    const words = m.offer.tap(does.slice(5));
    if (words) {
        m.end = 'answered';
        send(words, { typed: false, to: m.page });
        return;
    }
    draw();
    _box.querySelector(`.coach-panel__offer [data-do="${does}"]`)?.focus({ preventScroll: true });
}

/** @param {'no'|'today'|'once'|'always'|'days'|'now'} how */
async function answerOffer(how) {
    const t = _talk;
    const m = openOffer(t);
    if (!m || t.stop || t.saving) return;
    const { page } = m;
    if (how === 'no') {
        m.end = 'no';
        page.show(null);
        draw();
        keep(t);
        return;
    }
    t.saving = true;
    draw();
    try {
        const took = await page.take(m.offer, how);
        if (took.problem) {
            m.end = 'over';
            t.msgs.push({ who: 'it', text: took.problem, at: new Date().toISOString(), on: page.on, via: page.via });
        } else Object.assign(m, { end: how, said: took.said, after: took.after, undo: took.undo, undone: false });
        page.show(null);
    } catch (e) {
        console.error('❌ Taking the change failed:', e);
        showNotification('Couldn’t save it — try again', 'error');
    }
    t.saving = false;
    if (_talk === t) draw();
    keep(t);
}

const didHTML = (text, canUndo) => `<div class="coach-panel__did"><span>${escapeHtml(text)}</span>${canUndo ? '<button type="button" class="btn btn-secondary btn-sm" data-do="undo">Undo</button>' : ''}</div>`;

/** What the coach would change, with the answers to it, or what became of it. */
function offerHTML(m, canUndo) {
    if (!m?.offer || m.end === 'over' || m.end === 'answered') return '';
    if (m.end) return didHTML(m.end === 'no' ? 'Left as it was.' : m.undone ? PUT_BACK : m.said, canUndo);
    if (_dock) return ''; // it's for the plan they're on, and this sheet shows another one
    const { lines, rows, foot, today: only, canToday, canAlways, once } = m.offer;
    const wait = _talk.stop || _talk.saving ? 'disabled' : '';
    const button = (how, label, main) => `<button type="button" class="btn ${main ? 'btn-primary' : 'btn-secondary'} btn-sm" data-do="offer-${how}" ${wait}>${label}</button>`;
    if (m.offer.card) return m.offer.card(button);
    if (rows) return `
        <div class="coach-panel__card">
            <b class="coach-panel__card-title">Nothing has changed yet</b>
            <ul class="coach-days">${rows.map(r => `
                <li class="coach-day${r.moved ? ' is-moved' : ''}">
                    <span class="coach-day__when">${escapeHtml(r.day)}</span>
                    ${r.pic}
                    <span class="coach-day__name${r.pic ? '' : ' coach-day__name--rest'}">${escapeHtml(r.name)}</span>
                    <span class="coach-day__was">${escapeHtml(r.was)}</span>
                </li>`).join('')}</ul>
            <p>${escapeHtml(foot)}</p>
            <div class="coach-panel__card-actions">
                ${button('no', 'Leave it')}
                ${button('days', m.offer.week ? 'Change this week' : 'Change these days', true)}
            </div>
        </div>`;
    return `
        <div class="coach-panel__card">
            <b class="coach-panel__card-title">Nothing has changed yet</b>
            ${lines.map(l => `<p>${escapeHtml(l)}</p>`).join('')}
            <div class="coach-panel__card-actions">
                ${button('no', 'Leave it')}
                ${canToday ? button('today', 'Just today', only || !canAlways) : ''}
                ${once ? button('once', `Just this ${escapeHtml(once.name)}`, false) : ''}
                ${canAlways ? button('always', canToday || once ? 'From now on' : 'Change my plan', !only || !canToday) : ''}
            </div>
        </div>`;
}

// ── Drawing ──────────────────────────────────────────────────────────

function messageHTML(m, canUndo) {
    if (m.who === 'me') return `<div class="coach-panel__me">${escapeHtml(m.text)}</div>`;
    // The parts that answer at length use headings and lists.
    const words = m.via === 'chat' || m.via === 'live' ? `<div class="coach-msg coach-panel__it">${formatCoachResponse(m.text || '')}</div>` : `<div class="coach-panel__it">${escapeHtml(m.text)}</div>`;
    return `
        ${m.text ? words : ''}
        ${m.status ? `<div class="coach-panel__it coach-panel__it--wait">${escapeHtml(m.status)}</div>` : ''}
        ${m.did ? didHTML(m.did, false) : ''}
        ${m.lines?.length ? didHTML(m.undone ? PUT_BACK : m.lines.join(' '), canUndo) : ''}
        ${m.remembered?.length ? `<div class="coach-panel__it coach-panel__it--wait">Your coach will remember: ${escapeHtml(m.remembered.join(' '))}</div>` : ''}`;
}

const drawn = new WeakMap(); // a line → its element and what's in it, so a page's own cards keep their state

function elementOf(m, html) {
    if (m.node) return m.node;
    let was = drawn.get(m);
    if (!was) drawn.set(m, was = { el: Object.assign(document.createElement('div'), { className: 'coach-panel__turn' }), html: null });
    if (was.html !== html) { was.el.innerHTML = html; was.html = html; }
    return was.el;
}

const BREAK_MS = 30 * 60000;
/** When and where, above the first thing said on another screen or after a while. */
function whenHTML(m, before) {
    if (!m.at) return '';
    if (m.review) return `${clockOf(m.at)}, from your coach`;
    if (m.who !== 'me') return '';
    if (before && before.on === m.on && Date.parse(m.at) - Date.parse(before.at || 0) < BREAK_MS) return '';
    return [clockOf(m.at), m.on].filter(Boolean).join(', ');
}

const dividers = new WeakMap();
function dividerOf(m, text) {
    let el = dividers.get(m);
    if (!el) dividers.set(m, el = Object.assign(document.createElement('div'), { className: 'coach-panel__when' }));
    if (el.textContent !== text) el.textContent = text;
    return el;
}

function put(log, want) {
    want.forEach((el, i) => { if (log.children[i] !== el) log.insertBefore(el, log.children[i] || null); });
    while (log.children.length > want.length) log.lastElementChild.remove();
}

function drawLines(log, msgs, last) {
    const newest = msgs.at(-1);
    let before = null;
    const want = [];
    for (const m of msgs) {
        const when = whenHTML(m, before);
        if (when) want.push(dividerOf(m, when));
        if (m.who === 'me' || m.review) before = m;
        want.push(elementOf(m, m.node ? '' : messageHTML(m, m === last) + (m === newest ? '' : offerHTML(m, m === last))));
    }
    put(log, want);
}

let hello = null;

function barText() {
    if (_view?.rows) return 'Earlier talks';
    if (_view?.doc) return _view.when;
    if (_open) return 'Coach';
    return waitingText() || 'Talk to your coach';
}

/** What's there for them when it's folded, or ''. */
function waitingText() {
    if (!_talk || _open) return '';
    if (_talk.stop) return 'Your coach is answering…';
    if (openOffer() && !_dock) return openOffer().offer.asks ? 'Your coach has a question' : 'A change is waiting for your OK';
    return _talk.news;
}

/** The dot on the Coach button, and one line above the bottom bar. */
function marks() {
    if (typeof document === 'undefined') return;
    const waits = _dock || !_talk ? '' : waitingText();
    document.body?.classList.toggle('coach-waiting', Boolean(waits));
    document.body?.classList.toggle('coach-open', coachIsOpen());
    const button = document.querySelector('.bottom-nav__btn[data-tab="ai-coach"]');
    button?.setAttribute('aria-expanded', String(coachIsOpen()));
    let line = document.getElementById('coach-wait');
    if (!waits) { line?.remove(); return; }
    if (!line) {
        line = Object.assign(document.createElement('button'), { type: 'button', id: 'coach-wait', className: 'coach-wait' });
        line.addEventListener('click', () => openCoach());
        document.body.append(line);
    }
    line.textContent = waits;
}

function draw({ latest = false } = {}) {
    marks();
    if (!_box || !_talk) return;
    const { msgs, picked } = _talk;
    const page = _page;
    _box.classList.toggle('coach-panel--folded', !_open);
    const off = isOff();
    const tapped = msgs.some(m => m.tap); // what the app did without the coach is still there, with its Undo
    // They said no: a plan's own screen doesn't bring it up again.
    const asking = off && !_view && !(_dock && coachAnswer() === false);
    _box.hidden = _dock ? off && !asking && !tapped : !_open;
    _box.classList.toggle('coach-panel--reading', Boolean(_view));
    const bar = _box.querySelector('.coach-panel__bar');
    bar.setAttribute('aria-expanded', String(_open));
    bar.dataset.do = _view ? 'back' : 'fold';
    bar.setAttribute('aria-label', _view ? `Back from ${barText()}` : barText());
    bar.querySelector('i').className = `fas ${_view ? 'fa-chevron-left' : 'fa-comment-dots'}`;
    bar.querySelector('span').textContent = barText();
    // Turned off, what was said before is still theirs to read and delete.
    _box.querySelector('[data-do="earlier"]').hidden = Boolean(_view?.rows) || !_open || coachAnswer() === null;
    _box.querySelector('[data-do="delete"]').hidden = !_open || !(_view?.doc || (_fromList && !_view && msgs.length));
    _box.querySelector('.coach-panel__fold i').className = `fas fa-chevron-${_open ? 'down' : 'up'}`;
    const voice = _box.querySelector('.coach-panel__voice');
    const wantsVoice = page?.via === 'live' && !_view && _open;
    if (Boolean(voice.childElementCount) !== wantsVoice) voice.innerHTML = wantsVoice ? ttsToggleHtml() : '';

    const log = _box.querySelector('.coach-panel__log');
    const offer = _box.querySelector('.coach-panel__offer');
    const last = undoable();
    const newest = msgs.at(-1);
    if (_view?.rows) drawList(log);
    else if (_view?.doc) drawLines(log, _view.msgs, null);
    else {
        drawLines(log, msgs, last);
        const first = !talked() && !msgs.length ? page?.hello?.() : '';
        if (first) {
            hello ||= Object.assign(document.createElement('div'), { className: 'coach-panel__it' });
            hello.textContent = first;
            log.prepend(hello);
        }
    }
    log.hidden = !log.childElementCount || (off && !_view && !tapped);
    // What they can tap stays in sight, however long the answer is.
    offer.innerHTML = _view ? '' : offerHTML(newest, newest === last);
    offer.hidden = !offer.childElementCount;
    _box.classList.toggle('coach-panel--days', Boolean(offer.querySelector('.coach-days, [data-do="card-go"]')));
    const shown = `${msgs.length} ${Boolean(offer.querySelector('[data-do="card-all"]'))}`; // a new card, or a day of it, starts at its top
    if (offer.dataset.shown !== shown) offer.scrollTop = 0;
    offer.dataset.shown = shown;
    if (offer.querySelector('.workout-pic, .muscle-pic')) readPictures();
    const extra = _box.querySelector('.coach-panel__extra');
    if (extra.dataset.via !== (page?.via || '')) extra.innerHTML = '';
    extra.dataset.via = page?.via || '';
    extra.hidden = Boolean(_view) || _asked || off;
    if (_open && !_asked && !off) page?.extra?.(extra);

    const asks = _box.querySelector('.coach-panel__asks');
    const suggested = off || _view || _asked || picked || _talk.stop || (openOffer() && !_dock) ? [] : (_off && page?.whole ? page.whole : page)?.asks?.() || [];
    asks.hidden = !suggested.length;
    asks.classList.toggle('coach-panel__asks--row', msgs.length > 0);
    asks.innerHTML = suggested.map(s => `<button type="button" class="chip" data-do="ask">${escapeHtml(s)}</button>`).join('');
    const about = _box.querySelector('.coach-panel__about');
    const label = _view?.doc ? _view.title : picked?.name || (_off ? '' : page?.about?.label || '');
    about.hidden = !label || Boolean(_view?.rows);
    about.innerHTML = about.hidden ? '' : `<span>About ${escapeHtml(label)}</span><button type="button" class="btn-icon" data-do="not-about" aria-label="${escapeAttr(`Not about ${label}`)}"><i class="fas fa-times" aria-hidden="true"></i></button>`;
    _box.querySelector('form').hidden = Boolean(_view?.rows) || off;
    const turnOn = _box.querySelector('.coach-panel__turn-on');
    turnOn.hidden = !asking;
    if (asking !== Boolean(turnOn.childElementCount)) turnOn.innerHTML = asking ? askHTML('coach', { title: true }) : '';
    _box.querySelector('textarea').placeholder = picked ? 'What about it?' : openOffer() && !_dock ? 'Or something else…' : 'Tell your coach…';
    _box.querySelector('[type="submit"]').disabled = Boolean(_talk.stop || _talk.saving);
    page?.picked?.(picked);
    if (latest) toLatest();
}

let _follow = false; // until they scroll the talk themselves

/** Their last words at the top, so a long answer is read from its start, also while it's still growing. */
function toLatest() {
    _follow = true;
    goToLatest();
}

function goToLatest() {
    const log = _box?.querySelector('.coach-panel__log');
    if (!log || _view) return;
    const mine = [...log.querySelectorAll('.coach-panel__me')].at(-1);
    if (mine) log.scrollTop = mine.offsetTop - log.offsetTop;
}

// ── Earlier talks ────────────────────────────────────────────────────

async function showEarlier() {
    const t = _talk;
    _fromList = false;
    _view = { rows: [], loading: true };
    draw();
    try {
        const { db, collection, query, orderBy, limit, getDocs } = await store();
        const snap = await getDocs(query(collection(db, 'users', t.who, 'coachHistory'), orderBy('timestamp', 'desc'), limit(_shown + 1)));
        if (!_view?.rows || _talk !== t) return;
        const docs = snap.docs.map(d => ({ ...d.data(), id: d.id })).filter(d => linesOf(d).length);
        _view = { rows: docs.slice(0, _shown).map(d => earlierRow(d, t.day)), docs, more: snap.docs.length > _shown };
    } catch (e) {
        debugLog('coach: earlier talks not read', e);
        if (_view?.rows) _view = { rows: [], problem: !isOnline() || isOfflineError(e) ? NEEDS_CONNECTION_COPY : 'Couldn’t load your earlier talks. Try again.' };
    }
    draw();
    _box.querySelector('.coach-panel__log').scrollTop = 0;
}

function drawList(log) {
    const { rows, loading, problem, more } = _view;
    log.innerHTML = rows.map(r => `
        <button type="button" class="row-card row-card--flat coach-panel__past" data-do="talk" data-id="${escapeAttr(r.id)}">
            <span class="row-card__content"><span class="row-card__detail">${escapeHtml(r.when)}</span><span class="row-card__title">${escapeHtml(r.title)}</span>${r.line ? `<span class="coach-panel__past-line">${escapeHtml(r.line)}</span>` : ''}</span>
            <i class="fas fa-chevron-right row-card__action" aria-hidden="true"></i>
        </button>`).join('')
        + (more ? '<button type="button" class="btn btn-text btn-block" data-do="more">Show more</button>' : '')
        + (rows.length ? '' : `<div class="coach-panel__it coach-panel__it--wait">${escapeHtml(loading ? 'One moment…' : problem || 'Nothing yet. What you say to your coach is kept here.')}</div>`);
}

function openEarlier(id) {
    const doc = _view?.docs?.find(d => d.id === id);
    if (doc) showTalk(doc, _view);
}

/** One earlier talk, to read. What they write under it goes in today's conversation, and is about it. */
export function showTalk(doc, list = null) {
    const t = talk();
    makeBox();
    if (doc.id === talkId(t.day)) { _view = null; _fromList = true; draw({ latest: true }); return; }
    const row = earlierRow(doc, t.day);
    const view = { doc, msgs: linesOf(doc), title: row.title, when: row.when, list };
    _view = view;
    draw();
    _box.querySelector('.coach-panel__log').scrollTop = 0;
    // A plan made in it can still be used.
    import('../features/ai-coach-ui.js').then(m => m.planCardFrom(doc)).then((node) => {
        if (!node || _view !== view) return;
        view.msgs.push({ who: 'it', text: '', via: 'chat', node });
        draw();
    }).catch((e) => debugLog('coach: plan card not brought back', e));
}

async function deleteTalk() {
    const t = _talk;
    if (t.stop || t.saving) return;
    const id = _view?.doc?.id || talkId(t.day);
    const sure = await confirmSheet({
        title: 'Delete this talk?',
        message: 'It’s gone for good, with what your coach was shown for it. Changes to your plan stay, and so does what your coach remembers. You can delete that in Settings.',
        confirmLabel: 'Delete talk',
        cancelLabel: 'Keep it',
        destructive: true,
    });
    if (!sure || _talk !== t) return;
    try {
        if (!isOnline()) throw Object.assign(new Error('offline'), { said: NEEDS_CONNECTION_COPY });
        await t.saved; // a save still on its way would bring it back
        const day = dayOfTalk(id);
        const from = day && new Date(`${day}T00:00:00`);
        const to = day && new Date(`${day}T00:00:00`);
        to?.setDate(to.getDate() + 1);
        const { functions, httpsCallable } = await store();
        await httpsCallable(functions, 'deleteCoachTalk')({ id, ...(day ? { from: from.toISOString(), to: to.toISOString() } : {}) });
        if (id === talkId(t.day)) {
            (await import('../features/ai-coach-ui.js')).forgetThread();
            Object.assign(t, { msgs: [], loaded: null, news: '', picked: null });
            _asked = false;
        }
        showNotification('Talk deleted', 'success');
    } catch (e) {
        console.error('❌ Deleting a talk failed:', e);
        showNotification(e.said || 'Couldn’t delete it. Try again', 'error');
        return;
    }
    if (_talk === t && _open) await showEarlier();
}

function backFrom() {
    _view = _view?.doc && _view.list ? _view.list : null;
    draw({ latest: true });
}

// ── Asking ───────────────────────────────────────────────────────────

/** Say something to the coach, from the box or from a suggestion. */
export async function send(raw, { typed = true, to = null } = {}) {
    const said = String(raw || '').trim();
    const t = _talk;
    if (!t || t.stop || t.saving || !said || _view?.rows) return;
    const input = _box.querySelector('textarea');
    if (coachAnswer() !== true && !await coachSaidYes()) {
        if (coachAnswer() === undefined) showNotification(NEEDS_CONNECTION_COPY, 'info'); else draw();
        return;
    }
    if (!_page) await readScreen();
    const page = _page;
    if (!page || t.stop) return;
    const back = _view?.doc ? lookingBack(_view.title, _view.when, _view.msgs) : '';
    _view = null;
    _fromList = false;
    _asked = true;
    if (typed) { input.value = ''; fit(input); input.blur(); } // the keyboard goes, so the page is in view when it changes
    const picked = t.picked;
    const whole = page.whole && (back || (_off && !picked) || (!picked && page.via === 'own' && needsWholeCoach(said))) ? page.whole : null;
    // Moving days and changing them for a while is the plan's, wherever they say it, and so is what they say next about that card.
    const asked = openOffer(t)?.offer;
    const waits = !whole && page.forDays && (asked?.rows || asked?.card) && !needsWholeCoach(said) ? openOffer(t).page : null;
    const by = to || waits || (!back && page.forDays && (aboutDays(said) || aboutNow(said)) && await page.forDays()) || whole || page;
    if (t.stop) return;
    if (by.send) {
        t.picked = null;
        const ok = await by.send(said, { note: back, about: whole || _off ? null : by.about || null });
        // Nothing came of it: their words are back in the box.
        if (ok === false && typed && !input.value) { input.value = said; fit(input); }
        return;
    }
    await askPlan(by, said, { typed, input, picked, note: back });
}

/** About a plan: the server answers from the plan that goes along, and what it changes or offers comes back as a card. */
async function askPlan(page, said, { typed, input, picked, note }) {
    const t = _talk;
    const lines = linesFor(t.msgs, page.via, page.via === 'plan' ? page.on : null);
    const turns = page.turns(lines, said);
    if (note) turns.splice(-1, 0, { role: 'user', content: note });
    const where = { on: page.on, via: page.via, at: new Date().toISOString(), page };
    const answer = { who: 'it', text: '', status: 'Thinking…', ...where };
    t.msgs.push({ who: 'me', text: picked ? `${picked.name}: ${said}` : said, ...where }, answer);
    t.picked = null;
    const start = page.plan();
    let gone = false;
    let handed = false; // the part with the whole log answers instead
    const quit = new AbortController();
    t.stop = () => { gone = true; quit.abort(); };
    const show = (opts) => { if (_talk === t) draw(opts); };
    show({ latest: true });

    /** One at a time: a newer one takes over. */
    const offered = (card) => {
        const what = page.offer(card);
        if (!what) { debugLog('plan talk: an offer that can’t be used', card); return; }
        if (what.offer) {
            dropOffer(t);
            delete answer.end;
            answer.offer = what.offer;
            page.show(what.offer);
        } else if (what.gear) Object.assign(answer, { lines: [UP_TO_DATE], after: what.gear.after, undo: what.gear.undo });
    };
    const got = {
        status: (ev) => { answer.status = ev.text || 'Thinking…'; },
        delta: (ev) => { answer.text += ev.text || ''; answer.status = ''; },
        remembered: (ev) => { answer.remembered = (ev.notes || []).filter(n => typeof n === 'string'); },
        done: (ev) => { answer.text = ev.fullText || answer.text; },
        action_card: ({ card }) => {
            if (card?.kind === 'hand_over') { handed = Boolean(page.whole); return; }
            if (card?.kind === 'plan_offer' && page.offer) { offered(card); return; }
            if (card?.kind !== 'plan_change' || !page.change) return;
            const made = page.change(card);
            if (!made) { debugLog('plan talk: a change that can’t be used', card); return; }
            const first = answer.undo;
            Object.assign(answer, { after: made.after, lines: linesSince(page, start), undo: first ? () => { made.undo(); first(); } : made.undo });
        },
    };
    let problem = '';
    try {
        if (!isOnline()) throw Object.assign(new Error('offline'), { said: NEEDS_CONNECTION_COPY });
        await page.ready?.(said);
        const body = { mode: 'plan', question: said, unit: AppState.globalUnit || 'lbs', today: today(), messages: turns, talk: page.screen(picked) };
        if (gone) throw new Error('left');
        await ask(body, quit, (ev) => { if (gone) return; got[ev.type]?.(ev); show(); });
    } catch (e) {
        problem = e.said || FAILED;
        if (!gone) debugLog('plan talk failed:', e);
    }
    t.stop = null;
    answer.status = '';
    if (handed && !gone && _talk === t) {
        const mine = t.msgs[t.msgs.indexOf(answer) - 1];
        t.msgs = t.msgs.filter(m => m !== answer && m !== mine);
        show();
        await page.whole.send(said, { note, about: null });
        return;
    }
    if (problem) {
        // What did change stays, with its Undo; only the words are missing.
        if (answer.offer) answer.text = 'Here’s what I’d change. The rest of my answer got lost.';
        else if (answer.lines) answer.text = 'I changed the plan, but the rest of my answer got lost.';
        else {
            Object.assign(answer, { text: gone ? 'You left before I could answer.' : problem, failed: true });
            if (typed && _talk === t && !input.value) { input.value = said; fit(input); }
            if (!t.picked) t.picked = picked;
        }
    }
    page.seen = page.plan();
    if (_talk === t && !_open) t.news = 'Your coach answered';
    show();
    keep(t);
}

/** Send it, and pass on each event as it comes in. Throws unless the answer is whole. */
async function ask(body, quit, onEvent) {
    let timer;
    let heard = false;
    let dead = false;
    // Connected to something that goes nowhere: say so in seconds, not after QUIET_MS.
    (async () => {
        if (await checkSignal() || await checkSignal() || heard) return;
        dead = true;
        quit.abort();
    })().catch(() => {});
    const alive = () => { clearTimeout(timer); timer = setTimeout(() => quit.abort(), QUIET_MS); };
    alive();
    try {
        const token = await AppState.currentUser?.getIdToken?.();
        if (!token || !Config.COACH_STREAM_URL) throw new Error('not signed in');
        const resp = await fetch(Config.COACH_STREAM_URL, {
            method: 'POST', signal: quit.signal, body: JSON.stringify(body),
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        });
        heard = true;
        if (resp.status === 429) throw Object.assign(new Error('daily limit'), { said: limitWords(await limitFrom(resp), TOO_MANY) });
        if (resp.status === 403) { coachIsOff(); throw Object.assign(new Error('coach off'), { said: 'Your coach is off.' }); }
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
                if (ev.type === 'error') throw Object.assign(new Error(ev.message || 'coach error'), { said: ev.until ? limitWords(ev.until) : ev.message });
                onEvent(ev);
                if (ev.type === 'done') return;
            }
        }
    } catch (e) {
        throw dead ? Object.assign(new Error('no signal'), { said: NEEDS_CONNECTION_COPY }) : e;
    } finally {
        heard = true;
        clearTimeout(timer);
    }
}

if (typeof window !== 'undefined') {
    window.foldCoach = foldCoach;
    window.toggleCoach = toggleCoach;
}
