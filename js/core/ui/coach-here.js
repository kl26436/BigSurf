// Which part of the coach answers on the screen they're on, and what it calls
// that screen. The panel (coach-panel.js) asks when it opens.

import { AppState } from '../utils/app-state.js';
import { debugLog } from '../utils/config.js';
import { getCurrentView } from './navigation.js';
import { placeWords } from '../features/coach-pick.js';

export async function coachHere() {
    const view = getCurrentView();
    // Home shows the workout that's going on, so that's what it's about there too.
    if (AppState.currentWorkout && AppState.savedData && ['active-workout', 'dashboard'].includes(view)) {
        const { livePage } = await import('../features/coach-live.js');
        return livePage(placeWords('active-workout', { workout: AppState.savedData.workoutType || AppState.currentWorkout.day || '' }));
    }
    const { chatPage } = await import('../features/ai-coach-ui.js');
    const exercise = view === 'exercise-detail-section' ? AppState.activeExercise || '' : '';
    const on = placeWords(view, { exercise });
    const chat = chatPage({ view, on, exercise });
    const plan = async () => {
        try {
            const { ownPage } = await import('./own-plan-ui.js');
            const own = await ownPage({ on, atPlan: view === 'block-section' });
            return own && { ...own, whole: chat, extra: chat.extra };
        } catch (e) {
            debugLog('coach: the plan could not be read, so it answers without it', e);
            return null;
        }
    };
    return ((view === 'dashboard' || view === 'block-section') && await plan()) || { ...chat, forDays: plan };
}
