// The plan someone is on, as the coach needs it: what they say is about it, the
// coach's offer is marked on the page they're looking at, and it's only saved
// when they say for how long: just today, or from now on.
//
// The talk itself is coach-panel.js, the marks are coach-marks.js. What an offer
// does to the plan is features/own-plan.js, saving it is take-offer.js and
// just-today.js. The coming days can be moved for once (features/move-days.js),
// or done differently for a while (features/for-now.js, the cards: for-now-card.js).
// How many days, or another plan, is the part with the whole log
// (features/ai-coach-ui.js).

import { AppState } from '../utils/app-state.js';
import { showNotification } from './ui-helpers.js';
import { foldCoach, offerIsOver } from './coach-panel.js';
import { workoutTypePicHtml } from './workout-type-picture.js';
import { firstMark, setMarks } from './coach-marks.js';
import { rememberFind } from './gear-note.js';
import { ownPlan, whereNow, withOffer, marked, forNowTold, ownScreen, ownTurns } from '../features/own-plan.js';
import { takeOffer, undoOffer } from '../features/take-offer.js';
import { keepForLater, keepForToday, nextTime, todaysVersion } from '../features/just-today.js';
import { forNowOn, keepForNow, rowsWith } from '../features/for-now.js';
import { machinesTaken, placesFor } from '../features/gyms-around.js';
import { usualGym } from '../features/gym-profile.js';
import { buildExerciseSessions, scaleLoadableWeight, weightIncrement } from '../features/progression.js';
import { askCard, movesCard, nowCard, pauseCard } from './for-now-card.js';
import { daysAhead, keepMoved, realChanges } from '../features/move-days.js';
import { arrange, cardRows, changeLine, dayWord as whichDay, leftOut, onlyThisWeek, workoutOn } from '../features/moved-days.js';
import { REST, isOrderPlan } from '../features/plan-days.js';
import { templateType } from '../features/plan-week.js';
import { otherGyms } from '../features/machine-switch.js';
import { workoutRunning } from '../features/plan-use.js';
import { currentWeekPlan, loadWeekPlan, planNow } from '../features/week-plan.js';
import { orderView } from '../features/order-view.js';
import { dayAhead, usualMinutes } from '../features/home-day.js';
import { answersFrom } from '../features/program-catalog.js';

const CHANGED = 'Your plan changed while we were talking, so I left it alone. Ask me again.';

let _s = null; // the plan as it was last read, the same one all day

const templates = () => AppState.templates || AppState.workoutPlans || [];
const dayWord = (name) => (/\bday\b/i.test(name) ? name : `${name} day`);

/** The plan as it's saved now, today's own version of a workout, and where they are in it. */
function readNow(s) {
    const today = AppState.getTodayDateString();
    const all = templates();
    const plan = ownPlan({ weekPlan: AppState._weekPlan, templates: all, name: s.name });
    if (!plan) return false;
    const inOrder = orderView(planNow(today), { workouts: s.workouts, templates: all, today });
    const weekPlan = currentWeekPlan({ workouts: s.workouts, templates: all, today });
    // Its log says which workout it is; one found again after the app was closed is only a log.
    const w = workoutRunning() ? (AppState.currentWorkout ? AppState.savedData : window.inProgressWorkout) || {} : null;
    const where = whereNow(plan, {
        day: dayAhead({ workouts: s.workouts, templates: all, weekPlan, inOrder, today }),
        running: w ? { templateId: w.templateId || null, workoutType: w.workoutType } : null,
    });
    const its = where.state === 'todo' ? all.find(t => t.id === plan.days.find(d => d.key === where.today).templateId) : null;
    const saved = AppState._weekPlan;
    const byHand = weekPlan?.byHand === true;
    const ahead = daysAhead({ saved, byHand, settings: AppState.settings, workouts: s.workouts, templates: all, today, running: Boolean(w) });
    if (!isOrderPlan(saved)) for (const d of ahead.days) d.usual = workoutOn(saved, d.date) || REST;
    const now = { plan, where, today, ahead, byHand, template: its, just: its ? todaysVersion(its, AppState.settings, today) : null, forNow: forNowOn(AppState.settings, today) };
    // The same object while nothing changed: an offer and an Undo are for the plan as it was then.
    const sum = JSON.stringify([plan.order, plan.days, now.just, where, today, ahead, AppState.settings?.forNow || null]);
    if (s.sum !== sum) Object.assign(s, { sum, now });
    return true;
}

/**
 * What the panel needs to know about the plan.
 * @param {{on: string, atPlan: boolean}} where - on the Plan page, or on Home
 * @returns {Promise<object|null>} null when there's no plan to talk about
 */
export async function ownPage({ on, atPlan }) {
    if (!AppState.currentUser) return null;
    const [{ loadPlan }, { loadAllWorkouts }] = await Promise.all([import('../features/plan.js'), import('../data/data-manager.js')]);
    if (AppState._weekPlan === undefined) await loadWeekPlan();
    const [plan, workouts] = await Promise.all([loadPlan(), loadAllWorkouts(AppState)]);
    const who = AppState.currentUser.uid;
    const day = AppState.getTodayDateString();
    const s = _s?.who === who && _s.day === day ? _s : { who, day, offer: null, sum: '', now: null };
    Object.assign(s, { name: plan?.name || '', answers: answersFrom(AppState.settings || {}, plan), workouts: workouts || [] });
    if (!readNow(s)) return null;
    _s = s;
    if (s.offer && s.offer.on !== s.now) planMoved(s);
    return page(s, { on, atPlan });
}

/** It isn't what the offer was for any more. */
function planMoved(s) {
    s.offer = null;
    setMarks(null);
    offerIsOver();
}

/** Another person, or a test: nothing of the last plan stays. */
export function forgetOwnTalk() {
    _s = null;
    setMarks(null);
}

// ── The plan, with an offer marked in it ─────────────────────────────

const withToday = ({ plan, where, just }) => (just ? { ...plan, days: plan.days.map(d => (d.key === where.today ? { ...d, exercises: just.rows } : d)) } : plan);

/** What an offer starts from: today's own version only when it's about today only. */
const baseOf = (now, offer) => (offer.today ? withToday(now) : now.plan);

/** The offer, day by day, as the page marks it. */
function marksOf({ now, offer }) {
    if (!offer || offer.moves || offer.card) return null; // these are all on the card
    const base = baseOf(now, offer);
    const next = withOffer(base, offer);
    return offer.days.map(({ key }) => {
        const was = base.days.find(d => d.key === key);
        return { templateId: was.templateId, was: was.exercises, rows: marked(was.exercises, next.days.find(d => d.key === key).exercises) };
    });
}

/** A change to one other day can be for that day once: "just this Thursday" (Kevin, Dec 29, 2026). */
function onceFor({ plan, where, today }, offer) {
    if (offer.today || offer.canToday || !offer.canAlways || offer.days.length !== 1) return null;
    const { key } = offer.days[0];
    if (key === where.today && where.state === 'todo') return null;
    const next = nextTime(plan, key, today);
    return next && { key, ...next };
}

/** The workout's own page. The card waits, and one line above the bottom bar brings it back. */
async function openPage(templateId) {
    const { showWorkoutEditor } = await import('./template-selection.js');
    foldCoach();
    showWorkoutEditor(templateId);
}

/** Other days for once, as the card shows them, or null when nothing would be different. */
function movesOffer({ plan, ahead, today }, workouts, card) {
    const idOf = (key) => (key === REST ? REST : plan.days.find(d => d.key === key)?.templateId);
    const asked = card.moves.map(m => ({ date: m.date, id: idOf(m.key) }));
    const moves = realChanges(ahead.days, asked);
    if (!moves.length || asked.some(m => !m.id)) return null;
    const now = planNow(today);
    const next = arrange(now, ahead.days, moves, { workouts, templates: templates(), today, nowIso: new Date().toISOString() });
    const byId = new Map(templates().map(t => [t.id, t]));
    const nameOf = (id) => (id === REST ? 'Rest' : byId.get(id)?.name || 'Workout');
    const out = [...new Set(leftOut(now, next))].map(nameOf);
    const week = onlyThisWeek(next, today);
    const exercisesOn = (d) => {
        const t = byId.get(d.id);
        return t ? todaysVersion(t, AppState.settings, d.date)?.rows || plan.days.find(x => x.templateId === t.id)?.exercises || [] : [];
    };
    const offer = {
        moves, next, week,
        lines: [changeLine(next, nameOf, today), ...(out.length ? [`Left out this time: ${out.join(', ')}.`] : [])],
        rows: cardRows(next).map(d => ({
            day: whichDay(d.date, today), name: nameOf(d.id), pic: d.id === REST ? '' : workoutTypePicHtml(templateType(byId.get(d.id))),
            was: d.fixed === 'done' ? 'done' : d.id === d.was ? 'stays' : `was ${d.was === REST ? 'rest' : nameOf(d.was)}`, moved: d.id !== d.was,
            exercises: exercisesOn(d), page: d.id === REST ? '' : d.id,
        })),
        foot: [
            out.length ? `${out.join(' and ')} ${out.length > 1 ? 'are' : 'is'} left out this time.` : '',
            isOrderPlan(now) ? 'Only these days. The rest of your plan goes on in the same order.' : week ? 'Only this week. Next week is back to normal.' : 'Only these days. After that it’s back to normal.',
        ].filter(Boolean).join(' '),
    };
    return { ...offer, ...movesCard(offer, openPage) };
}

/** The coach's card for a while, drawn from the plan as it is. */
function cardForNow({ now, workouts }, card) {
    const { plan, ahead, today } = now;
    if (card.now.days.some(d => !plan.days.some(x => x.key === d.key))) return null;
    const unit = AppState.globalUnit === 'kg' ? 'kg' : 'lbs';
    const step = weightIncrement(unit, unit === 'kg' ? AppState.settings?.plateKg : AppState.settings?.plateLbs);
    const heaviest = (name, row) => {
        const [last] = buildExerciseSessions(workouts, name, unit, { machine: row.equipment ? { name: row.equipment, id: null } : null });
        const lighter = last?.topWeight > 0 ? scaleLoadableWeight(last.topWeight, 1 - row.lighter / 100, step) : 0;
        return lighter && lighter < last.topWeight ? { was: last.topWeight, now: lighter, unit: unit === 'kg' ? 'kg' : 'lb' } : null;
    };
    const byId = new Map(templates().map(t => [t.id, t]));
    return { offer: { ...nowCard(card.now, { plan, ahead, today, typeOf: (id) => templateType(byId.get(id)), heaviest, openPage }), lines: card.lines || [], on: now } };
}

/** Between the page's header and the panel, unless it's there already. The panel has its new height once it's drawn. */
function showMark() {
    requestAnimationFrame(() => {
        const row = firstMark()?.closest('.home-ex, .coach-changes');
        const box = row?.getBoundingClientRect();
        const panel = document.getElementById('coach-panel')?.getBoundingClientRect().top || window.innerHeight;
        if (box && (box.top < 90 || box.bottom > panel)) row.scrollIntoView({ block: 'start', behavior: 'smooth' });
    });
}

/** What they tapped while the coach is open: an exercise on Home, a day on the Plan page. */
function pickIn(s, el) {
    const place = el.closest?.('[data-coach-day]');
    const day = place && s.now.plan.days.find(d => d.templateId === place.dataset.coachDay);
    if (!day) return null;
    if (!place.classList.contains('home-list')) return { day: day.key, name: day.name, whole: true };
    const name = el.closest('.home-ex')?.querySelector('.home-ex__name')?.textContent.trim();
    return name ? { day: day.key, name } : null;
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
function tryAsking({ now, workouts }, atPlan) {
    const { plan, where } = now;
    const day = plan.days.find(d => d.key === where.today) || plan.days[0];
    const same = `${dayWord(day.name)} feels the same every week`;
    if (atPlan || where.state !== 'todo') return [same, 'What would you change?', 'How did my week go?'];
    const rows = withToday(now).days.find(d => d.key === day.key).exercises;
    const machine = rows.find(r => r.equipment && !/dumbbell|barbell|cable/i.test(r.name));
    const minutes = usualMinutes({ name: day.name, exercises: rows }, workouts, { asUsual: !now.just }); // as Home says it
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
    kept.catch((e) => { console.error('❌ Gym answer failed:', e); showNotification('Couldn’t save what your gym has. Tell your coach again later.', 'error'); });
    return async () => { await keep(await kept); };
}

function page(s, { on, atPlan }) {
    /** What's saved now. The pages draw themselves when they hear about it (tell). */
    const refresh = () => {
        readNow(s);
        return s.now;
    };
    const setJust = async (key, value) => {
        (await import('./settings-ui.js')).updateSetting(key, value);
        const now = refresh();
        tell();
        return now;
    };
    /** The days as they'd be, kept beside the plan. */
    async function takeDays(offer) {
        const changed = AppState.getTodayDateString() !== s.now.today || !readNow(s) || offer.on !== s.now;
        if (changed) return { problem: CHANGED };
        const { ahead, byHand, today } = s.now;
        const before = AppState.settings?.movedDays || null;
        const after = await setJust('movedDays', keepMoved({
            saved: AppState._weekPlan, byHand, settings: AppState.settings, ahead, next: offer.next, changes: offer.moves, today, nowIso: new Date().toISOString(),
        }));
        const first = offer.next[0];
        const ready = first.id !== first.was && first.id !== REST ? ` ${offer.rows[0].name} is ready to start.` : '';
        return { said: `Done, just for ${offer.week ? 'this week' : 'these days'}.${ready}`, after, undo: () => setJust('movedDays', before) };
    }
    const isStale = (offer) => AppState.getTodayDateString() !== s.now.today || !readNow(s) || offer.on !== s.now;
    /** Several settings at once, and back again. */
    const setAll = async (what) => {
        const { updateSetting } = await import('./settings-ui.js');
        for (const [k, v] of Object.entries(what)) updateSetting(k, v);
        const now = refresh();
        tell();
        return now;
    };
    /** Another gym today, a trip or a sore joint: the workouts as they are until it's over. */
    async function takeForNow(offer) {
        if (isStale(offer)) return { problem: CHANGED };
        const { plan, today, template, where } = s.now;
        const { now: card, lines, said } = offer;
        const before = { justToday: AppState.settings?.justToday || null, forNow: AppState.settings?.forNow || null };
        if (card.why === 'gym') {
            if (workoutRunning() || where.state !== 'todo') return { problem: 'That workout has already started, so it stays as it is.' };
            const there = await machinesTaken(card.gym, rowsWith(template.exercises, card.days[0].rows));
            const after = await setAll({ justToday: keepForToday({ date: today, template, rows: there.rows, lines, gym: card.gym }) });
            return { said, after, undo: async () => { await setAll({ justToday: before.justToday }); await there.undo(); } };
        }
        // Today's own version was made from the usual exercises, so it doesn't go with this.
        const after = await setAll({ justToday: null, forNow: keepForNow(AppState.settings, { card, plan, templates: templates(), today, lines }) });
        return { said, after, undo: () => setAll(before) };
    }
    async function pausePlan(offer) {
        const { savePlan } = await import('../features/plan.js');
        const pause = async (paused) => {
            if (!await savePlan(paused ? { paused, pausedAt: new Date().toISOString(), pausedBy: 'coach' } : { paused })) throw new Error('plan not saved');
            const now = refresh();
            tell();
            return now;
        };
        return { said: offer.said, after: await pause(true), undo: () => pause(false) };
    }
    return {
        via: 'own', on,
        about: { label: !atPlan && s.now.where.state === 'todo' ? `today’s ${s.now.plan.days.find(d => d.key === s.now.where.today).name}` : 'your plan' },
        pick: (el) => pickIn(s, el),
        plan: () => s.now,
        hello: () => hello(s),
        asks: () => tryAsking(s, atPlan),
        turns: ownTurns,
        ready: async (said) => { s.places = await placesFor(said, { usual: usualGym(s.workouts, { today: s.now.today })?.name || null }); },
        screen(picked) {
            const screen = ownScreen({ plan: s.now.plan, answers: s.answers, openDay: picked?.day || s.offer?.days?.[0].key || s.now.where.today || null, picked: picked && !picked.whole ? { day: picked.day, name: picked.name } : null, where: s.now.where, just: s.now.just?.rows || null, offer: s.offer, ahead: s.now.ahead });
            // What the server needs to change workouts for a while, and to pass on what it can't do.
            Object.assign(screen.running, { places: s.places || [], now: forNowTold(s.now.forNow), whole: Boolean(this.whole) });
            return screen;
        },
        picked(what) {
            for (const el of document.querySelectorAll('[data-coach-day] .home-ex')) el.classList.toggle('is-picked', Boolean(what) && el.querySelector('.home-ex__name')?.textContent.trim() === what.name);
        },

        offer(card) {
            if (card.ask || card.pause) return { offer: { ...(card.ask ? askCard(card.ask) : pauseCard()), lines: card.lines || [], on: s.now } };
            if (card.now?.days?.length) return cardForNow(s, card);
            const undo = card.finds && card.locationId ? rememberGear(card) : null;
            if (card.moves?.length) {
                const offer = movesOffer(s.now, s.workouts, card);
                return offer && { offer: { ...offer, on: s.now } };
            }
            if (!card.days?.length) return undo ? { gear: { after: s.now, undo } } : null;
            const offer = { today: card.today === true, days: card.days, lines: card.lines || [], canToday: card.canToday === true, canAlways: card.canAlways === true, notHere: card.notHere || [], on: s.now };
            offer.once = onceFor(s.now, offer);
            return withOffer(baseOf(s.now, offer), offer) ? { offer } : null;
        },

        show(offer) {
            s.offer = offer;
            setMarks(marksOf(s));
            if (offer && !offer.moves && !offer.card) showMark();
        },

        async take(offer, how) {
            if (how === 'days') return takeDays(offer);
            if (how === 'now') return offer.pause ? pausePlan(offer) : takeForNow(offer);
            const { plan, where, today, template } = s.now;
            const day = plan.days.find(d => d.key === where.today);
            const next = withOffer(baseOf(s.now, offer), offer);
            if (how === 'today') {
                if (workoutRunning() || AppState.getTodayDateString() !== today) { refresh(); return { problem: 'That workout has already started, so it stays as it is.' }; }
                const before = AppState.settings?.justToday || null;
                const after = await setJust('justToday', keepForToday({ date: today, template, rows: next.days.find(d => d.key === day.key).exercises, lines: offer.lines }));
                return { said: `Done, just for today. Next ${dayWord(day.name)} is back to normal.`, after, undo: () => setJust('justToday', before) };
            }
            if (how === 'once') {
                const { key, date, name } = offer.once;
                const its = templates().find(t => t.id === plan.days.find(d => d.key === key).templateId);
                const before = AppState.settings?.justLater || null;
                const after = await setJust('justLater', keepForLater(AppState.settings, { date, today, template: its, rows: next.days.find(d => d.key === key).exercises, lines: offer.lines }));
                return { said: `Done, just for this ${name}. After that it’s back to normal.`, after, undo: () => setJust('justLater', before) };
            }
            const gym = usualGym(s.workouts, { today });
            const r = await takeOffer(plan, next, { notHere: offer.notHere, otherGyms: otherGyms(s.workouts, gym, { today }) });
            if (!r.ok) { await freshTemplates(plan); refresh(); tell(); return { problem: r.reason === 'nothing' ? 'Your plan is already like that.' : CHANGED }; }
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

if (typeof window !== 'undefined') {
    // Changed somewhere else while an offer waits: another gym, another plan, a workout edited.
    window.addEventListener('bigsurf:data-changed', (e) => {
        if (!_s?.offer || e.detail?.why === 'own-plan') return;
        if (!readNow(_s) || _s.offer.on !== _s.now) planMoved(_s);
    });
}

/** Someone changed these on another phone: show what's really saved. */
async function freshTemplates(plan) {
    const { readRows, rowsSaved } = await import('../features/plan-changes.js');
    for (const { templateId } of plan.days) {
        const rows = await readRows(templateId);
        if (rows) rowsSaved(templateId, rows);
    }
}
