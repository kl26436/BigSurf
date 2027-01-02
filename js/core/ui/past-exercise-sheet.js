// One exercise of a past workout, opened from its picture: type over its sets,
// move them to the exercise they really were, change the machine. Closing the
// sheet any way keeps it all, with one Undo.
// The rules are features/past-workout.js; saving is workout/past-workout-save.js.

import { AppState } from '../utils/app-state.js';
import { equipBaseIn, openSharedAddExerciseSheet, openSharedEquipmentSheet } from '../workout/active-workout-ui.js';
import { barText, openBarSheet } from '../workout/bar-sheet.js';
import { isRunning, savePastWorkout, workoutIdOf } from '../workout/past-workout-save.js';
import { setRowEquipment } from '../data/equipment-row.js';
import { setWithBase } from '../data/starting-weight.js';
import { isBarbell } from '../features/barbell.js';
import { sameMachine } from '../features/progression.js';
import {
    boxesOf, isBlank, isDone, moveSets, moveSetsToMachine, newRow, patchFor, rowsChanged, rowsOf, typedSet, unitForSets,
} from '../features/past-workout.js';
import { pickExerciseFor } from './move-exercise-sheet.js';
import { closeSheet, openSheet } from './sheet.js';
import { escapeAttr, escapeHtml, showNotification } from './ui-helpers.js';

const SHEET_ID = 'past-exercise';
const PICK_ID = 'exercise-pick-sheet'; // pickExerciseFor's
const KINDS = [['working', 'Normal'], ['warmup', 'Warm-up'], ['dropset', 'Drop set'], ['failure', 'To failure']];
const copy = (v) => JSON.parse(JSON.stringify(v));
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

// { workout, rows, i, had, logged, created, unit, typed: Map(set index -> boxes), open, sheet, kept }
let _s = null;

const ex = () => _s.rows[_s.i].ex;
/** The sets on show, each with its place in the saved list. */
const shown = () => ex().sets.map((set, at) => ({ set, at })).filter(({ set }) => isDone(set));

// ── Opening ─────────────────────────────────────────────────────────

function start(workout, rows, i, created = false) {
    const row = rows[i];
    const had = !!row.ex?.sets?.some(isDone) && !created;
    const logged = !!row.ex;
    row.ex ||= { sets: [], notes: '' };
    row.ex.sets = (row.ex.sets || []).filter(Boolean);
    _s = { workout, rows, i, had, logged, created, typed: new Map(), open: -1, unit: unitForSets(row.ex.sets.filter(isDone), AppState.globalUnit), kept: false };
    const s = _s;
    s.sheet = openSheet({
        id: SHEET_ID, title: row.name, subtitle: longDate(workout.date), size: 'full', bodyClass: 'past-ex', bodyHTML: bodyHtml(),
        footerHTML: '<button type="button" class="sheet__action sheet__action--primary" data-do="done">Done</button>',
        onClose: () => finish(s),
    });
    s.sheet.el.addEventListener('click', onTap);
    s.sheet.body.addEventListener('input', onType);
    s.sheet.body.addEventListener('focusin', (e) => { if (e.target.matches('.past-set__box')) e.target.select(); });
}

const longDate = (day) => new Date(`${day}T12:00:00`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

/** @param {string} which - the exercise's key in the workout, or its name */
export function openPastExercise(which) {
    const workout = window.workoutHistory?._detailWorkout;
    if (!workout) return;
    const rows = rowsOf(workout);
    const i = rows.findIndex((r) => r.key === which || r.name === which);
    if (i < 0) return;
    // It's being lifted now: its sets are changed on the lift screen.
    if (isRunning(workout)) { window.showExerciseDetail?.(rows[i].name); return; }
    start(workout, rows, i);
}

export function addPastExercise(workout = window.workoutHistory?._detailWorkout, { onAdd = null } = {}) {
    if (!workout) return;
    if (!onAdd && isRunning(workout)) { showNotification('This workout is still going. Add it on the lift screen', 'info'); return; }
    openSharedAddExerciseSheet({
        title: 'Which exercise?', targetWorkoutLabel: longDate(workout.date), alreadyAdded: rowsOf(workout).map((r) => r.name),
        onSelect: (record) => {
            const name = record.name || record.machine;
            const row = newRow(name, { unit: AppState.globalUnit, workouts: AppState.workouts, until: workout.date, not: workoutIdOf(workout) });
            if (!row.ex.equipment && record.equipment) row.ex.equipment = record.equipment;
            row.ex.sets.forEach((set) => { if (isBlank(set)) set._new = true; });
            if (onAdd) { onAdd(row); return; }
            const rows = [...rowsOf(workout), row];
            start(workout, rows, rows.length - 1, true);
        },
    });
}

// ── Drawing ─────────────────────────────────────────────────────────

const KIND_SAID = { warmup: 'Warm-up', dropset: 'Drop set', failure: 'To failure' };

function setHtml({ set, at }, n) {
    const boxes = _s.typed.get(at) || boxesOf(set, _s.unit);
    const open = _s.open === at;
    const kind = set.type || 'working';
    const said = open ? '' : [KIND_SAID[kind], set.rpe ? `Effort ${set.rpe} of 10` : ''].filter(Boolean).join(', ');
    const word = _s.unit === 'kg' ? 'kilos' : 'pounds';
    return `
        <div class="past-set" data-set="${at}">
            <span class="past-set__n${kind === 'warmup' ? ' past-set__n--warm' : ''}">${kind === 'warmup' ? 'W' : n}</span>
            <input class="field-input past-set__box" type="number" inputmode="numeric" min="0" data-box="reps" value="${escapeAttr(boxes.reps)}" placeholder="0" aria-label="Set ${n} reps">
            <input class="field-input past-set__box" type="number" inputmode="decimal" min="0" step="any" data-box="weight" value="${escapeAttr(boxes.weight)}" placeholder="0" aria-label="Set ${n} weight in ${word}">
            <button type="button" class="btn-icon" data-do="more" aria-label="More for set ${n}" aria-expanded="${open}"><i class="fas fa-ellipsis-h" aria-hidden="true"></i></button>
            ${said ? `<span class="past-set__said">${escapeHtml(said)}</span>` : ''}
            ${open ? `<div class="past-set__more">
                <div class="segmented" role="group" aria-label="Kind of set">
                    ${KINDS.map(([k, label]) => `<button type="button" data-kind="${k}" class="${k === kind ? 'active' : ''}" aria-pressed="${k === kind}">${label}</button>`).join('')}
                </div>
                <div class="past-set__line">
                    <span class="past-set__effort">${set.rpe ? `Effort ${set.rpe} of 10` : 'Effort'}</span>
                    <span class="stepper"><button type="button" data-effort="-1" aria-label="Less effort">−</button><button type="button" data-effort="1" aria-label="More effort">+</button></span>
                    <button type="button" class="btn btn-danger btn-sm" data-do="remove-set">Remove set</button>
                </div>
            </div>` : ''}
        </div>`;
}

const rowHtml = (what, name, value) => `
    <button type="button" class="srow srow--clickable srow--button" data-do="${what}">
        <span class="srow-info"><span class="srow-desc">${name}</span><span class="srow-name">${escapeHtml(value)}</span></span>
        <i class="fas fa-chevron-right srow-chev" aria-hidden="true"></i>
    </button>`;

function bodyHtml() {
    const { name } = _s.rows[_s.i];
    const e = ex();
    const machine = e.equipment ? `${e.equipment}${e.bar ? `, ${barText(e.bar)}` : ''}` : 'Not picked';
    const sets = shown();
    let n = 0;
    const kg = _s.unit === 'kg';
    return `
        <div class="group">
            ${sets.length ? rowHtml('exercise', 'Exercise', name) : ''}
            ${rowHtml('machine', 'Machine', machine)}
        </div>
        <div class="past-ex__head">
            <span>Set</span><span>Reps</span><span>Weight</span>
            <span class="segmented" role="group" aria-label="Weight unit">
                <button type="button" data-unit="lbs" class="${kg ? '' : 'active'}" aria-pressed="${!kg}">lb</button>
                <button type="button" data-unit="kg" class="${kg ? 'active' : ''}" aria-pressed="${kg}">kg</button>
            </span>
        </div>
        <div class="group past-ex__sets">
            ${sets.map((it) => setHtml(it, it.set.type === 'warmup' ? n || 1 : ++n)).join('')}
            <button type="button" class="btn-text past-ex__add" data-do="add-set"><i class="fas fa-plus" aria-hidden="true"></i> Add set</button>
        </div>
        <div class="field">
            <label class="field-label" for="past-ex-note">Note</label>
            <textarea class="field-input" id="past-ex-note" rows="2" maxlength="1000">${escapeHtml(e.notes || '')}</textarea>
        </div>
        <div class="group">
            <button type="button" class="srow srow--clickable srow--button" data-do="how">
                <span class="srow-info"><span class="srow-name">How to do it, and your progress</span></span>
                <i class="fas fa-chevron-right srow-chev" aria-hidden="true"></i>
            </button>
        </div>
        ${_s.created ? '' : '<button type="button" class="btn btn-danger btn-block" data-do="remove">Remove from this workout</button>'}`;
}

const draw = () => { const top = _s.sheet.body.scrollTop; _s.sheet.setBody(bodyHtml()); _s.sheet.body.scrollTop = top; };

// ── Typing and tapping ──────────────────────────────────────────────

function onType(e) {
    if (!_s) return;
    if (e.target.id === 'past-ex-note') { ex().notes = e.target.value; return; }
    const field = e.target.dataset.box;
    const at = Number(e.target.closest('.past-set')?.dataset.set);
    if (!field || !ex().sets[at]) return;
    _s.typed.set(at, { ...(_s.typed.get(at) || boxesOf(ex().sets[at], _s.unit)), [field]: e.target.value });
}

/** Put what's typed into the sets. */
function fold(s = _s) {
    const sets = s.rows[s.i].ex.sets;
    for (const [at, boxes] of s.typed) {
        const set = typedSet(sets[at], boxes, s.unit);
        if (isBlank(set) && !isBlank(sets[at])) set._new = true; // emptied: gone on Done, like one never filled in
        sets[at] = set;
    }
    s.typed.clear();
}

function onTap(e) {
    const s = _s;
    if (!s) return;
    const { unit, kind, effort, do: what } = e.target.closest('[data-do],[data-unit],[data-kind],[data-effort]')?.dataset || {};
    const at = Number(e.target.closest('.past-set')?.dataset.set);
    const set = ex().sets[at];
    if (what === 'done') { s.sheet.close(); return; }
    if (!unit && !kind && !effort && !what) return;
    fold();
    if (unit) s.unit = unit;
    else if (kind) ex().sets[at].type = kind;
    else if (effort) {
        const now = Number(set.rpe) || 0;
        ex().sets[at].rpe = now ? Math.min(10, Math.max(1, now + Number(effort))) : 7;
    } else if (what === 'more') s.open = s.open === at ? -1 : at;
    else if (what === 'add-set') addSet();
    else if (what === 'remove-set') removeSet(at);
    else if (what === 'exercise') { whichExercise(); return; }
    else if (what === 'machine') { changeMachine(); return; }
    else if (what === 'how') { const { name } = s.rows[s.i]; s.sheet.close(); window.showExerciseDetail?.(name); return; }
    else if (what === 'remove') { removeExercise(); return; }
    draw();
    if (what === 'add-set') s.sheet.body.querySelector('.past-set:last-of-type .past-set__box')?.focus();
}

function addSet() {
    const { sets } = ex();
    const last = shown().at(-1)?.set;
    // One that was planned and never ticked is the next one.
    const at = sets.findIndex((set) => !isDone(set));
    const like = at >= 0 && !isBlank(sets[at]) ? sets[at] : last;
    const { rpe, weightOk, doneAt, restSec, _userEdited, ...same } = like ? copy(like) : { reps: null, weight: null, originalUnit: _s.unit, type: 'working', _new: true }; // eslint-disable-line no-unused-vars -- those were about the other set
    sets.splice(at < 0 ? sets.length : at, at < 0 ? 0 : 1, { ...same, completed: true });
    _s.open = -1;
}

function removeSet(at) {
    const s = _s;
    const e = ex();
    const [gone] = e.sets.splice(at, 1);
    s.open = -1;
    showNotification('Set removed', 'success', null, {
        label: 'Undo',
        onClick: () => {
            // Closed since: "Saved" has the Undo for all of it.
            if (_s !== s || ex() !== e) return;
            fold();
            e.sets.splice(Math.min(at, e.sets.length), 0, gone);
            draw();
        },
    });
}

/** The saved machine an exercise was on. */
function gearDoc(e) {
    const docs = AppState._cachedEquipment || [];
    return docs.find((d) => d.id === e.equipmentId) || docs.find((d) => d.name === e.equipment) || null;
}

function changeMachine() {
    const s = _s;
    const e = ex();
    const docs = () => AppState._cachedEquipment || [];
    const still = () => _s === s;
    const pickMachine = () => openSharedEquipmentSheet({
        exerciseName: s.rows[s.i].name, currentEquipment: e.equipment || null,
        onSelect: (name, id) => {
            if (!still()) return;
            fold();
            // Name and id together; an empty pick clears both.
            const next = setRowEquipment(e, { name, id }, docs());
            const moved = !sameMachine(next.equipment, next.equipmentId || null, { equipment: e.equipment, equipmentId: e.equipmentId }) || (!next.equipment && !!e.equipment);
            if (moved) {
                const doc = next.equipmentId ? docs().find((d) => d.id === next.equipmentId) : null;
                moveSetsToMachine(e.sets, (unit) => equipBaseIn(doc, unit));
                delete e.bar; // it belonged to the gear before
            }
            e.equipment = next.equipment;
            if (next.equipmentId) e.equipmentId = next.equipmentId;
            else delete e.equipmentId;
            draw();
        },
    });
    const doc = gearDoc(e);
    if (!e.equipment || !isBarbell(doc)) { pickMachine(); return; }
    openBarSheet({
        doc, bar: e.bar || null, onOther: pickMachine,
        onPick: (bar) => {
            if (!still()) return;
            fold();
            e.bar = { name: bar.name, weight: bar.weight, unit: bar.unit };
            e.sets = e.sets.map((set) => setWithBase(set, bar, { bar: true, hadBase: true }) || set);
            draw();
        },
    });
}

// ── The exercise it really was ──────────────────────────────────────

function whichExercise() {
    const s = _s;
    const { name } = s.rows[s.i];
    const sets = shown().filter(({ set }) => !isBlank(set));
    const off = new Set();
    pickExerciseFor({
        title: 'Which exercise was it?', subtitle: `Now ${name}`, from: name, here: s.rows.map((r) => r.name),
        machine: gearDoc(ex()),
        topHTML: sets.length > 1 ? `
            <div class="past-pick">
                <span class="field-label">Sets to move</span>
                <div class="chips">${sets.map(({ at }, k) => `<button type="button" class="chip active" data-move="${at}" aria-pressed="true" aria-label="Set ${k + 1}">${k + 1}</button>`).join('')}</div>
            </div>` : '',
        onTop: (e) => {
            const chip = e.target.closest('[data-move]');
            if (!chip) return;
            const at = Number(chip.dataset.move);
            if (!off.delete(at)) off.add(at);
            chip.classList.toggle('active', !off.has(at));
            chip.setAttribute('aria-pressed', String(!off.has(at)));
        },
        onPick: (to) => {
            if (_s !== s) return true;
            const going = sets.filter(({ at }) => !off.has(at)).map(({ set }) => set);
            if (!going.length) { showNotification('Tap a set to move first', 'info'); return false; }
            settle(s);
            moveSets(s.rows, s.i, going, to);
            leave(s, `${plural(going.length, 'set')} moved to ${to}`);
            return true;
        },
    });
}

function removeExercise() {
    const s = _s;
    const [{ name }] = s.rows.splice(s.i, 1);
    leave(s, `${name} removed`);
}

// ── Closing and saving ──────────────────────────────────────────────

/** Sets left empty go, and an exercise with none left is one that was skipped. */
function settle(s) {
    const row = s.rows[s.i];
    row.ex.sets = row.ex.sets.filter((set) => !(set._new && isBlank(set)));
    row.ex.sets.forEach((set) => { delete set._new; });
    if (row.ex.sets.some(isDone)) return;
    if (s.created || (s.had && !row.plan)) s.rows.splice(s.i, 1);
    else if (s.had || (!s.logged && !row.ex.notes)) row.ex = null;
}

/** Close, with these rows as they are. */
function leave(s, said) {
    _s = null;
    closeSheet(PICK_ID);
    s.sheet.close();
    savePastWorkout(s.workout, patchFor(s.workout, s.rows), said);
}

function finish(s) {
    if (_s !== s) return; // moved or removed: already saved
    _s = null;
    fold(s);
    const { name } = s.rows[s.i];
    settle(s);
    if (!s.kept && !rowsChanged(s.workout, s.rows)) return;
    savePastWorkout(s.workout, patchFor(s.workout, s.rows), s.created && s.rows[s.i] ? `${name} added` : 'Saved');
}

/** Leaving the app with the sheet open: the phone may close it for good, so what's typed is saved now. */
function keepNow() {
    const s = _s;
    if (!s) return;
    fold(s);
    const as = { ...s, rows: copy(s.rows) };
    settle(as);
    if (!s.kept && !rowsChanged(s.workout, as.rows)) return;
    s.kept = true;
    savePastWorkout(s.workout, patchFor(s.workout, as.rows), null);
}
document.addEventListener('visibilitychange', () => { if (document.hidden) keepNow(); });
window.addEventListener('pagehide', keepNow);

window.openPastExercise = openPastExercise;
window.addPastExercise = () => addPastExercise();
