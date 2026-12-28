// The plan someone is on, with their trainer under it. They say what's in the
// way or what they'd like different, the trainer's offer is marked in the plan,
// and it's only saved when they say for how long: just today, or from now on.
//
// The talk itself is plan-talk-ui.js. What an offer does to the plan is
// features/own-plan.js, saving it is take-offer.js and just-today.js. Exercises,
// sets and their order only: how many days, or another plan, is "Try a
// different plan" on the Plan page.

import { AppState } from '../utils/app-state.js';
import { openSheet, closeSheet } from './sheet.js';
import { escapeHtml, escapeAttr, showNotification } from './ui-helpers.js';
import { putTalk, stopTalk, newTalk, askAbout, openOffer } from './plan-talk-ui.js';
import { rememberFind } from './gear-note.js';
import { ownPlan, whereNow, withOffer, marked, ownScreen, ownTurns } from '../features/own-plan.js';
import { takeOffer, undoOffer } from '../features/take-offer.js';
import { keepForToday, todaysVersion } from '../features/just-today.js';
import { otherGyms } from '../features/machine-switch.js';
import { workoutRunning } from '../features/plan-use.js';
import { currentWeekPlan, loadWeekPlan } from '../features/week-plan.js';
import { orderView, colorOf } from '../features/order-view.js';
import { dayAhead } from '../features/home-day.js';
import { minutesOf, paceOf } from '../features/plan-diff.js';
import { byDay, setsLine } from '../features/plan-start.js';
import { answersFrom } from '../features/program-catalog.js';

const SHEET = 'own-plan';
const TAG = { in: 'Would come in', out: 'Would go', changed: 'Would change', moved: 'Would move' };
const CHANGED = 'Your plan changed while we were talking, so I left it alone. Ask me again.';

let _s = null;    // what's on the screen
let _kept = null; // { talk, who, date } today's talk, for when they come back to it

const templates = () => AppState.templates || AppState.workoutPlans || [];
const dayWord = (name) => (/\bday\b/i.test(name) ? name : `${name} day`);
const listed = (a) => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a.at(-1)}`);

/** The plan as it's saved now, today's own version of a workout, and where they are in it. */
function readNow(s) {
    const today = AppState.getTodayDateString();
    const all = templates();
    const plan = ownPlan({ weekPlan: AppState._weekPlan, templates: all, name: s.name });
    if (!plan) return false;
    const inOrder = orderView(AppState._weekPlan, { workouts: s.workouts, templates: all, today });
    const weekPlan = currentWeekPlan({ workouts: s.workouts, templates: all, today });
    // Its log says which workout it is; one found again after the app was closed is only a log.
    const w = workoutRunning() ? (AppState.currentWorkout ? AppState.savedData : window.inProgressWorkout) || {} : null;
    const where = whereNow(plan, {
        day: dayAhead({ workouts: s.workouts, templates: all, weekPlan, inOrder, today }),
        running: w ? { templateId: w.templateId || null, workoutType: w.workoutType } : null,
    });
    const its = where.state === 'todo' ? all.find(t => t.id === plan.days.find(d => d.key === where.today).templateId) : null;
    const now = { plan, where, today, template: its, just: its ? todaysVersion(its, AppState.settings, today) : null };
    // The same object while nothing changed: an offer and an Undo are for the plan as it was then.
    const sum = JSON.stringify([plan.order, plan.days, now.just, where, today]);
    if (s.sum !== sum) Object.assign(s, { sum, now });
    return true;
}

/**
 * @param {{templateId?: string, name?: string}} [at] - the workout to open on, and the exercise to talk about
 * @returns {Promise<boolean>} false when there's no plan to talk about
 */
export async function openOwnPlan({ templateId = null, name = null } = {}) {
    if (!AppState.currentUser) return false;
    const [{ loadPlan }, { loadAllWorkouts }] = await Promise.all([import('../features/plan.js'), import('../data/data-manager.js')]);
    if (AppState._weekPlan === undefined) await loadWeekPlan();
    const [plan, workouts] = await Promise.all([loadPlan(), loadAllWorkouts(AppState)]);
    const s = { name: plan?.name || '', answers: answersFrom(AppState.settings || {}, plan), workouts: workouts || [], perSet: paceOf(workouts), offer: null, sum: '', now: null, openDay: null };
    if (!readNow(s)) return false;

    const who = AppState.currentUser.uid;
    if (_kept?.who !== who || _kept.date !== s.now.today) _kept = { talk: newTalk(), who, date: s.now.today, now: null };
    // Nothing changed since: an open offer and an Undo still count.
    if (_kept.now?.sum === s.sum) s.now = _kept.now.now;
    const { talk } = _kept;
    _s = s;
    const waiting = openOffer(talk);
    if (waiting?.on === s.now) s.offer = waiting;
    else for (const m of talk.msgs) if (m.offer && !m.end) m.end = 'over';

    const { where } = s.now;
    const asked = templateId && s.now.plan.days.find(d => d.templateId === templateId);
    s.openDay = asked?.key || s.offer?.days[0].key || where.today || s.now.plan.days[0].key;
    const sheet = openSheet({ id: SHEET, title: 'Your plan', subtitle: subtitle(s), size: 'full', className: 'plan-start own-plan', onClose: closed });
    const close = document.createElement('button');
    Object.assign(close, { type: 'button', className: 'btn-icon own-plan__close', innerHTML: '<i class="fas fa-times" aria-hidden="true"></i>' });
    close.setAttribute('aria-label', 'Close');
    close.addEventListener('click', closeOwnPlan);
    sheet.el.querySelector('.sheet__header').append(close);
    s.body = sheet.body;
    s.body.addEventListener('click', rowTapped);
    drawPlan();
    putTalk(sheet, talk, page(s));
    const row = name && asked?.exercises.find(r => r.name.toLowerCase() === name.toLowerCase());
    if (row) askAbout({ day: asked.key, name: row.name }, { write: false });
    s.body.querySelector(s.offer ? '.own-tag' : 'details[open]')?.scrollIntoView({ block: s.offer ? 'center' : 'start' });
    return true;
}

export const closeOwnPlan = () => closeSheet(SHEET);

/** Another person, or a test: nothing of the last talk stays. */
export function forgetOwnTalk() { _kept = null; }

function closed() {
    if (_kept && _s) _kept.now = { sum: _s.sum, now: _s.now };
    stopTalk();
    _s = null;
}

function subtitle({ name, now: { plan, where } }) {
    const day = plan.days.find(d => d.key === where.today)?.name;
    const today = { todo: `Today is ${day}`, running: `${day || 'A workout'} is going on now`, done: `${day} is done for today` }[where.state] || 'No workout today';
    return [name, today].filter(Boolean).join(' · ');
}

// ── The plan, with an offer marked in it ─────────────────────────────

const withToday = ({ plan, where, just }) => (just ? { ...plan, days: plan.days.map(d => (d.key === where.today ? { ...d, exercises: just.rows } : d)) } : plan);

/** What an offer starts from: today's own version only when it's about today only. */
const baseOf = (now, offer) => (offer.today ? withToday(now) : now.plan);

function dayRows(key) {
    const { now, offer } = _s;
    const of = (plan) => plan.days.find(d => d.key === key).exercises;
    if (!offer?.days.some(d => d.key === key)) return { rows: of(withToday(now)).map(row => ({ row, tag: '' })), minutes: minutesOf(of(withToday(now)), _s.perSet), just: Boolean(now.just) && key === now.where.today };
    const base = baseOf(now, offer);
    const next = of(withOffer(base, offer));
    return { rows: marked(of(base), next), was: of(base), minutes: minutesOf(next, _s.perSet), just: false };
}

function rowHTML({ row, tag }, was) {
    const old = tag === 'changed' ? was.find(r => r.name.toLowerCase() === row.name.toLowerCase()) : null;
    const sets = old && setsLine(old) !== setsLine(row) ? `${setsLine(row)}, was ${setsLine(old)}` : setsLine(row);
    return `
        <button type="button" class="row-card row-card--flat order-day${tag ? ` own-row--${tag}` : ''}" data-name="${escapeAttr(row.name)}" aria-pressed="false">
            <span class="row-card__content"><span class="row-card__title"><span>${escapeHtml(row.name)}</span>${tag ? ` <span class="own-tag own-tag--${tag}">${TAG[tag]}</span>` : ''}</span>
            <span class="row-card__detail">${escapeHtml([sets, row.equipment].filter(Boolean).join(' · '))}</span></span>
        </button>`;
}

function dayHTML(d) {
    const { now: { plan, where } } = _s;
    const at = plan.order.flatMap((k, i) => (k === d.key ? [i] : []));
    const label = plan.dayNames ? listed((d.rest ? [d.n - 1] : at).map(i => plan.dayNames[i])) : `Day ${d.n}`;
    if (d.rest) return `<div class="plan-day plan-day--rest">${escapeHtml(label)} · Day off</div>`;
    const { rows, was, minutes, just } = dayRows(d.key);
    const names = rows.filter(r => r.tag !== 'out').map(r => r.row.name);
    const few = `${names.slice(0, 3).join(', ')}${names.length > 3 ? `, ${names.length - 3} more` : ''}`;
    return `
        <details class="plan-day plan-day--${colorOf({ name: d.name })}" data-day="${escapeAttr(d.key)}" ${d.key === _s.openDay ? 'open' : ''}>
            <summary>
                <span class="plan-day__name">${escapeHtml(label)} · ${escapeHtml(d.name)}</span>
                <span class="plan-day__time">${d.key === where.today ? 'Today · ' : ''}${minutes} min</span>
                <span class="plan-day__meta">${escapeHtml(few)}</span>
            </summary>
            ${just ? '<p class="own-plan__just">Just for today. Next time it’s back to normal.</p>' : ''}
            <div class="order-list">${rows.map(r => rowHTML(r, was)).join('')}</div>
        </details>`;
}

function drawPlan() {
    const at = _s.body.scrollTop;
    _s.body.innerHTML = `<div class="plan-days">${byDay(_s.now.plan).filter(d => !d.again).map(dayHTML).join('')}</div>`;
    _s.body.scrollTop = at;
    for (const el of _s.body.querySelectorAll('details')) {
        el.addEventListener('toggle', () => { if (_s) _s.openDay = el.open ? el.dataset.day : _s.openDay === el.dataset.day ? null : _s.openDay; });
    }
    markPicked(_kept.talk.picked);
}

function markPicked(picked) {
    for (const el of _s?.body.querySelectorAll('.row-card') || []) {
        el.setAttribute('aria-pressed', String(Boolean(picked) && el.dataset.name === picked.name && el.closest('[data-day]').dataset.day === picked.day));
    }
}

/** An exercise is what they want to talk about, until they tap it again. */
function rowTapped(e) {
    const el = e.target.closest('.row-card');
    if (!el) return;
    askAbout(el.getAttribute('aria-pressed') === 'true' ? null : { day: el.closest('[data-day]').dataset.day, name: el.dataset.name }, { write: false });
}

// ── What the talk can do here ────────────────────────────────────────

function hello({ now: { plan, where } }) {
    const day = plan.days.find(d => d.key === where.today)?.name;
    const first = 'I’ll show you what I’d change first, and your plan stays as it is until you say so.';
    return {
        todo: `Today is ${day}. If something’s in the way, or you want it different, tell me. ${first}`,
        running: `You’re in the middle of ${day ? `${day}, and that workout` : 'a workout, and it'} stays as it is. Tell me what you’d like different next time. ${first}`,
        done: `${day} is done for today. Tell me what you’d like different next time. ${first}`,
    }[where.state] || `There’s no workout today. Tell me what you’d like different. ${first}`;
}

/** Three things people really say, about what's on the screen. */
function tryAsking({ now, perSet }) {
    const { plan, where } = now;
    const day = plan.days.find(d => d.key === where.today) || plan.days[0];
    const same = `${dayWord(day.name)} feels the same every week`;
    if (where.state !== 'todo') return [same, 'What would you change?'];
    const rows = dayRows(day.key).rows.map(r => r.row);
    const machine = rows.find(r => r.equipment && !/dumbbell|barbell|cable/i.test(r.name));
    const minutes = minutesOf(rows, perSet);
    return [
        machine ? `The ${machine.name.replace(/ machine$/i, '').toLowerCase()} is taken` : 'Something I need is taken',
        `I’ve only got ${Math.max(20, Math.round(minutes * 0.065) * 10)} minutes today`,
        same,
    ];
}

const tell = () => window.dispatchEvent(new CustomEvent('bigsurf:data-changed', { detail: { what: 'plan', why: 'own-plan' } }));

/** Said now, so it's kept now: an offer they turn down doesn't make it less true. */
function rememberGear({ finds, locationId }) {
    const keep = async (what) => {
        const was = {};
        for (const [thing, value] of Object.entries(what)) was[thing] = await rememberFind(locationId, thing, value);
        return was;
    };
    const kept = keep(finds);
    kept.catch((e) => { console.error('❌ Gym answer failed:', e); showNotification('Couldn’t save what your gym has. Tell your trainer again later.', 'error'); });
    return async () => { await keep(await kept); };
}

function page(s) {
    /** Read it again and draw it. They may have closed this and opened it again meanwhile, or not be back yet. */
    const refresh = () => {
        const there = _s || s;
        const plan = readNow(there);
        if (_s && plan) drawPlan();
        else if (_kept) _kept.now = { sum: there.sum, now: there.now };
        return there.now;
    };
    const setToday = async (value) => {
        (await import('./settings-ui.js')).updateSetting('justToday', value);
        const now = refresh();
        tell();
        return now;
    };
    return {
        plan: () => s.now,
        hello: () => hello(s),
        asks: () => tryAsking(s),
        turns: ownTurns,
        screen: (picked) => ownScreen({ plan: s.now.plan, answers: s.answers, openDay: s.openDay, picked, where: s.now.where, just: s.now.just?.rows || null, offer: s.offer }),
        picked: markPicked,

        offer(card) {
            const undo = card.finds && card.locationId ? rememberGear(card) : null;
            if (!card.days?.length) return undo ? { gear: { after: s.now, undo } } : null;
            const offer = { today: card.today === true, days: card.days, lines: card.lines || [], canToday: card.canToday === true, canAlways: card.canAlways === true, notHere: card.notHere || [], on: s.now };
            return withOffer(baseOf(s.now, offer), offer) ? { offer } : null;
        },

        show(offer) {
            const there = _s || s;
            there.offer = offer;
            if (!_s) return;
            if (offer) there.openDay = offer.days[0].key;
            drawPlan();
            if (offer) there.body.querySelector('.own-tag')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        },

        async take(offer, how) {
            const { plan, where, today, template } = s.now;
            const day = plan.days.find(d => d.key === where.today);
            const next = withOffer(baseOf(s.now, offer), offer);
            if (how === 'today') {
                if (workoutRunning() || AppState.getTodayDateString() !== today) { refresh(); return { problem: 'That workout has already started, so it stays as it is.' }; }
                const before = AppState.settings?.justToday || null;
                const after = await setToday(keepForToday({ date: today, template, rows: next.days.find(d => d.key === day.key).exercises, lines: offer.lines }));
                return { said: `Done, just for today. Next ${dayWord(day.name)} is back to normal.`, after, undo: () => setToday(before) };
            }
            const gym = (await import('../features/gym-profile.js')).usualGym(s.workouts, { today });
            const r = await takeOffer(plan, next, { notHere: offer.notHere, otherGyms: otherGyms(s.workouts, gym, { today }) });
            if (!r.ok) { await freshTemplates(plan); refresh(); return { problem: r.reason === 'nothing' ? 'Your plan is already like that.' : CHANGED }; }
            const after = refresh();
            tell();
            const fromToday = where.state === 'todo' && offer.days.some(d => d.key === where.today);
            return {
                said: `Done. Your plan is like this from ${fromToday ? 'today' : 'now'} on. What you’ve logged stays the same.`, after,
                undo: async () => {
                    const { left } = await undoOffer(r.taken);
                    refresh();
                    tell();
                    if (left) throw Object.assign(new Error('edited since'), { said: 'That workout was changed again since, so it stays' });
                },
            };
        },
    };
}

/** Someone changed these on another phone: show what's really saved. */
async function freshTemplates(plan) {
    const { readRows, rowsSaved } = await import('../features/plan-changes.js');
    for (const { templateId } of plan.days) {
        const rows = await readRows(templateId);
        if (rows) rowsSaved(templateId, rows);
    }
}
