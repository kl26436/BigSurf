// "Is this the right machine?" and "is that weight right?": the words and the
// two small pieces of screen. The rules are in features/equipment-fit.js. Both
// ask after the machine or the set is saved, so neither can hold anything up.

import { AppState } from '../utils/app-state.js';
import { escapeHtml, unitLabel } from '../ui/ui-helpers.js';
import { openSheet, closeSheet } from '../ui/sheet.js';
import { fitProblem, kindOf } from '../features/equipment-fit.js';

const SHEET_ID = 'right-machine-sheet';
const KIND_NAMES = {
    Barbell: 'a barbell', Dumbbell: 'dumbbells', Smith: 'a Smith machine', Cable: 'a cable machine',
    Machine: 'a machine', Bodyweight: 'body weight', Cardio: 'a cardio machine',
};

/** The question for a pair that looks wrong, or null. */
export function machineQuestion({ exercise, doc, library }) {
    const problem = fitProblem({ exercise, doc, library });
    if (!problem) return null;
    const title = 'Is this the right machine?';
    if (problem.why === 'kind') {
        return { title, message: `${exercise} is usually done with ${KIND_NAMES[problem.wants]}, and ${doc.name} is saved as ${KIND_NAMES[problem.does[0]]}.` };
    }
    const known = (doc.uses || []).some((u) => u?.pattern);
    return {
        title,
        message: known
            ? `${doc.name} is saved for ${problem.does.slice(0, 2).join(' and ')}, not ${exercise}.`
            : `${doc.name} doesn't sound like a machine for ${exercise}.`,
    };
}

/**
 * The question for a weight that looks wrong. `inTotal`: the number includes a
 * bar or a machine. `later`: asked in Check your log, not right after the set.
 */
export function weightQuestion({ why, weight, usual, unit, reps, slip, meant, justNow }, { onMachine = false, inTotal = false, later = false } = {}) {
    if (why === 'reps') return `${reps} reps is far more than your most, ${usual}. Is that right?`;
    const n = (x) => String(Math.round(x * 10) / 10);
    if (slip) {
        const next = !justNow ? `your most, ${n(usual)}` : later ? `the ${n(usual)} before it` : `the ${n(usual)} you just did`;
        return `${n(weight)} ${unitLabel(unit)} is far ${why === 'heavy' ? 'above' : 'below'} ${next}. ${meant ? `Did you mean ${n(meant)}?` : 'Is that right?'}`;
    }
    const compared = why === 'heavy' ? `well above your best of ${n(usual)}` : `well below your usual ${n(usual)}`;
    return `${n(weight)} ${unitLabel(unit)}${inTotal ? ' in total' : ''} is ${compared}${onMachine ? ' on this machine' : ''}. Is that right?`;
}

export function weightAskHTML(exerciseIdx, setIdx, problem, opts) {
    const fix = problem.why === 'reps' ? 'reps' : 'weight';
    return `
        <div class="aw-weight-ask" role="status">
            <div class="aw-weight-ask__text">${escapeHtml(weightQuestion(problem, opts))}</div>
            <div class="aw-weight-ask__actions">
                ${problem.meant ? `<button type="button" class="btn btn-sm btn-primary" onclick="awUseWeight(${exerciseIdx}, ${setIdx}, ${problem.meant})">Use ${problem.meant}</button>` : ''}
                <button type="button" class="btn btn-sm ${problem.meant ? 'btn-ghost' : 'btn-primary'}" onclick="awFixWeight(${exerciseIdx}, ${setIdx}, '${fix}')">${problem.meant ? 'Edit' : `Fix the ${fix}`}</button>
                <button type="button" class="btn btn-sm btn-ghost" onclick="awWeightIsRight(${exerciseIdx}, ${setIdx})">It's right</button>
            </div>
        </div>`;
}

export const isMachine = (doc) => ['Machine', 'Cable', 'Smith'].includes(kindOf(doc));

/** "It's right": remember the pair on the machine, so neither the app nor the coach asks again. */
export async function confirmPair(doc, exercise) {
    const add = (list) => [...new Set([...(list || []), exercise])];
    const update = { confirmedFor: add(doc.confirmedFor), exerciseTypes: add(doc.exerciseTypes) };
    Object.assign(doc, update);
    const { doc: ref, db, updateDoc } = await import('../data/firebase-config.js');
    await updateDoc(ref(db, 'users', AppState.currentUser.uid, 'equipment', doc.id), update);
}

/**
 * Ask, when the pair looks wrong. Closing the sheet keeps the machine.
 * @param {{exercise:string, doc:object, onMachine:Function, onExercise?:Function, onRight?:Function}} args
 * @returns {boolean} whether it asked
 */
export function askRightMachine({ exercise, doc, onMachine, onExercise = null, onRight = null }) {
    const question = machineQuestion({ exercise, doc, library: AppState.exerciseDatabase || [] });
    if (!question) return false;
    const sheet = openSheet({
        id: SHEET_ID,
        title: question.title,
        bodyClass: 'right-machine',
        bodyHTML: `
            <p class="right-machine__why">${escapeHtml(question.message)}</p>
            <button type="button" class="btn btn-primary btn-block" data-do="machine">Change the machine</button>
            ${onExercise ? '<button type="button" class="btn btn-block" data-do="exercise">Change the exercise</button>' : ''}
            <button type="button" class="btn btn-block" data-do="right">It's right, don't ask again</button>`,
    });
    const act = {
        machine: onMachine,
        exercise: onExercise,
        right: () => {
            confirmPair(doc, exercise).catch((e) => console.error('Saving "It\'s right" failed:', e));
            onRight?.();
        },
    };
    sheet.body.addEventListener('click', (e) => {
        const what = e.target.closest('[data-do]')?.dataset.do;
        if (!what) return;
        closeSheet(SHEET_ID, { immediate: true });
        act[what]?.();
    });
    return true;
}
