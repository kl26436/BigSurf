// This week's own weights, over what the plan says: lighter, or no heavier than
// last time. One tap on the Plan page, Home and the Report Card. Workouts pick it
// up as they start (session-intent.js).

import { AppState } from '../utils/app-state.js';
import { isManualDeloadActive, weekOverrideOf } from './session-intent.js';

/** The change that counts today, or null. */
export function weekChangeNow(settings, today) {
    const o = weekOverrideOf(settings);
    return isManualDeloadActive(o, today) ? o : null;
}

/** @param {{from: string, weeks?: number, weightPct?: number, label?: string, reason?: string, setBy: string}} week @returns {Promise<() => void>} the way back */
export async function setThisWeek({ from, weeks = 1, weightPct = -10, label = 'Lighter week', reason = '', setBy }) {
    const { updateSetting } = await import('../ui/settings-ui.js');
    const before = { weekOverride: AppState.settings?.weekOverride || null, manualDeload: AppState.settings?.manualDeload || null };
    updateSetting('weekOverride', { from, weeks, weightPct, label, ...(reason ? { reason } : {}), setBy });
    if (before.manualDeload) updateSetting('manualDeload', null);
    return () => {
        updateSetting('weekOverride', before.weekOverride);
        if (before.manualDeload) updateSetting('manualDeload', before.manualDeload);
    };
}
