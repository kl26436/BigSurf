// Cardio from Apple Health in History: its row in the list, and the sheet with each one - core/ui/cardio-ui.js

import { numbersOf, partName } from '../features/cardio.js';
import { formatDuration } from '../utils/date-helpers.js';
import { closeSheet, openSheet } from './sheet.js';
import { escapeHtml, escapeJsArg } from './ui-helpers.js';

const noon = (date) => new Date(`${date}T12:00:00`);
const clock = (t) => new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

/** @param {object} line - from cardioLines()  @param {string} afterName - the workout it came right after */
export function cardioRowHtml(line, afterName = '') {
    const day = noon(line.date);
    const said = [`${day.toLocaleDateString('en-US', { weekday: 'long' })} ${day.getDate()}`, formatDuration(line.minutes * 60), line.distance, afterName && `right after ${afterName}`];
    return `
                <button type="button" class="row-card row-card--flat history-workout history-cardio" onclick="openCardioLine('${escapeJsArg(line.key)}')">
                    <span class="history-cardio__icon"><i class="fas ${line.icon}" aria-hidden="true"></i></span>
                    <span class="row-card__content">
                        <span class="row-card__title">${escapeHtml(line.name)}</span>
                        <span class="row-card__subtitle">${escapeHtml(said.filter(Boolean).join(', '))}</span>
                    </span>
                    <i class="fas fa-chevron-right row-card__action" aria-hidden="true"></i>
                </button>`;
}

const whereFrom = (parts) => {
    const apps = [...new Set(parts.map((p) => (p.watch ? 'your Apple Watch' : p.from)).filter(Boolean))];
    const use = parts.some((p) => p.watch) ? 'the Fitness app' : 'the app it came from';
    return `${apps.length ? `From ${apps.join(' and ')}. ` : ''}To change or delete ${parts.length > 1 ? 'one' : 'it'}, use ${use}.`;
};

/** @param {object[]} lines - one line, or all of a day's  @param {{unit: string, add?: boolean}} how - add: offer to add a workout to that day */
export function openCardioSheet(lines, { unit, add = false }) {
    const parts = lines.flatMap((l) => l.parts).sort((a, b) => a.startsAt - b.startsAt);
    const { date } = lines[0];
    openSheet({
        id: 'cardio-sheet',
        title: lines.length === 1 ? lines[0].name : 'Cardio',
        subtitle: noon(date).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }),
        bodyHTML: `${parts.map((c) => `
            <p class="cardio-part">${escapeHtml(partName(c))}, ${clock(c.startsAt)} to ${clock(c.endsAt)}</p>
            <div class="completion-stats-grid completion-stats-grid--three">${numbersOf(c, unit).map(([value, label]) => `<div class="completion-stat"><span class="completion-stat-value">${escapeHtml(value)}</span><span class="completion-stat-label">${label}</span></div>`).join('')}</div>`).join('')}
            <p class="health-note">${escapeHtml(whereFrom(parts))}</p>`,
        footerHTML: add ? `<button type="button" class="btn btn-secondary btn-block" onclick="addWorkoutToDay('${escapeJsArg(date)}')">Add a workout</button>` : '',
    });
}

if (typeof window !== 'undefined') {
    window.addWorkoutToDay = (date) => {
        closeSheet('cardio-sheet');
        window.showAddManualWorkoutModal?.(date);
    };
}
