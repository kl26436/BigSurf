// Which exercise is it? — core/ui/move-exercise-sheet.js
//
// THE way to say what a machine or a logged set belongs to: likely exercises
// first, then the library's pictures and search. One tap picks. And moving a
// machine's logged workouts to another exercise, which asks once before it does.

import { AppState } from '../utils/app-state.js';
import { reassignEquipment, countReassignmentImpact } from '../data/data-manager.js';
import { FirebaseWorkoutManager } from '../data/firebase-workout-manager.js';
import { BODY_PARTS, labelLine, namesDone } from '../features/exercise-taxonomy.js';
import { loadGuideIndex } from '../features/exercise-guides.js';
import { suggestExercisesForMachine } from '../features/machine-exercise-matcher.js';
import { similarExercises } from '../features/similar-exercises.js';
import { filterAddExerciseList } from '../workout/active-workout-ui.js';
import { exerciseGridHtml, exercisePicHtml, exerciseTileHtml } from './exercise-grid.js';
import { drawMuscleStrip, pickMuscle, pickPart } from './muscle-pictures.js';
import { closeSheet, openSheet } from './sheet.js';
import { escapeAttr, escapeHtml, showNotification } from './ui-helpers.js';

const PICK_ID = 'exercise-pick-sheet';
const MOVE_ID = 'move-exercise-sheet';
const LIKELY = 4;
const MOST = 60; // tiles drawn at once; search or a muscle gets to the rest

const nameOf = (ex) => String(ex?.name || ex?.machine || '').trim();
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * What this is most likely to be: what the machine's name says, then what's
 * most like the exercise it's on now.
 * @returns {object[]} library entries
 */
export function likelyExercises({ from = '', machine = null, library = [], exclude = [], done = new Set(), limit = LIKELY } = {}) {
    const out = new Set([from, ...exclude].map((n) => String(n || '').toLowerCase()));
    const byName = new Map(library.map((ex) => [nameOf(ex).toLowerCase(), ex]));
    const said = suggestExercisesForMachine(machine?.function || machine?.name || '', library.map(nameOf));
    const like = similarExercises(from || said[0] || '', library, { done, limit: limit + out.size });
    const all = [...said.map((n) => byName.get(n.toLowerCase())), ...like];
    return [...new Set(all)].filter((ex) => ex && !out.has(nameOf(ex).toLowerCase())).slice(0, limit);
}

let ctx = null; // the open picker: { o, pick, search, sheet }

/**
 * @param {{title: string, subtitle?: string, from?: string, machine?: object|null, exclude?: string[],
 *   here?: string[], topHTML?: string, onTop?: (e: Event) => void, closeLabel?: string,
 *   onPick: (name: string) => boolean|void, onClose?: () => void}} o
 *   from: the exercise it's on now, left out of the list. machine: its equipment record.
 *   here: exercises already in this workout, which say so. topHTML: shown above the
 *   search; onTop hears taps on it. onPick: false keeps the sheet open.
 *   onClose: closed without picking.
 */
export function pickExerciseFor(o) {
    const sheet = openSheet({
        id: PICK_ID,
        title: o.title,
        subtitle: o.subtitle || '',
        size: 'tall',
        search: { placeholder: 'Search exercises…', autofocus: false, onInput: (q) => { ctx.search = q; drawList(); } },
        bodyHTML: '<div class="muscle-row" role="group" aria-label="Muscle"></div><div class="ex-pick-list"></div>',
        actions: [{ label: escapeHtml(o.closeLabel || 'Close'), onClick: 'closeExercisePick()' }],
        onClose: () => {
            const picked = ctx?.picked;
            ctx = null;
            if (!picked) o.onClose?.();
        },
    });
    ctx = { o, sheet, pick: { part: '', muscle: '' }, search: '', picked: '' };
    if (o.topHTML) {
        sheet.el.querySelector('.sheet__search').insertAdjacentHTML('beforebegin', `<div class="ex-pick-top">${o.topHTML}</div>`);
        if (o.onTop) sheet.el.querySelector('.ex-pick-top').addEventListener('click', o.onTop);
    }
    sheet.body.addEventListener('click', (e) => {
        const tile = e.target.closest('[data-pick-exercise]');
        if (!tile || !ctx || ctx.picked) return;
        const name = tile.dataset.pickExercise;
        const mine = ctx;
        mine.picked = name;
        // Closed first, so what onPick opens isn't stacked on this one. A sheet
        // with something on top may still say no, so that one is asked first.
        if (o.topHTML) {
            if (o.onPick(name) === false) mine.picked = '';
            else if (ctx === mine) closeSheet(PICK_ID);
            return;
        }
        closeSheet(PICK_ID, { immediate: true });
        o.onPick(name);
    });
    drawStrip();
    drawList();
    loadGuideIndex().then((there) => { if (there && ctx) drawList(); });
    return sheet;
}

/** Everything but the one it's on now and the ones left out. */
function choices() {
    const out = new Set([ctx.o.from, ...(ctx.o.exclude || [])].map((n) => String(n || '').toLowerCase()));
    return (AppState.exerciseDatabase || []).filter((ex) => nameOf(ex) && !out.has(nameOf(ex).toLowerCase()));
}

const tileOf = (ex) => exerciseTileHtml(nameOf(ex), {
    line: ctx.o.here?.some((n) => n.toLowerCase() === nameOf(ex).toLowerCase()) ? 'In this workout' : labelLine(ex, { library: AppState.exerciseDatabase || [] }),
    attrs: `data-pick-exercise="${escapeAttr(nameOf(ex))}"`,
});

function drawStrip() {
    const strip = ctx.sheet.body.querySelector('.muscle-row');
    drawMuscleStrip(strip, { pick: ctx.pick, parts: BODY_PARTS, has: () => true, onPart: 'exercisePickPart', onMuscle: 'exercisePickMuscle' });
}

function drawList() {
    const list = ctx.sheet.body.querySelector('.ex-pick-list');
    const { pick, search, o } = ctx;
    const rest = filterAddExerciseList(choices(), pick.muscle || pick.part || 'All', search);
    const head = (text) => `<div class="group-label">${text}</div>`;
    const plain = !search && !pick.part;
    const likely = plain ? likelyExercises({ ...o, library: choices(), done: namesDone(AppState.workouts) }) : [];
    const others = rest.filter((ex) => !likely.includes(ex));
    list.innerHTML = (likely.length ? head('Most likely') + exerciseGridHtml(likely.map(tileOf)) + head('All exercises') : '')
        + (others.length || likely.length ? exerciseGridHtml(others.slice(0, MOST).map(tileOf)) : '<div class="empty-state-compact"><p>No exercises match</p></div>')
        + (others.length > MOST ? `<p class="ex-pick-more">${others.length - MOST} more. Search or tap a muscle to find one.</p>` : '');
}

window.closeExercisePick = () => closeSheet(PICK_ID);
window.exercisePickPart = (part) => { ctx.pick = pickPart(ctx.pick, part); drawStrip(); drawList(); };
window.exercisePickMuscle = (muscle) => { ctx.pick = pickMuscle(ctx.pick, muscle); drawStrip(); drawList(); };

// ── Moving a machine's logged workouts ───────────────────────────────

let move = null; // { equipment, from, to, onDone, busy }

/**
 * "Move to a different exercise": from the machine's page, or from Check your
 * log, which knows the exercise already, and with `to` the right one too: then
 * only the last question is left.
 */
export async function moveMachineWorkouts({ equipment, exercise = null, to = null, onDone = null } = {}) {
    const on = exercise ? [exercise] : equipment?.exerciseTypes || [];
    if (!equipment || !on.length) {
        showNotification('No exercises on this machine yet', 'warning');
        return;
    }
    const pickTo = (from) => (to ? askToMove({ equipment, from, to, onDone }) : pickExerciseFor({
        title: 'Which exercise is it?',
        subtitle: `${equipment.name || 'This machine'}, now on ${from}`,
        from,
        machine: equipment,
        exclude: on,
        closeLabel: 'Keep as logged',
        onPick: (name) => askToMove({ equipment, from, to: name, onDone }),
    }));
    if (on.length === 1) { pickTo(on[0]); return; }
    const sheet = openSheet({
        id: MOVE_ID,
        title: 'Which one is wrong?',
        subtitle: equipment.name || '',
        bodyHTML: `<div class="group">${on.map((name) => `
            <button type="button" class="row-card" data-from="${escapeAttr(name)}">
                ${exercisePicHtml(name)}
                <span class="row-card__content"><span class="row-card__title">${escapeHtml(name)}</span></span>
                <i class="fas fa-chevron-right row-card__action" aria-hidden="true"></i>
            </button>`).join('')}</div>`,
        actions: [{ label: 'Keep as logged', onClick: 'closeMoveExercise()' }],
    });
    sheet.body.addEventListener('click', (e) => {
        const row = e.target.closest('[data-from]');
        if (!row) return;
        closeSheet(MOVE_ID, { immediate: true });
        pickTo(row.dataset.from);
    });
}

/** What moves, as one sentence. */
export function moveSentence({ workouts, templates }, to) {
    const parts = [workouts && plural(workouts, 'logged workout'), templates && plural(templates, 'saved workout')].filter(Boolean);
    return parts.length
        ? `${parts.join(' and ')} will say ${to}. The sets, weights and machine stay the same.`
        : `Nothing is logged on it yet, so only the machine's list changes to ${to}.`;
}

async function askToMove({ equipment, from, to, onDone }) {
    move = { equipment, from, to, onDone, busy: false };
    const sheet = openSheet({
        id: MOVE_ID,
        title: 'Move these workouts?',
        subtitle: equipment.name || '',
        bodyHTML: `
            <div class="move-pair">
                <div>${exercisePicHtml(from)}<span>${escapeHtml(from)}</span></div>
                <i class="fas fa-arrow-right" aria-hidden="true"></i>
                <div>${exercisePicHtml(to)}<span>${escapeHtml(to)}</span></div>
            </div>
            <p class="move-says">Counting your workouts…</p>`,
        actions: [
            { label: 'Keep as logged', onClick: 'closeMoveExercise()' },
            { label: 'Move', onClick: 'moveExerciseNow()', primary: true, disabled: true },
        ],
        onClose: () => { if (!move?.busy) move = null; },
    });
    const says = sheet.body.querySelector('.move-says');
    try {
        says.textContent = moveSentence(await countReassignmentImpact(equipment.name, from), to);
        sheet.el.querySelector('.sheet__action--primary').disabled = false;
    } catch (error) {
        console.error('❌ Counting the workouts to move failed:', error);
        says.textContent = "Couldn't read your workouts. Close this and try again.";
    }
}

window.closeMoveExercise = () => closeSheet(MOVE_ID);

window.moveExerciseNow = async () => {
    if (!move || move.busy) return;
    move.busy = true;
    const { equipment, from, to, onDone } = move;
    const button = document.querySelector(`#${MOVE_ID} .sheet__action--primary`);
    if (button) { button.disabled = true; button.textContent = 'Moving…'; }
    try {
        const result = await reassignEquipment(equipment.id, equipment.name, from, to, (done, total) => {
            if (button && total) button.textContent = `Moving ${Math.round((done / total) * 100)}%`;
        });
        closeSheet(MOVE_ID);
        showNotification(result.workouts ? `Moved ${plural(result.workouts, 'workout')} to ${to}` : `Now on ${to}`, 'success', 3500);
        if (AppState.exerciseDatabase) AppState.exerciseDatabase = await new FirebaseWorkoutManager(AppState).getExerciseLibrary();
        onDone?.(to);
    } catch (error) {
        console.error('❌ Moving the workouts failed:', error);
        showNotification("Couldn't move them. Try again", 'error');
        if (button) { button.disabled = false; button.textContent = 'Move'; }
    }
    if (move) move.busy = false;
};
