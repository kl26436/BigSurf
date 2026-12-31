// "Use something else today": the sheet behind Swap exercise while lifting.
// Three picks and a reason. Someone's on it changes today only; bored of it
// changes the plan too; it hurts asks how much first (program-path.js#painStep).
//
// What to offer and what the row looks like: features/session-swap.js.
// The slot itself: active-workout-ui.js#swapInSession. The plan:
// features/plan-changes.js, the same writes as the Plan page, so a change made
// here shows there and can be put back.

import { AppState } from '../utils/app-state.js';
import { escapeHtml, escapeJsArg, formatSet, showNotification } from '../ui/ui-helpers.js';
import { openSheet, closeSheet } from '../ui/sheet.js';
import { once } from '../ui/busy.js';
import { loggedMachine } from '../data/equipment-row.js';
import { rowName } from '../features/exercise-pool.js';
import { findInLibrary } from '../features/exercise-taxonomy.js';
import { recentlyOut, extrasFor } from '../features/exercise-clock.js';
import { painStep, PAIN } from '../features/program-path.js';
import { noteHurt, forgetHurt, answerNextDay, painNotesNow, toAskAbout } from '../features/pain-notes.js';
import { REASONS, NOT_HERE, WHY, changesPlan, nameInPlan, turnsPartner, somethingElse, switchLine, standInRow, lastBestSet } from '../features/session-swap.js';
import { thingFor } from '../features/gym-finds.js';
import { usualGym } from '../features/gym-profile.js';
import { gymIdOf, rememberFind, unsureLine } from '../ui/gear-note.js';
import { saveWorkoutData } from '../data/data-manager.js';
import { renderActiveWorkout, savedWorkoutNow, savedRowOf, swapInSession, awReplaceExercise, awCreateAndReplaceExercise, exerciseResultsHTML, awSelectEquipment, awNextExercise, awFinishWorkout } from './active-workout-ui.js';

const SHEET_ID = 'aw-swap-sheet';
const lc = (s) => String(s || '').trim().toLowerCase();

/** The open sheet: { exercise, name, saved, planRow, partner, usual, rules, options, reason, inPlan, score, warning, asked, other } */
let _s = null;
let _sheet = null;

const placeOf = (exercise) => (AppState.currentWorkout?.exercises || []).indexOf(exercise);
const gymNow = () => {
    const at = AppState.savedData?.location;
    return (typeof at === 'object' ? at?.name : at) || null;
};

/**
 * @param {number} idx
 * @param {{hurt?: object|null}} [opts] - hurt: the note from last time, when the next morning was worse
 */
export async function openSomethingElse(idx, { hurt = null } = {}) {
    const exercise = AppState.currentWorkout?.exercises?.[idx];
    if (!exercise) return;
    const planRow = savedRowOf(exercise);
    const standingIn = typeof exercise._inPlanAs === 'string' ? exercise._inPlanAs : null;
    const own = standingIn && (lc(standingIn) === lc(rowName(planRow)) ? planRow : planRow?.alternates?.find(a => lc(a?.name) === lc(standingIn)));
    const s = _s = {
        exercise, planRow, name: rowName(exercise), saved: savedWorkoutNow(), standingIn,
        usual: standingIn ? { name: standingIn, equipment: own?.equipment || null, equipmentId: own?.equipmentId || null } : null,
        partner: standingIn ? null : turnsPartner(exercise, planRow),
        rules: null, options: [], reason: hurt ? 'hurts' : null, inPlan: false,
        score: hurt ? hurt.score : null, warning: false, asked: !!hurt, other: false, query: '',
    };
    if (hurt) s.inPlan = byDefault(s);
    _sheet = openSheet({
        id: SHEET_ID, title: 'Use something else today', subtitle: s.name, bodyHTML: '', size: 'tall',
        search: { placeholder: 'Search all exercises…', autofocus: false, onInput: (q) => { s.query = q.trim(); draw(); _sheet.body.scrollTop = 0; } },
        onClose: () => { if (_s === s) _s = null; },
    });
    draw();
    try {
        const rules = await loadRules(s);
        if (_s !== s) return;
        s.rules = rules;
    } catch (e) {
        console.error('❌ Swap suggestions failed:', e);
        if (_s !== s) return;
        s.failed = true;
    }
    pickOptions();
    draw();
}

/** Bored of it or it hurts goes in the plan too, unless this is only standing in for today. Not here does at the gym the plan is for. */
const byDefault = (s) => !!s.planRow && !s.standingIn && changesPlan(s.reason) && (s.reason !== 'missing' || atUsualGym(s));
const atUsualGym = (s) => lc(usualGym(s.rules?.workouts || [], { today: AppState.getTodayDateString() }) || gymNow()) === lc(gymNow());

/** What this exercise needs that nobody said this gym has; null for anything else, or with no saved gym to remember it for. */
function inDoubt(s) {
    const thing = s.rules && !s.exercise.equipment ? thingFor(s.name) : null;
    return thing && s.rules.finds?.[thing] !== 'yes' && gymIdOf(gymNow()) ? thing : null;
}

/** What fits this person at the gym they're in now. */
export async function rulesHere() {
    const [{ rulesFor }, { loadPlan }, { loadAllWorkouts }] = await Promise.all([
        import('../ui/plan-changes-ui.js'), import('../features/plan.js'), import('../data/data-manager.js'),
    ]);
    const [plan, all] = await Promise.all([loadPlan().catch(() => null), loadAllWorkouts(AppState)]);
    const today = AppState.getTodayDateString();
    const workouts = (all || []).filter(w => w?.completedAt && !w.cancelledAt);
    const rules = await rulesFor({ plan, weekPlan: AppState._weekPlan || null, templates: AppState.workoutPlans || [], workouts, today }, { location: gymNow() });
    return { ...rules, plan };
}

async function loadRules(s) {
    const rules = await rulesHere();
    return { ...rules, extras: extrasFor(rules.variety, rules.maxLearn), justOut: recentlyOut(s.planRow || {}, { log: rules.log, today: rules.today }) };
}

function pickOptions() {
    const s = _s;
    if (!s?.rules) return;
    const idx = placeOf(s.exercise);
    const others = s.rules.templates.filter(t => t.id !== s.saved?.id).flatMap(t => (t.exercises || []).map(rowName));
    s.options = somethingElse(s.exercise, { ...s.rules, recent: changesPlan(s.reason) ? s.rules.justOut : [] }, {
        reason: s.reason, partner: s.partner, usual: s.reason === 'hurts' || !s.usual ? null : s.usual, inPlan: others,
        inWorkout: (AppState.currentWorkout?.exercises || []).map(rowName),
        onMachine: loggedMachine(AppState.savedData?.exercises?.[`exercise_${idx}`], s.exercise).name,
        main: s.planRow?.role === 'primary',
    });
}

// ── Drawing ──────────────────────────────────────────────────────────

const stepNow = (s) => (s.reason === 'hurts' && (s.score != null || s.warning) ? painStep({ score: s.score || 0, warning: s.warning, nextDay: s.asked }) : null);

function optionRow(s, o, i) {
    const unit = AppState.globalUnit || 'lbs';
    const here = lastBestSet(s.rules.workouts, o.name, o.equipment);
    const last = here ? `Last time ${formatSet(here, unit, { effort: false })}`
        : lastBestSet(s.rules.workouts, o.name) ? 'New machine for you. Start light' : `New for you${o.extra && o.like ? `, like ${o.like}` : ''}. Start light`;
    const why = o.usual ? 'What your plan has' : o.turns ? `Takes turns with ${s.name}` : null;
    return `
        <button type="button" class="aw-swap-pick" onclick="awSwapPick(${i})">
            <span class="js-row__info">
                <span class="js-row__name">${escapeHtml(o.name)}</span>
                <span class="js-row__meta">${escapeHtml([o.equipment, last].filter(Boolean).join(' · '))}</span>
                ${why ? `<span class="js-row__meta">${escapeHtml(why)}</span>` : ''}
                ${o.unsure ? `<span class="js-row__meta">${escapeHtml(unsureLine(o))}</span>` : ''}
            </span>
            <i class="fas fa-chevron-right" aria-hidden="true"></i>
        </button>`;
}

function listHTML(s) {
    if (s.failed) return '<p class="aw-swap-line">Couldn’t load suggestions. Search still works.</p>';
    if (!s.rules) return '<p class="aw-swap-line"><i class="fas fa-spinner fa-spin" aria-hidden="true"></i> Finding what does the same job here</p>';
    if (!s.options.length) return '<p class="aw-swap-line">Nothing else here does the same job. Search for the one you want.</p>';
    return `<div class="group">${s.options.map((o, i) => optionRow(s, o, i)).join('')}</div>`;
}

/** What they typed, in the whole library. Takes the place of the suggestions while there's something in the search. */
function foundHTML(s) {
    const found = exerciseResultsHTML(s.query, 'awSwapFound');
    return `
        <p class="aw-swap-line">${goesInPlan(s) ? 'Changes your plan too' : 'Just today'}</p>
        ${found || '<div class="empty-state-compact"><p>No exercises match</p></div>'}
        <button type="button" class="btn btn-secondary btn-block aw-swap-new" onclick="awSwapNew('${escapeJsArg(s.query)}')"><i class="fas fa-plus" aria-hidden="true"></i> Create “${escapeHtml(s.query)}”</button>`;
}

/** What happens to the plan, with the switch when it's theirs to choose. */
function planHTML(s, step) {
    if (step?.do === 'swap') {
        return `<p class="aw-swap-line">${escapeHtml(s.planRow && !s.standingIn
            ? `What you pick takes its place from now on. ${s.name} won’t be suggested again unless you allow it on the Plan page.`
            : `${s.name} won’t be suggested again unless you allow it on the Plan page.`)}</p>`;
    }
    if (!s.planRow || (s.standingIn && s.reason === 'hurts')) return '';
    return `
        <div class="aw-swap-switch">
            <span id="aw-swap-switch-label">Change it in my plan too</span>
            <button type="button" class="toggle ${s.inPlan ? 'on' : ''}" aria-pressed="${s.inPlan}" aria-labelledby="aw-swap-switch-label" onclick="awSwapInPlan()"></button>
        </div>
        <p class="aw-swap-line">${escapeHtml(switchLine({ from: s.standingIn || s.name, inPlan: s.inPlan }))}</p>`;
}

function painHTML(s, step) {
    const scores = Array.from({ length: 11 }, (_, n) => `
        <button type="button" class="chip chip--sm ${s.score === n ? 'active' : ''}" aria-pressed="${s.score === n}" onclick="awSwapScore(${n})">${n}</button>`).join('');
    return `
        ${s.asked ? '' : `
        <div class="field-label" id="aw-swap-pain-label">How bad is it while you lift? 0 is fine, 10 is the worst</div>
        <div class="aw-swap-scores" role="group" aria-labelledby="aw-swap-pain-label">${scores}</div>
        <button type="button" class="chip aw-swap-warning ${s.warning ? 'active' : ''}" aria-pressed="${s.warning}" onclick="awSwapWarning()">Swollen, numb, or it locks up</button>`}
        ${step ? `<p class="aw-swap-say" role="status">${escapeHtml(step.say)}</p>` : ''}`;
}

function footerHTML(s, step) {
    const b = (label, call, primary = false) => `<button type="button" class="sheet__action${primary ? ' sheet__action--primary' : ''}" onclick="${call}">${label}</button>`;
    const search = b('Browse by muscle', 'awSwapSearch()');
    if (s.reason !== 'hurts') return b('Close', 'awSwapClose()') + search;
    if (!step) return b('Close', 'awSwapClose()');
    if (step.do === 'stop') return b('Leave it out and move on', 'awSwapLeaveOut()') + b('Finish workout', 'awSwapFinish()', true);
    if (step.do === 'swap') return b('Leave it out and move on', 'awSwapLeaveOut()') + search;
    if (step.do === 'ease') return (s.other ? search : b('Use something else', 'awSwapOther()')) + b('Keep going, lighter', 'awSwapKeepGoing()', true);
    return b('Keep going', 'awSwapKeepGoing()', true);
}

function draw() {
    const s = _s;
    if (!s || !_sheet) return;
    const step = stepNow(s);
    const list = s.reason !== 'hurts' || step?.do === 'swap' || (step?.do === 'ease' && s.other);
    _sheet.search?.closest('.sheet__search').classList.toggle('hidden', !list);
    if (list && s.query) {
        _sheet.setBody(foundHTML(s));
        _sheet.setFooter(footerHTML(s, step));
        return;
    }
    // The button they tapped is drawn again: put the focus back on it.
    const focused = _sheet.body.contains(document.activeElement) ? document.activeElement.getAttribute('onclick') : null;
    _sheet.setBody(`
        <div class="chips aw-swap-reasons" role="group" aria-label="Why?">${[...REASONS, ...(inDoubt(s) ? [NOT_HERE] : [])].map(([k, label]) => `
            <button type="button" class="chip ${s.reason === k ? 'active' : ''}" aria-pressed="${s.reason === k}" onclick="awSwapReason('${k}')">${label}</button>`).join('')}</div>
        ${s.reason === 'hurts' ? painHTML(s, step) : ''}
        ${list ? `${listHTML(s)}${planHTML(s, step)}` : ''}`);
    _sheet.setFooter(footerHTML(s, step));
    if (focused) [..._sheet.body.querySelectorAll('[onclick]')].find(b => b.getAttribute('onclick') === focused)?.focus({ preventScroll: true });
}

// ── Taps ─────────────────────────────────────────────────────────────

export function awSwapReason(reason) {
    const s = _s;
    if (!s) return;
    s.reason = s.reason === reason ? null : reason;
    s.inPlan = byDefault(s);
    Object.assign(s, { score: null, warning: false, asked: false, other: false });
    pickOptions();
    draw();
}
export function awSwapScore(n) { if (_s) { Object.assign(_s, { score: n, other: false }); draw(); } }
export function awSwapWarning() { if (_s) { _s.warning = !_s.warning; draw(); } }
export function awSwapInPlan() { if (_s) { _s.inPlan = !_s.inPlan; draw(); } }
export function awSwapOther() { if (_s) { _s.other = true; draw(); } }
export function awSwapClose() { closeSheet(SHEET_ID); }

export function awSwapPick(i) {
    const option = _s?.options?.[i];
    if (option) once('aw-swap', () => pickSomethingElse(_s, option));
}

/** The whole library, with the same answers still counting. */
export function awSwapSearch() {
    const s = _s;
    if (!s) return;
    const idx = placeOf(s.exercise);
    awSwapClose();
    if (idx < 0) return;
    awReplaceExercise(idx, {
        subtitle: `${goesInPlan(s) ? 'Changes your plan too' : 'Just today'} · in place of ${s.name}`,
        onPick: (record) => once('aw-swap', () => pickSomethingElse(s, { ...record, name: rowName(record) })),
    });
}

/** One from the search. */
export function awSwapFound(name) {
    const s = _s;
    if (!s) return;
    const record = findInLibrary(name, AppState.exerciseDatabase || []) || { name };
    once('aw-swap', () => pickSomethingElse(s, { ...record, name }));
}

export function awSwapNew(query) {
    const s = _s;
    const idx = s ? placeOf(s.exercise) : -1;
    if (idx < 0) return;
    awSwapClose();
    awCreateAndReplaceExercise(idx, query, (record) => once('aw-swap', () => pickSomethingElse(s, { ...record, name: rowName(record) })));
}

/** What to write down about the pain; null when there's nothing worth keeping. */
function hurtOf(s) {
    if (s.reason !== 'hurts' || s.asked || (!s.warning && (s.score ?? 0) <= PAIN.fine)) return null;
    return { name: s.name, score: s.score ?? 0, warning: s.warning, leaveOut: s.warning || s.score > PAIN.ease };
}
async function writeHurt(hurt) {
    if (!hurt) return;
    try {
        await noteHurt(hurt, { leaveOut: hurt.leaveOut });
    } catch (e) {
        console.error('❌ Pain note failed:', e);
        showNotification("Couldn't save that it hurts. Tell the coach, so it isn't suggested again", 'warning');
    }
}
const wasLeftOut = (name) => painNotesNow().avoid.names.some(n => lc(n) === lc(name));

const goesInPlan = (s) => !!s.planRow && !(s.standingIn && s.reason === 'hurts') && (s.inPlan || hurtOf(s)?.leaveOut === true);

/** The workout's own list of what it started with, so a planned change isn't asked about again at the end. */
function renameAtStart(from, to) {
    const row = (AppState.savedData?.initialTemplateSnapshot?.exercises || []).find(r => lc(rowName(r)) === lc(from));
    if (row) Object.assign(row, { name: to, machine: to });
}

/**
 * Swap it now, and in the plan when they said so.
 * @param {object} s - the sheet's answers
 * @param {{name: string, equipment?: string|null, turns?: boolean, usual?: boolean}} option
 */
export async function pickSomethingElse(s, option) {
    const idx = placeOf(s.exercise);
    if (idx < 0 || !option?.name) { awSwapClose(); return; }
    const { exercise, planRow, name } = s;
    const hurt = hurtOf(s);
    const forGood = goesInPlan(s) && !option.usual && (!option.turns || hurt?.leaveOut === true);
    const atStart = s.standingIn || name;
    const setsDone = (AppState.savedData.exercises?.[`exercise_${idx}`]?.sets || []).some(x => x?.completed);

    const row = standInRow(exercise, option, { library: AppState.exerciseDatabase || [] });
    let closed = {};
    if (!planRow) {
        if (exercise._inPlanAs === false) row._inPlanAs = false;
        if (exercise._addedLive) row._addedLive = true;
    } else if (option.turns) {
        if (lc(option.name) === lc(rowName(planRow))) delete row.variantOf;
        else row.variantOf = rowName(planRow);
        closed = { _inPlanAs: false };
    } else if (forGood || option.usual) {
        closed = { _inPlanAs: false };
        if (forGood) row.rotatedAt = AppState.getTodayDateString(); // "New for you" on the lift screen
    } else if (setsDone) {
        // The one with sets done is still the planned one; this is extra today.
        closed = { _inPlanAs: atStart };
        delete row.variantOf;
        row._inPlanAs = false;
    } else {
        row._inPlanAs = atStart;
    }
    // A machine that's taken or isn't here: the finish screen says it was for today (completion-switches.js).
    if (planRow && !forGood && !option.usual && !option.turns && ['busy', 'missing', null].includes(s.reason)) {
        const had = loggedMachine(AppState.savedData.exercises?.[`exercise_${idx}`], exercise);
        if (!exercise.variantOf) row._switch = { planned: atStart, from: exercise._switch?.from ?? had.name, fromId: exercise._switch?.fromId ?? had.id };
        const done = (AppState.savedData.exercises?.[`exercise_${idx}`]?.sets || []).filter(x => x?.completed && x.type !== 'warmup').length;
        const left = (Number(exercise.sets) || 3) - done;
        if (done && left > 0) row.sets = left;
    }

    awSwapClose();
    const slot = swapInSession(idx, row, closed);
    const renamed = planRow && (forGood || option.turns);
    if (renamed) renameAtStart(atStart, option.name);

    let plan = null;
    const allowed = !wasLeftOut(name);
    if (forGood) {
        try {
            plan = await changePlan(s, option, hurt);
        } catch (e) { console.error('❌ Plan change failed:', e); }
        if (!plan) {
            // Today still works; the plan just doesn't know.
            renameAtStart(option.name, atStart);
            if (slot.kept) {
                const old = AppState.currentWorkout?.exercises?.[slot.at - 1];
                if (old) old._inPlanAs = atStart;
                row._inPlanAs = false;
            } else row._inPlanAs = atStart;
        }
    }
    await writeHurt(hurt);
    const missing = s.reason === 'missing' ? inDoubt(s) : null;
    const gymId = gymIdOf(gymNow());
    let found = null;
    if (missing) {
        try { found = { was: await rememberFind(gymId, missing, 'no') }; } catch (e) { console.error('❌ Gym answer failed:', e); }
    }
    if (renamed || forGood) saveWorkoutData(AppState);
    renderActiveWorkout();

    const undo = async () => {
        if (!slot.undo()) { showNotification(`You’ve done a set of ${option.name}, so it stays`, 'warning'); return; }
        if (renamed && (plan || option.turns)) { renameAtStart(option.name, atStart); saveWorkoutData(AppState); }
        try {
            if (plan) await plan.undo();
            if (hurt) await forgetHurt(name, { allow: allowed });
            if (found) await rememberFind(gymId, missing, found.was);
            renderActiveWorkout();
            showNotification(`Back to ${name}`, 'success', 1500);
        } catch (e) {
            console.error('❌ Undo failed:', e);
            showNotification(`Back to ${name} today. Your plan still has ${option.name}`, 'warning');
        }
    };
    const said = forGood && !plan ? `${option.name} for today. Couldn't change your plan, so try that on the Plan page`
        : plan ? `${option.name} is in, and in your plan too` : planRow && !option.usual ? `${option.name} for today` : `${option.name} is in`;
    showNotification(said, forGood && !plan ? 'warning' : 'success', null, { label: 'Undo', onClick: undo });
}

/**
 * A swap the coach suggested and the person applied: today only.
 * @param {number} idx
 * @param {{name: string, equipment?: string|null}} to
 * @returns {Promise<{name: string, kept: number, asking?: boolean}|null>} kept: sets already done on the one it replaces
 */
export async function swapForToday(idx, { name, equipment = null }) {
    const exercise = AppState.currentWorkout?.exercises?.[idx];
    if (!exercise || !name) return null;
    const known = findInLibrary(name, AppState.exerciseDatabase || []);
    const to = known ? rowName(known) : name;
    const kept = (AppState.savedData.exercises?.[`exercise_${idx}`]?.sets || []).filter(x => x?.completed).length;
    const machine = equipment ? machineCalled(equipment) : null;
    if (lc(to) === lc(rowName(exercise))) {
        // The same exercise on another machine: the same path as picking it by hand.
        if (!equipment) return null;
        const on = machine?.name || equipment;
        await awSelectEquipment(idx, on, machine?.id || null);
        const rows = AppState.currentWorkout?.exercises || [];
        const at = [idx + 1, idx].find(i => rows[i] && lc(loggedMachine(AppState.savedData.exercises?.[`exercise_${i}`], rows[i]).name) === lc(on));
        // The machine does several exercises, so they're being asked which.
        if (at === undefined) return { name: on, kept, asking: true };
        return { name: `${rowName(rows[at])} on ${on}`, kept: at > idx ? kept : 0 };
    }
    await pickSomethingElse({
        exercise, name: rowName(exercise), planRow: savedRowOf(exercise), saved: savedWorkoutNow(), reason: 'busy', inPlan: false,
        standingIn: typeof exercise._inPlanAs === 'string' ? exercise._inPlanAs : null,
    }, { name: to, equipment: machine?.name || equipment, equipmentId: machine?.id || null });
    return { name: to, kept };
}

/** Two gyms can have a machine with the same name: the one here first. */
function machineCalled(name) {
    const same = (AppState._cachedEquipment || []).filter(e => lc(e?.name) === lc(name));
    return same.find(e => (e.locations || []).some(l => lc(l) === lc(gymNow()))) || same[0] || null;
}

/** The saved workout, through the same writes as the Plan page. Returns what undoes it. */
async function changePlan(s, option, hurt) {
    const { changeNow, undoWeekChange, setTurns } = await import('../features/plan-changes.js');
    const { exercise, planRow, saved } = s;
    const planned = nameInPlan(exercise);
    if (exercise.variantOf && option.turns) {
        // This half hurts, and its partner is already the plan's own row.
        const before = planRow.alternates || null;
        return (await setTurns(saved.id, planned)) ? { undo: () => setTurns(saved.id, planned, before) } : null;
    }
    const code = hurt || s.reason === 'hurts' ? 'hurts' : s.reason === 'bored' ? 'asked' : 'picked';
    const done = await changeNow(saved.id, planned, option, {
        kind: exercise.variantOf && !s.standingIn ? 'turns' : 'swap', code, why: WHY[s.reason] || 'you picked it', main: planRow.role === 'primary',
    });
    return done ? { undo: () => undoWeekChange(done.week, done.change, { hold: false }) } : null;
}

export function awSwapKeepGoing() {
    const s = _s;
    if (!s) return;
    const hurt = hurtOf(s);
    awSwapClose();
    writeHurt(hurt);
}

/** Written down and left out from now on; the plan gets something else for it on Sunday. */
async function leaveOut(s) {
    const { exercise, planRow, name, saved } = s;
    const hurt = hurtOf(s) || { name, score: s.score ?? 0, warning: s.warning, leaveOut: true };
    const allowed = !wasLeftOut(name);
    let back = null;
    await writeHurt(hurt);
    if (planRow && !s.standingIn) {
        try {
            const { markExercise, setTurns } = await import('../features/plan-changes.js');
            const planned = nameInPlan(exercise);
            if (exercise.variantOf) {
                const before = planRow.alternates || null;
                if (await setTurns(saved.id, planned)) back = () => setTurns(saved.id, planned, before);
            } else {
                const before = Object.fromEntries(['keep', 'change', 'holdUntil'].filter(k => planRow[k] != null).map(k => [k, planRow[k]]));
                if (await markExercise(saved.id, planned, { change: 'hurts' })) back = () => markExercise(saved.id, planned, before);
            }
        } catch (e) { console.error('❌ Plan mark failed:', e); }
    }
    return async () => {
        try {
            await forgetHurt(name, { allow: allowed });
            await back?.();
            showNotification(`${name} can be picked again`, 'success', 1500);
        } catch (e) {
            console.error('❌ Undo failed:', e);
            showNotification("Couldn't undo it — try again", 'error');
        }
    };
}

export function awSwapLeaveOut() {
    const s = _s;
    if (!s) return;
    once('aw-swap', async () => {
        awSwapClose();
        awNextExercise();
        const undo = await leaveOut(s);
        showNotification(`${s.name} is left out from now on`, 'success', null, { label: 'Undo', onClick: undo });
    });
}

export function awSwapFinish() {
    const s = _s;
    if (!s) return;
    once('aw-swap', async () => {
        awSwapClose();
        await leaveOut(s);
        awFinishWorkout();
    });
}

/** "Was it worse the next morning?" Asked once, on the lift screen. */
export function awNextMorning(idx, worse) {
    const exercise = AppState.currentWorkout?.exercises?.[idx];
    const hurt = exercise && toAskAbout(painNotesNow(), rowName(exercise), AppState.getTodayDateString());
    if (!hurt) return;
    once('aw-next-morning', async () => {
        try { await answerNextDay(hurt, worse); } catch (e) { console.error('❌ Pain note failed:', e); }
        renderActiveWorkout();
    });
    if (worse) openSomethingElse(idx, { hurt });
    else showNotification('Good. Carry on', 'success', 1500);
}

/** Keep this in my plan, or stop keeping it. */
export function awKeepInPlan(idx) {
    const exercise = AppState.currentWorkout?.exercises?.[idx];
    const row = savedRowOf(exercise);
    const saved = savedWorkoutNow();
    if (!row || !saved) return;
    once('aw-keep', async () => {
        try {
            const { markExercise } = await import('../features/plan-changes.js');
            const keep = row.keep !== true;
            if (!(await markExercise(saved.id, rowName(row), keep ? { keep: true } : null))) throw new Error('exercise not found');
            showNotification(keep ? `${rowName(row)} stays in your plan` : `${rowName(row)} follows the plan again`, 'success', 2000);
        } catch (e) {
            console.error('❌ Keep failed:', e);
            showNotification("Couldn't save it — try again", 'error');
        }
    });
}

if (typeof window !== 'undefined') {
    window.awSwapReason = awSwapReason;
    window.awSwapScore = awSwapScore;
    window.awSwapWarning = awSwapWarning;
    window.awSwapInPlan = awSwapInPlan;
    window.awSwapOther = awSwapOther;
    window.awSwapClose = awSwapClose;
    window.awSwapPick = awSwapPick;
    window.awSwapSearch = awSwapSearch;
    window.awSwapFound = awSwapFound;
    window.awSwapNew = awSwapNew;
    window.awSwapKeepGoing = awSwapKeepGoing;
    window.awSwapLeaveOut = awSwapLeaveOut;
    window.awSwapFinish = awSwapFinish;
}
