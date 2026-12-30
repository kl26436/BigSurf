// The coach's cards about days and workouts: a few days moved, another gym today,
// a trip, a sore joint. Old and new side by side, and a tap on a day shows what's
// in it. And the short questions it needs answered first, to tap instead of type.
//
// Each is an offer as the panel (coach-panel.js) shows it: card(button) is what
// it looks like, tap(value) is a tap inside it, which returns words to send or
// nothing. What taking one does is own-plan-ui.js. Nothing here saves anything.

import { dayWord, mondayOn } from '../features/moved-days.js';
import { addDaysTo, daysBetweenDates } from '../features/plan-days.js';
import { muscleFor } from '../features/muscle-map.js';
import { escapeAttr, escapeHtml } from './ui-helpers.js';
import { musclePicHtml } from './muscle-pictures.js';
import { workoutTypePicHtml } from './workout-type-picture.js';

const TITLE = 'Nothing has changed yet';
const listed = (words) => (words.length > 1 ? `${words.slice(0, -1).join(', ')} and ${words.at(-1)}` : words[0] || '');
const NUMBERS = ['', 'it', 'both', 'all three', 'all four', 'all five', 'all six', 'all seven', 'all eight', 'all nine'];

const say = (date, how) => new Date(`${date}T12:00:00`).toLocaleDateString('en-US', how);
const weekday = (date) => say(date, { weekday: 'long' });
/** Within a week a weekday says enough. */
const near = (date, today) => (daysBetweenDates(today, date) < 7 ? weekday(date) : say(date, { month: 'long', day: 'numeric' }));

/** open: its key when a tap unfolds it. more: the rows it unfolds to, null while it's folded. page: a workout that can be opened from there */
function rowHtml({ when = null, pic = '', name, sub = '', was = '', plain = false, moved = false, open = '', more = null, page = '' }) {
    const inside = `
        ${when === null ? '' : `<span class="coach-day__when">${escapeHtml(when)}</span>`}
        ${pic}
        <span class="coach-day__name${plain ? ' coach-day__name--rest' : ''}">${escapeHtml(name)}${sub ? `<small class="coach-day__sub">${escapeHtml(sub)}</small>` : ''}</span>
        <span class="coach-day__was">${escapeHtml(was)}</span>`;
    const is = moved ? ' is-moved' : '';
    if (!open) return `<li class="coach-day${is}">${inside}</li>`;
    return `<li>
        <button type="button" class="coach-day coach-day--open${is}" data-do="card-${escapeAttr(open)}" aria-expanded="${Boolean(more)}">${inside}<i class="fas fa-chevron-${more ? 'up' : 'down'}" aria-hidden="true"></i></button>
        ${more ? `<div class="coach-day__in">${page ? `<button type="button" class="btn btn-text btn-sm" data-do="card-page-${escapeAttr(page)}">Open the workout <i class="fas fa-chevron-right" aria-hidden="true"></i></button>` : ''}${listHtml(more)}</div>` : ''}
    </li>`;
}
const listHtml = (rows, short = false) => `<ul class="coach-days${short ? ' coach-days--short' : ''}">${rows.map(rowHtml).join('')}</ul>`;

/** One row unfolded at a time, so the buttons stay near. */
function folding(openPage) {
    let open = null;
    return {
        tap(value) {
            if (value.startsWith('page-')) openPage?.(value.slice(5)); else open = open === value ? null : value;
        },
        /** @param {string} key @param {() => Array} rows */
        row: (key, rows, page = '') => ({ open: key, more: open === key ? rows() : null, page }),
    };
}
const cardHtml = (title, body, foot, buttons) => `
    <div class="coach-panel__card">
        <b class="coach-panel__card-title">${title}</b>
        ${body}
        ${foot ? `<p>${escapeHtml(foot)}</p>` : ''}
        <div class="coach-panel__card-actions">${buttons}</div>
    </div>`;

const picOf = (name) => musclePicHtml(muscleFor(name)?.key || '');
const changed = (r) => Boolean(r.was || r.lighter || (r.on && r.wasOn !== undefined));

/** As the workout's own page says it. */
const sets = (r) => (r.sets && r.reps ? `${r.sets} ${r.sets === 1 ? 'set' : 'sets'} of ${r.reps}` : '');

/** One exercise: what it is now, and what it was. */
function exerciseRow(r, heaviest) {
    const row = (sub, was) => ({ pic: picOf(r.name), name: r.name, sub: [sets(r), sub].filter(Boolean).join(', '), was });
    if (r.lighter && !r.was) {
        const weight = heaviest(r.name, r);
        return weight ? row(`${weight.now} ${weight.unit}`, `was ${weight.was} ${weight.unit}`) : row(`${r.lighter}% lighter`, 'was your usual');
    }
    return row(r.unsure ? 'not sure it’s there' : r.on && r.equipment ? `on ${r.equipment}` : '', r.was ? `was ${r.was}` : r.on && r.wasOn ? `was on ${r.wasOn}` : 'stays');
}
const outRow = (name) => ({ pic: picOf(name), name, was: 'left out', plain: true });
/** A workout that's as it is in the plan. */
const plainRows = (rows) => rows.map(r => ({ pic: picOf(r.name), name: r.name, sub: sets(r) }));

/**
 * A few days moved, once.
 * @param {{rows: Array<{day, name, pic, was, moved, exercises: Array, page: string}>, foot: string, week: boolean}} offer
 * @param {(templateId: string) => void} openPage
 */
export function movesCard({ rows, foot, week }, openPage) {
    const fold = folding(openPage);
    return {
        tap: fold.tap,
        card: (button) => cardHtml(TITLE, listHtml(rows.map((r, i) => ({
            when: r.day, pic: r.pic, name: r.name, was: r.was, moved: r.moved, plain: !r.pic, ...(r.exercises.length ? fold.row(String(i), () => plainRows(r.exercises), r.page) : {}),
        }))), foot, button('no', 'Leave it') + button('days', week ? 'Change this week' : 'Change these days', true)),
    };
}

/**
 * @param {object} now - what the coach sent: { why, until, gym?, joint?, lighter?, askOn?, days: [{ key, name, rows, out }] }
 * @param {{plan: object, ahead: {days: Array<{date, id, fixed?}>}, today: string, typeOf: (templateId: string) => string,
 *   heaviest: (name: string, row: object) => {was: number, now: number, unit: string}|null, openPage?: (templateId: string) => void}} at
 */
export function nowCard(now, at) {
    return { now, ...{ gym: gymCard, trip: tripCard, sore: soreCard }[now.why](now, at) };
}

function gymCard(now, { heaviest, openPage }) {
    const [day] = now.days;
    const fold = folding(openPage);
    // Each that changes, then what stays in one line.
    const shown = day.rows.filter(r => changed(r) || r.unsure);
    const rest = day.rows.filter(r => !shown.includes(r));
    const guess = day.rows.some(r => r.unsure);
    return {
        said: 'Done, just for today. Start light on the ones that are new to you.',
        tap: fold.tap,
        card: (button) => cardHtml(TITLE, listHtml([
            ...shown.map(r => exerciseRow(r, heaviest)), ...day.out.map(outRow),
            ...(rest.length ? [{ name: rest.map(r => r.name).join(', '), was: rest.length > 1 ? 'stay' : 'stays', plain: true, ...fold.row('rest', () => plainRows(rest)) }] : []),
        ]), guess ? 'Something not there? Tell me and I’ll change it.' : 'Just today. Your plan stays as it is.',
            button('no', 'Leave it') + button('now', 'Use this today', true)),
    };
}

/** The workouts of the coming days that this is about, with their dates. */
const comingUp = (now, { plan, ahead }) => ahead.days.filter(d => d.date <= now.until && d.fixed !== 'done').flatMap((d) => {
    const its = plan.days.find(p => p.templateId === d.id);
    return its ? [{ date: d.date, its, day: now.days.find(x => x.key === its.key) || null }] : [];
});

/** What a day holds. One that stays as it is can be opened; the page would show the usual exercises of one that changes. */
function unfolds(fold, key, { its, day }, heaviest) {
    if (day && (day.out.length || day.rows.some(changed))) return fold.row(key, () => [...day.rows.map(r => exerciseRow(r, heaviest)), ...day.out.map(outRow)]);
    const rows = its.exercises || day?.rows || [];
    return rows.length ? fold.row(key, () => plainRows(rows), its.templateId || '') : {};
}

function tripCard(now, at) {
    const { today, typeOf, heaviest, openPage } = at;
    const back = daysBetweenDates(today, now.until) < 7 ? weekday(addDaysTo(now.until, 1)) : near(addDaysTo(now.until, 1), today);
    const coming = comingUp(now, at);
    const fold = folding(openPage);
    const howMany = (day) => {
        const n = day ? day.rows.filter(changed).length + day.out.length : 0;
        return n ? `${n} of ${day.rows.length + day.out.length} ${n > 1 ? 'change' : 'changes'}` : 'stays';
    };
    return {
        said: `Done, through ${near(now.until, today)}. ${back} is back to normal.`,
        tap: fold.tap,
        card(button) {
            const rows = coming.map((c, i) => ({ when: dayWord(c.date, today), pic: workoutTypePicHtml(typeOf(c.its.templateId)), name: c.its.name, was: howMany(c.day), ...unfolds(fold, String(i), c, heaviest) }));
            return cardHtml(TITLE, listHtml([...rows, { when: back, name: 'Back to normal', was: 'by itself', plain: true }]), 'Tap a day to see its exercises.',
                button('no', 'Leave it') + button('now', 'Use this for the trip', true));
        },
    };
}

function soreCard(now, at) {
    const { today, typeOf, heaviest, openPage } = at;
    const fold = folding(openPage);
    const seen = new Set();
    const coming = comingUp(now, at).filter(c => !seen.has(c.its.key) && seen.add(c.its.key));
    const days = [...coming, ...now.days.filter(d => !seen.has(d.key)).map(day => ({ date: null, its: day, day }))];
    const rows = () => days.flatMap(({ date, its, day }, i) => {
        const when = date ? say(date, { weekday: 'short' }) : '';
        if (!day) return [{ when, pic: workoutTypePicHtml(typeOf(its.templateId)), name: its.name, was: 'stays', ...unfolds(fold, String(i), { its, day }, heaviest) }];
        return [...day.rows.filter(changed).map(r => exerciseRow(r, heaviest)), ...day.out.map(outRow)].map((r, n) => ({ when: n ? '' : when, ...r }));
    });
    const swaps = now.days.reduce((n, d) => n + d.rows.filter(r => r.was).length, 0);
    const out = now.days.some(d => d.out.length);
    const thisWeek = now.until <= addDaysTo(mondayOn(today), 6);
    const ask = thisWeek ? 'I’ll ask how it is on Monday.' : `I’ll ask how it is on ${say(now.askOn, { weekday: 'long', month: 'long', day: 'numeric' })}.`;
    const long = say(now.until, { weekday: 'long', month: 'long', day: 'numeric' });
    const label = now.lighter ? 'Go lighter' : out || !NUMBERS[swaps] ? 'Use this instead' : `Swap ${NUMBERS[swaps]}`;
    return {
        said: thisWeek ? `Done, just for this week. ${ask}` : `Done, through ${long}. ${ask}`,
        tap: fold.tap,
        card: (button) => cardHtml(TITLE, listHtml(rows(), true), `${thisWeek ? 'Just this week.' : `Through ${long}.`} ${ask}`, button('no', 'Leave it') + button('now', label, true)),
    };
}

// ── What it has to know first ────────────────────────────────────────

const chip = (value, label, on) => `<button type="button" class="chip${on ? ' active' : ''}" data-do="card-${value}" aria-pressed="${on}">${escapeHtml(label)}</button>`;
const goOn = (label, ready) => `<button type="button" class="btn btn-primary btn-sm" data-do="card-go" ${ready ? '' : 'disabled'}>${label}</button>`;

/** The words are functions/for-now.js#GEAR, which the coach passes on. */
const GEAR = [['dumbbells', 'Dumbbells'], ['bench', 'A bench'], ['cables', 'Cables'], ['barbells', 'Barbells and a rack'], ['bands', 'Bands'], ['kettlebells', 'Kettlebells'], ['pull-up bar', 'A pull-up bar'], ['chest press', 'Chest press'], ['pulldown', 'Pulldown'], ['row machine', 'Row machine'], ['leg machines', 'Leg machines']];
const WITH_YOU = ['dumbbells', 'bench', 'bands', 'kettlebells', 'cables', 'barbells', 'pull-up bar'];
const inWords = (thing) => ({ bench: 'a bench', 'barbells': 'barbells and a rack', 'pull-up bar': 'a pull-up bar', 'chest press': 'a chest press machine', pulldown: 'a pulldown', 'row machine': 'a row machine' }[thing] || thing);
const SIGNS = [['swollen', 'Swollen', 'is swollen'], ['numb', 'Numb', 'feels numb'], ['locks', 'Locks or gives way', 'locks or gives way'], ['fall', 'From a fall', 'got hurt in a fall']];

/** @param {{what: 'seen'|'gear'|'pain', gym?: string, joint?: string}} ask */
export const askCard = (ask) => ({ asks: true, ...(ask.what === 'pain' ? painForm(ask) : gearForm(ask)) });

function gearForm({ what }) {
    const picked = new Set();
    const all = what === 'seen' ? GEAR : GEAR.filter(([v]) => WITH_YOU.includes(v));
    const words = () => listed(all.filter(([v]) => picked.has(v)).map(([v]) => inWords(v)));
    return {
        tap(value) {
            if (value === 'go') return picked.size ? (what === 'seen' ? `There ${picked.size === 1 && !/s$/.test([...picked][0]) ? 'is' : 'are'} ${words()}` : `I’ll only have ${words()}`) : undefined;
            const thing = all[Number(value)]?.[0];
            if (!picked.delete(thing)) picked.add(thing);
            return undefined;
        },
        card: (button) => cardHtml(what === 'seen' ? 'Tap what’s there' : 'Tap what you’ll have',
            `<div class="chips chips--wrap">${all.map(([v, label], i) => chip(i, label, picked.has(v))).join('')}</div>`,
            `You’ll see the workout${what === 'seen' ? '' : 's'} before anything changes.`, button('no', 'Leave it') + goOn(what === 'seen' ? 'Show me the workout' : 'Show me', picked.size > 0)),
    };
}

function painForm({ joint }) {
    let score = null;
    let worse = null;
    const signs = new Set();
    return {
        tap(value) {
            if (value === 'yes' || value === 'no') worse = value === 'yes';
            else if (value === 'go') {
                const how = score === null ? '' : `${score} out of 10${worse === null ? '' : worse ? ', and worse the next morning' : ', fine the next morning'}`;
                const sign = SIGNS.filter(([v]) => signs.has(v)).map(([, , words]) => words);
                return [how, sign.length ? `My ${joint} ${listed(sign)}` : ''].filter(Boolean).join('. ') || undefined;
            } else if (SIGNS.some(([v]) => v === value)) { if (!signs.delete(value)) signs.add(value); } else score = Number(value);
            return undefined;
        },
        card: (button) => cardHtml('Before I change anything', `
            <p class="coach-ask__q">How bad is it while you lift?</p>
            <p>0 is fine, 10 is the worst</p>
            <div class="coach-ask__score">${Array.from({ length: 11 }, (_, n) => chip(n, String(n), n === score)).join('')}</div>
            <p class="coach-ask__q">Still worse the next morning?</p>
            <div class="chips chips--wrap">${chip('yes', 'Yes', worse === true)}${chip('no', 'No', worse === false)}</div>
            <p class="coach-ask__q">Any of these?</p>
            <div class="chips chips--wrap">${SIGNS.map(([v, label]) => chip(v, label, signs.has(v))).join('')}</div>`,
        '', button('no', 'Leave it') + goOn('Show me', score !== null || signs.size > 0)),
    };
}

/** A warning sign: no swaps, only a break until it's been looked at. */
export const pauseCard = () => ({
    pause: true, tap: () => {}, said: 'Your plan is paused. Start it again on the Plan page when you’re ready.',
    card: (button) => cardHtml(TITLE, '', 'No new weeks are set up while it’s paused. You can start it again whenever you’re ready.', button('no', 'Leave it') + button('now', 'Pause my plan', true)),
});
