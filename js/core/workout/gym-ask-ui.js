// "Are you at ___?" on the lift screen, for a gym that isn't saved yet: names a public gym that's right there, or opens the map to find it - core/workout/gym-ask-ui.js

import { clearlyAt } from '../features/gym-ask.js';
import { addGymFooter, addListedGym, saveNewLocationFromModal } from '../features/location-ui.js';
import { getCurrentCoords } from '../features/location-service.js';
import { helpsFillLists, sharedGymsNear } from '../data/shared-gyms-data.js';
import { openPlacePicker } from '../ui/gym-place.js';
import { gymsForMap } from '../ui/gyms-page-ui.js';
import { placeFromPhone } from '../ui/shared-gym-ui.js';
import { closeSheet } from '../ui/sheet.js';
import { showNotification } from '../ui/ui-helpers.js';
import { AppState } from '../utils/app-state.js';
import { once } from '../ui/busy.js';
import { refreshGymAskBar } from './active-workout-ui.js';
import { awCloseGymAsk, useGymInWorkout } from './workout-session.js';

const SHEET = 'which-gym-sheet';
let here = null; // where they were when it asked

/** The workout has started and the bar is up. Is there one public gym they're clearly at? Nothing waits for this. */
export async function nameTheGym() {
    const ask = AppState.savedData?.gymAsk;
    if (ask?.kind !== 'which' || ask.latitude == null || !helpsFillLists()) return;
    const found = clearlyAt(getCurrentCoords(), await sharedGymsNear(ask).catch(() => []));
    if (!found || AppState.savedData?.gymAsk !== ask) return; // answered meanwhile
    ask.listed = { id: found.id, name: found.name, town: found.town || '', latitude: found.latitude, longitude: found.longitude, ...(found.placeId ? { placeId: found.placeId } : {}) };
    refreshGymAskBar();
}

/** Yes: it becomes one of theirs, and the workout is there. */
export const awAtListedGym = () => once('gym-ask', async () => {
    const listed = AppState.savedData?.gymAsk?.listed;
    if (!listed) return;
    try {
        const gym = await addListedGym(listed);
        await useGymInWorkout(gym);
        showNotification(`${gym.name} is in your gyms`, 'success');
    } catch (error) {
        console.error('❌ Adding the gym failed:', error);
        showNotification("Couldn't add the gym — try again", 'error');
    }
});

/** No: this spot isn't asked about again, and the map has the others. */
export function awNotAtListedGym() {
    const ask = AppState.savedData?.gymAsk;
    awCloseGymAsk();
    openMap(ask);
}

export const awFindGym = () => openMap(AppState.savedData?.gymAsk);

function openMap(ask) {
    if (!ask) return;
    here = ask.latitude != null ? { latitude: ask.latitude, longitude: ask.longitude } : null;
    const picked = addGymFooter({ atIt: true });
    openPlacePicker({
        id: SHEET, title: 'Which gym is this?', add: true, near: here, nearest: true, mine: gymsForMap,
        onMine: (id) => useSaved((AppState._cachedLocations || []).find((l) => l.id === id)),
        footer: (step, about) => (step !== 'look' ? picked(step, about) : `
            <p class="place-hint">Tap your gym on the map, or search for it.</p>
            <button type="button" class="btn btn-secondary btn-full" data-step="place">My gym isn't on the map</button>
            <button type="button" class="btn btn-text btn-full" onclick="awNotAtGym()">I'm not at a gym</button>`),
    });
}

/** At home or in a park: nothing is saved but the spot, so it isn't asked there again. */
export function awNotAtGym() {
    closeSheet(SHEET);
    awCloseGymAsk();
}

async function useSaved(gym) {
    if (!gym) return;
    closeSheet(SHEET);
    await useGymInWorkout(gym);
    placeFromPhone(gym, getCurrentCoords()); // nothing waits for it
}

/** The gym they picked or put on the map, saved as any other and used for this workout. */
export const awSaveGymHere = () => saveNewLocationFromModal({ here, onSaved: useSaved });

if (typeof window !== 'undefined') {
    window.awAtListedGym = awAtListedGym;
    window.awNotAtListedGym = awNotAtListedGym;
    window.awFindGym = awFindGym;
    window.awNotAtGym = awNotAtGym;
    window.awSaveGymHere = awSaveGymHere;
}
