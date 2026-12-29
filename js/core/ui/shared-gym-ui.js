// Sharing a gym's machine list: the choice when a gym is added, "Are you at
// this gym?", and the sheet for a machine somebody else added. What may be
// shared is features/shared-gyms.js; the server checks it again.

import { AppState } from '../utils/app-state.js';
import { Config } from '../utils/config.js';
import { FirebaseWorkoutManager } from '../data/firebase-workout-manager.js';
import { isOfflineError } from '../data/offline.js';
import { helpsFillLists, sharedGymsNear, shareGym, leaveGym, reportMachine } from '../data/shared-gyms-data.js';
import { isHomeGym, soundsPrivate, whichGym } from '../features/shared-gyms.js';
import { machineTypeLabel } from '../features/machine-display.js';
import { escapeHtml, escapeAttr, convertWeight, unitLabel, showNotification } from './ui-helpers.js';
import { openSheet, closeSheet } from './sheet.js';
import { promptSheet } from './confirm-sheet.js';
import { once } from './busy.js';

const CHOICE_ID = 'share-gym-sheet';
const MACHINE_ID = 'shared-machine-sheet';
const WEIGHT_ID = 'shared-weight-sheet';

let manager = null;
const save = (gym, changes) => {
    manager = manager || new FirebaseWorkoutManager(AppState);
    return manager.updateLocation(gym.id, changes).then(() => Object.assign(gym, changes));
};
const hasPlace = (gym) => Number.isFinite(gym?.latitude) && Number.isFinite(gym?.longitude);

/** Handlers for the sheet on top, by name. Each sheet sets its own. */
const onTap = {};
function wire(sheet, handlers) {
    onTap[sheet.el.id] = handlers;
    sheet.body.addEventListener('click', (e) => {
        const button = e.target.closest('[data-share]');
        if (button) onTap[sheet.el.id]?.[button.dataset.share]?.(button);
    });
}
const button = (name, label, kind = 'secondary', more = '') =>
    `<button type="button" class="btn ${kind === 'primary' ? 'btn-primary' : 'btn-secondary'} btn-full" data-share="${name}" ${more}>${escapeHtml(label)}</button>`;

// ── Sharing a gym ────────────────────────────────────────────────────

/**
 * Where a gym stands, in words, for its details page. null: say nothing.
 * @returns {{text: string, action: 'share'|'stop'|null}|null}
 */
export function sharingStatus(gym) {
    if (!Config.SHARED_GYMS_ENABLED || !gym || isHomeGym(gym)) return null; // home gyms: the size field says it
    if (gym.shared === true && gym.sharedGymId) return { text: 'Others can see its name, its place and which machines it has.', action: 'stop' };
    if (gym.shared === true && gym.shareState === 'declined') return { text: "This gym stays private. We couldn't tell that it's a public gym.", action: null };
    if (gym.shared === true) return { text: "Only you can see this gym until we've checked that it's a public one.", action: 'stop' };
    if (gym.shared === false && gym.sharedGymId) return { text: 'You stopped sharing it. What others use here too stays listed, without your name.', action: helpsFillLists() ? 'share' : null };
    if (!helpsFillLists()) return { text: 'Only you can see this gym. Sharing is off in Settings.', action: null };
    if (!hasPlace(gym)) return { text: 'Only you can see this gym. Set its place on the map to share its machines.', action: null };
    return { text: 'Only you can see this gym.', action: 'share' };
}

/** Is there something to ask about this gym? Never for a home, and only once. */
export const canOfferSharing = (gym) => helpsFillLists() && !!gym && gym.shared === undefined && hasPlace(gym)
    && !isHomeGym(gym) && !soundsPrivate(gym.name);

const isOwner = () => AppState.currentUser?.uid === Config.ADMIN_UID;
/** How many of your machines would go on the list now. */
const machinesAt = (gym) => (AppState._cachedEquipment || []).filter((e) => (e.locationIds || []).includes(gym.id)).length;
const yours = (n) => (n === 1 ? 'The machine you have here goes' : `The ${n} machines you have here go`);

const whatIsSeen = () => `
    <p class="share-gym__label">What others see</p>
    <p class="share-gym__text">The gym's name, where it is, and which machines it has.</p>
    <p class="share-gym__label">What they never see</p>
    <p class="share-gym__text">Your name, your workouts, your weights, or when you were there.</p>
    <p class="share-gym__small">${isOwner() ? 'This goes up right away, because you run the app.' : "We check that it's a public gym before others see it."} Home gyms stay private.${isOwner() ? '' : ' Only the maker of Big Surf can see who asked, and which machines they used on which day, to keep the list right.'} To take a gym back, open its details and tap "Stop sharing".</p>`;

/**
 * The choice, when a gym is added or from its page.
 * @param {object} gym - the saved gym
 * @param {{onDone?: Function}} [o] - called once something changed
 */
export async function askToShare(gym, { onDone = () => {} } = {}) {
    if (!helpsFillLists() || !gym?.id || isHomeGym(gym) || !hasPlace(gym)) return;
    // Nothing found is fine: the server looks again.
    const near = await sharedGymsNear(gym).then((gyms) => whichGym({ ...gym, accuracy: 0 }, gyms).gyms).catch(() => []);
    if (near.length) showNearby(gym, near, onDone);
    else showNewGym(gym, onDone);
}

const keepPrivate = (gym, onDone) => once('share-gym', async () => {
    closeSheet(CHOICE_ID);
    try {
        await save(gym, { shared: false });
        onDone();
    } catch (error) {
        console.error('❌ Keeping a gym private failed:', error); // it's private anyway until they say otherwise
    }
});

function showNewGym(gym, onDone) {
    const n = machinesAt(gym);
    const everyone = button('everyone', 'Add it for everyone', soundsPrivate(gym.name) ? 'secondary' : 'primary');
    const me = button('me', 'Keep it just for me', soundsPrivate(gym.name) ? 'primary' : 'secondary');
    const sheet = openSheet({
        id: CHOICE_ID,
        title: 'Nobody has added this gym yet',
        subtitle: gym.name,
        bodyHTML: `<div class="share-gym">
            <p class="share-gym__text">${soundsPrivate(gym.name)
        ? 'This sounds like a private place. Only share it if anyone can walk in and train there.'
        : `${n ? `${yours(n)} on its list, and so does each new one you log.` : 'Start with what you use. Each machine you log here joins the list.'} The next person doesn't start from nothing.`}</p>
            <div class="share-gym__buttons">${soundsPrivate(gym.name) ? me + everyone : everyone + me}</div>
            ${whatIsSeen()}
        </div>`,
    });
    wire(sheet, {
        everyone: () => join(gym, { isNew: true }, onDone),
        me: () => keepPrivate(gym, onDone),
    });
}

function showNearby(gym, near, onDone) {
    const n = machinesAt(gym);
    const sheet = openSheet({
        id: CHOICE_ID,
        title: near.length === 1 ? 'Is this your gym?' : 'Is one of these your gym?',
        subtitle: `You saved ${gym.name}`,
        bodyHTML: `<div class="share-gym">
            <div class="group">${near.map((g) => `
                <button type="button" class="srow srow--clickable srow--button" data-share="this" data-gym="${escapeAttr(g.id)}">
                    <span class="srow-info"><span class="srow-name">${escapeHtml(g.name)}</span>${g.town ? `<span class="srow-desc">${escapeHtml(g.town)}</span>` : ''}</span>
                    <i class="fas fa-chevron-right srow-chev" aria-hidden="true"></i>
                </button>`).join('')}
            </div>
            <p class="share-gym__text">Pick it to see its machines. ${n ? `${yours(n)} on its list, and so does each new one you log.` : 'The ones you use there join its list.'}</p>
            <div class="share-gym__buttons">${button('new', "No, it's another gym")}${button('me', 'Keep it just for me')}</div>
            ${whatIsSeen()}
        </div>`,
    });
    wire(sheet, {
        this: (el) => join(gym, { gymId: el.dataset.gym }, onDone),
        new: () => join(gym, { isNew: true }, onDone),
        me: () => keepPrivate(gym, onDone),
    });
}

const join = (gym, answer, onDone) => once('share-gym', async () => {
    closeSheet(CHOICE_ID);
    showNotification('Sharing its machines…', 'info');
    try {
        // Saved first, so with no signal it still goes up after the next workout there.
        await save(gym, { shared: true, shareAnswer: answer, ...(soundsPrivate(gym.name) ? { publicPlace: true } : {}) });
        const result = await shareGym({ locationId: gym.id, ...answer });
        if (result.state === 'ask') {
            showNearby(gym, result.gyms, onDone);
            return;
        }
        if (result.state === 'shared') gym.sharedGymId = result.gymId; // the server saved it
        else await save(gym, { shareState: result.state });
        showNotification({
            shared: result.added ? `${result.added} of your machines ${result.added === 1 ? 'is' : 'are'} on the list` : `${gym.name} is on the list`,
            waiting: `Others see ${gym.name} once we've checked that it's a public gym`,
            declined: `${gym.name} stays private`,
        }[result.state], 'success', 4000);
    } catch (error) {
        if (isOfflineError(error)) {
            showNotification("Saved. It goes up when you're back online", 'info');
        } else {
            console.error('❌ Sharing a gym failed:', error);
            await save(gym, { shared: false }).catch(() => {});
            showNotification("Couldn't share the gym — try again", 'error');
        }
    }
    onDone();
});

/**
 * The gym comes off the lists too, unless others have added to it. Says nothing.
 * When it fails, it is shared as before, and it throws.
 * @returns {Promise<'removed'|'stays'>}
 */
export async function takeOffLists(gym) {
    try {
        await save(gym, { shared: false, shareState: null });
        const { state } = await leaveGym(gym.id);
        if (state === 'removed') gym.sharedGymId = null; // the server saved it
        return state;
    } catch (error) {
        await save(gym, { shared: true }).catch(() => {});
        throw error;
    }
}

export async function stopSharing(gym) {
    try {
        const state = await takeOffLists(gym);
        showNotification(state === 'removed' ? `Only you can see ${gym.name} now`
            : 'Nothing more is added from here. What others use too stays listed, without your name', 'success', 4000);
        return true;
    } catch (error) {
        console.error('❌ Stopping sharing failed:', error);
        showNotification("Couldn't stop sharing — try again", 'error');
        return false;
    }
}

/** Taking your own machine off a shared gym may mean it's gone, or only that you added it by mistake: so it's a tap, not automatic. */
export function offerToTellOthers(machine, gym) {
    if (!helpsFillLists() || gym?.shared !== true || !gym.sharedGymId) return;
    showNotification(`Removed from ${gym.name}`, 'info', 6000, {
        label: "Tell others it's gone",
        onClick: () => reportMachine({ locationId: gym.id, equipmentId: machine.id, said: 'gone' })
            .then(() => showNotification("Thanks, that's noted", 'success'))
            .catch(() => showNotification("Couldn't tell the others — try again", 'error')),
    });
}

// ── A machine somebody else added ────────────────────────────────────

/**
 * @param {object} l - its line on the shared list
 * @param {{gym: object, exercises: string[], onUse: Function, onChange: Function}} o
 *   onUse: puts it in your own library and returns it, or null · onChange: the list changed
 */
export function openSharedMachine(l, { gym, exercises, onUse, onChange }) {
    const name = `${l.maker} ${l.name}`;
    const doubted = l.state === 'doubted' || l.state === 'disputed';
    const about = doubted
        ? ["Someone couldn't find this", 'It may have moved or gone.']
        : l.checked ? null
            : ['Not checked yet', `We haven't found it on ${l.maker}'s page, and only one person has used it. You can use it like any other machine.`];
    const row = (label, value) => (value ? `<div class="srow"><div class="srow-info"><div class="srow-name">${label}</div></div><span class="srow-value">${escapeHtml(value)}</span></div>` : '');
    // Answers need sharing on; using the machine doesn't.
    const answers = helpsFillLists() && gym.shared === true;
    const sheet = openSheet({
        id: MACHINE_ID,
        title: name,
        subtitle: [l.line, gym.name].filter(Boolean).join(' · '),
        bodyHTML: `<div class="share-gym">
            ${about ? `<p class="share-gym__label">${about[0]}</p><p class="share-gym__text">${escapeHtml(about[1])}</p>` : ''}
            ${l.loads || exercises.length ? `<div class="group">${row('Type', l.loads ? machineTypeLabel(l.loads) : '')}${row('Used for', exercises.slice(0, 3).join(', '))}${row('Model', l.model)}</div>` : ''}
            <div class="share-gym__buttons">
                ${button('use', 'Use this machine', 'primary')}
                ${answers ? `<div class="share-gym__pair">${button('here', "It's here")}${button('gone', 'Not here')}</div>` : ''}
            </div>
            ${answers ? `<p class="share-gym__small">${doubted
        ? '"Not here" hides it for you right away. If two people say so and nobody uses it after that, it leaves the list. The next set logged on it brings it back.'
        : 'Logging a set on it counts as "It\'s here", so you never have to answer.'}</p>` : ''}
            ${Config.PROBLEM_REPORTS_ENABLED ? '<button type="button" class="btn-text" data-share="wrong">Something\'s wrong with this</button>' : ''}
        </div>`,
    });
    const say = (said, done) => once('shared-machine', async () => {
        closeSheet(MACHINE_ID);
        try {
            if (said === 'gone') await save(gym, { hiddenMachines: [...new Set([...(gym.hiddenMachines || []), l.id])] });
            const { state } = await reportMachine({ locationId: gym.id, machineId: l.id, said });
            showNotification(state === 'gone' ? `${name} is off the list` : done, 'success');
        } catch (error) {
            const offline = isOfflineError(error);
            if (!offline) console.error('❌ Answer about a machine failed:', error);
            showNotification(said === 'gone' ? "Hidden for you. We couldn't tell the others" : "Couldn't save that — try again", offline ? 'info' : 'error');
        }
        onChange();
    });
    wire(sheet, {
        use: () => once('shared-machine', async () => {
            closeSheet(MACHINE_ID);
            const machine = await onUse();
            if (!machine) {
                showNotification("Couldn't add that machine — try again", 'error');
                return;
            }
            showNotification(`${name} is in your machines`, 'success');
            onChange();
            if (machine.isNew && !(machine.baseWeight > 0)) offerStartingWeight(l, { gym, machine, onChange });
        }),
        here: () => say('here', "Thanks, that's noted"),
        gone: () => say('gone', 'Hidden for you'),
        wrong: () => {
            closeSheet(MACHINE_ID);
            window.openProblemReport?.(`${name} at ${gym.name}: `);
        },
    });
}

// ── Its starting weight ──────────────────────────────────────────────

const WHY = {
    arms: ['One is exactly double the other', 'The smaller one may be for one arm. Big Surf counts both arms together.'],
    kg: ['One of them may be in kilograms', 'The label on the machine settles it.'],
    version: ['It may come in two versions', 'The label on the machine settles it.'],
};

/** Only for a machine just added, so no past workout can change. */
export function offerStartingWeight(l, { gym, machine, onChange = () => {} }) {
    const { state, offers = [], why } = l.weight || {};
    if (!offers.length) return;
    const unit = AppState.globalUnit || 'lbs';
    const shown = (lb) => `${Math.round(convertWeight(lb, 'lbs', unit) * 10) / 10} ${unitLabel(unit)}`;
    const from = (o) => [
        o.url ? `From ${l.maker}'s page` : '',
        o.people ? `Typed by ${o.people === 1 ? 'someone who uses' : `${o.people} people who use`} this machine` : '',
    ].filter(Boolean).join(', ') || 'From the list';
    const arms = state === 'differ' && why === 'arms';
    const best = arms ? [...offers].sort((a, b) => b.lb - a.lb) : offers;
    const sheet = openSheet({
        id: WEIGHT_ID,
        title: state === 'differ' ? 'We have two different numbers' : `Does it start at ${shown(best[0].lb)}?`,
        subtitle: `Starting weight, ${l.maker} ${l.name}`,
        bodyHTML: `<div class="share-gym">
            <div class="group">${offers.map((o) => `
                <div class="srow"><div class="srow-info"><div class="srow-name">${escapeHtml(shown(o.lb))}</div><div class="srow-desc">${escapeHtml(from(o))}</div></div></div>`).join('')}
            </div>
            ${state === 'differ' && WHY[why] ? `<p class="share-gym__label">${WHY[why][0]}</p><p class="share-gym__text">${WHY[why][1]}</p>` : ''}
            <div class="share-gym__buttons">
                ${best.map((o, i) => button('take', `Use ${shown(o.lb)}${arms && i === 0 ? ', both arms' : ''}`, i === 0 && (arms || state !== 'differ') ? 'primary' : 'secondary', `data-lb="${Number(o.lb)}"`)).join('')}
                ${button('type', 'Type what mine says')}
                ${button('skip', 'Not sure, leave it out')}
            </div>
            <p class="share-gym__small">This only changes your own workouts. Nobody else's answer can change your number.</p>
        </div>`,
    });
    const keep = async (baseWeight, baseWeightUnit) => {
        try {
            await manager.updateEquipment(machine.id, { baseWeight, baseWeightUnit });
            showNotification(`Starts at ${baseWeight} ${unitLabel(baseWeightUnit)}`, 'success');
            onChange();
        } catch (error) {
            console.error('❌ Starting weight not saved:', error);
            showNotification("Couldn't save the starting weight — try again", 'error');
        }
    };
    manager = manager || new FirebaseWorkoutManager(AppState);
    wire(sheet, {
        take: (el) => { closeSheet(WEIGHT_ID); keep(Number(el.dataset.lb), 'lbs'); },
        skip: () => closeSheet(WEIGHT_ID),
        type: async () => {
            closeSheet(WEIGHT_ID);
            const typed = await promptSheet({ title: 'What does the label say?', message: `In ${unitLabel(unit)}, both arms together.`, placeholder: 'Starting weight', confirmLabel: 'Save weight', cancelLabel: 'Leave it out' });
            if (typed === null) return;
            const n = Number(typed.replace(',', '.'));
            const lb = convertWeight(n, unit, 'lbs');
            if (!(lb > 0)) { // convertWeight: 0 for anything that isn't a real weight
                showNotification('Add a weight, like 40', 'warning');
                return;
            }
            await keep(n, unit);
            // Read off the machine, so it helps the next person.
            if (helpsFillLists() && gym.shared === true) reportMachine({ locationId: gym.id, equipmentId: machine.id, said: 'here', lb }).catch(() => {});
        },
    });
}
