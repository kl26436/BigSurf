// Confirm / prompt bottom sheet — js/core/ui/confirm-sheet.js
//
// Promise-based replacement for native confirm() and prompt(). Renders as a
// <dialog> via showModal() so it joins the browser top layer and stacks above
// ANY open modal or sheet (z-index can't beat the top layer — the reason the
// old template editor had to close parent dialogs before opening sheets).
// Visual chrome is the sheet primitive's (.sheet*, sheet.css — SH-3b); confirm-sheet.css only resets
// the <dialog> UA styles and styles the message/input rows.
//
// Copy rules (CLAUDE.md §User-Facing Copy) are the caller's job, but the API
// enforces the big one: confirmLabel is required — buttons name actions,
// never "OK".
//
// New self-contained file: safe against prod's 1-year JS cache (nothing old
// imports it; new callers and this file always ship together).

import { escapeHtml } from './ui-helpers.js';
import { haptic } from '../utils/haptics.js';

let activeSheet = null;

function openSheet({ title, message, bodyHTML, actionsHTML, onWire, iconHTML = '', hapticType = 'tap' }) {
    // A second sheet while one is open cancels the first (native dialogs
    // can't meaningfully stack either).
    if (activeSheet) activeSheet.cancel();

    const dlg = document.createElement('dialog');
    dlg.className = 'sheet confirm-sheet';
    dlg.setAttribute('aria-label', title);
    dlg.innerHTML = `
        <div class="sheet__handle" aria-hidden="true"></div>
        <div class="sheet__header confirm-sheet__header">
            ${iconHTML}
            <div class="sheet__title">${escapeHtml(title)}</div>
        </div>
        ${message ? `<div class="confirm-sheet__message">${escapeHtml(message)}</div>` : ''}
        ${bodyHTML || ''}
        <div class="sheet__footer">${actionsHTML}</div>
    `;

    document.body.appendChild(dlg);

    return new Promise((resolve) => {
        let settled = false;
        const finish = (value) => {
            if (settled) return;
            settled = true;
            resolve(value);
            if (activeSheet?.dlg === dlg) activeSheet = null;
            dlg.classList.remove('visible');
            setTimeout(() => {
                try { dlg.close(); } catch { /* already closed */ }
                dlg.remove();
                document.dispatchEvent(new CustomEvent('bigsurf:layer'));
            }, 300);
        };

        const wired = onWire(dlg, finish);
        activeSheet = { dlg, cancel: () => finish(wired.cancelValue) };

        // Escape key fires 'cancel' on the dialog
        dlg.addEventListener('cancel', (e) => {
            e.preventDefault();
            finish(wired.cancelValue);
        });
        // Backdrop tap: clicks on ::backdrop dispatch with target === dialog
        dlg.addEventListener('click', (e) => {
            if (e.target === dlg) finish(wired.cancelValue);
        });

        dlg.showModal();
        document.dispatchEvent(new CustomEvent('bigsurf:layer')); // SH-6 back guard
        // Attention cues: the whole screen dims+blurs behind the top-layer
        // dialog, and a haptic fires in-hand — a bottom sheet alone is easy
        // to miss mid-workout. haptic() respects prefers-reduced-motion.
        haptic(hapticType);
        requestAnimationFrame(() => {
            dlg.classList.add('visible');
            wired.focusEl?.focus();
        });
    });
}

/**
 * Action-confirmation sheet. Resolves true on confirm, false on cancel,
 * backdrop tap, or Escape.
 *
 * @param {object} opts
 * @param {string} opts.title          The question, naming action and target
 *                                     ("Delete workout from April 12?")
 * @param {string} [opts.message]      Consequence line ("This can't be undone.")
 * @param {string} opts.confirmLabel   Names the action ("Delete workout")
 * @param {string} [opts.cancelLabel]  Names the safe action ("Keep workout")
 * @param {boolean} [opts.destructive] Danger styling + focus lands on cancel
 * @returns {Promise<boolean>}
 */
export function confirmSheet({ title, message = '', confirmLabel, cancelLabel = 'Go back', destructive = false }) {
    return openSheet({
        title,
        message,
        // Destructive sheets announce themselves: danger icon + strong haptic.
        iconHTML: destructive
            ? '<div class="confirm-sheet__icon confirm-sheet__icon--danger"><i class="fas fa-exclamation-triangle"></i></div>'
            : '',
        hapticType: destructive ? 'warning' : 'tap',
        actionsHTML: `
            <button type="button" class="sheet__action" data-confirm-sheet="cancel">${escapeHtml(cancelLabel)}</button>
            <button type="button" class="sheet__action ${destructive ? 'sheet__action--danger' : 'sheet__action--primary'}" data-confirm-sheet="confirm">${escapeHtml(confirmLabel)}</button>
        `,
        onWire(dlg, finish) {
            const confirmBtn = dlg.querySelector('[data-confirm-sheet="confirm"]');
            const cancelBtn = dlg.querySelector('[data-confirm-sheet="cancel"]');
            confirmBtn.addEventListener('click', () => finish(true));
            cancelBtn.addEventListener('click', () => finish(false));
            return { cancelValue: false, focusEl: destructive ? cancelBtn : confirmBtn };
        },
    });
}

/**
 * Text-input sheet replacing native prompt(). Resolves the trimmed value on
 * confirm (may be ''), or null on cancel / backdrop / Escape — matching
 * native prompt's null-on-cancel contract so `if (!name) return;` call sites
 * keep working.
 *
 * @param {object} opts
 * @param {string} opts.title
 * @param {string} [opts.message]
 * @param {string} [opts.placeholder]
 * @param {string} [opts.initialValue]
 * @param {string} [opts.confirmLabel]
 * @param {string} [opts.cancelLabel]
 * @param {boolean} [opts.destructive] - the confirm button is red
 * @returns {Promise<string|null>}
 */
export function promptSheet({ title, message = '', placeholder = '', initialValue = '', confirmLabel = 'Save', cancelLabel = 'Close', destructive = false }) {
    return openSheet({
        title,
        message,
        bodyHTML: `
            <div class="confirm-sheet__input-wrap">
                <input type="text" class="field-input confirm-sheet__input"
                       value="${escapeHtml(initialValue)}"
                       placeholder="${escapeHtml(placeholder)}"
                       enterkeyhint="done">
            </div>
        `,
        actionsHTML: `
            <button type="button" class="sheet__action" data-confirm-sheet="cancel">${escapeHtml(cancelLabel)}</button>
            <button type="button" class="sheet__action ${destructive ? 'sheet__action--danger' : 'sheet__action--primary'}" data-confirm-sheet="confirm">${escapeHtml(confirmLabel)}</button>
        `,
        onWire(dlg, finish) {
            const input = dlg.querySelector('.confirm-sheet__input');
            const confirmBtn = dlg.querySelector('[data-confirm-sheet="confirm"]');
            const cancelBtn = dlg.querySelector('[data-confirm-sheet="cancel"]');
            confirmBtn.addEventListener('click', () => finish(input.value.trim()));
            cancelBtn.addEventListener('click', () => finish(null));
            input.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') finish(input.value.trim());
            });
            return { cancelValue: null, focusEl: input };
        },
    });
}

const SAVE_DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/**
 * "Save this workout": a name, and the days they usually do it (today is
 * already picked; none is fine). Resolves { name, days } or null.
 * @param {object} o
 * @param {string} [o.initialValue]
 * @param {string} o.today - full lowercase day name, as suggestedDays stores it
 * @param {boolean} [o.named] - false: only the days, for a workout that has its name
 */
export function saveWorkoutSheet({ initialValue = '', today, title = 'Save this workout', named = true, daysLabel = 'Usually on' }) {
    return openSheet({
        title,
        bodyHTML: `
            <div class="confirm-sheet__input-wrap"${named ? '' : ' hidden'}>
                <input type="text" class="field-input confirm-sheet__input" value="${escapeHtml(initialValue)}"
                       placeholder="Name, like Push or Leg day" aria-label="Workout name" enterkeyhint="done">
            </div>
            <div class="confirm-sheet__days" role="group" aria-label="${daysLabel}">
                <div class="group-label">${daysLabel}</div>
                <div class="te-details__day-chips">
                    ${SAVE_DAYS.map(d => `<button type="button" class="day-chip${d === today ? ' active' : ''}" data-day="${d}" aria-pressed="${d === today}" aria-label="${d[0].toUpperCase()}${d.slice(1)}">${d[0].toUpperCase()}</button>`).join('')}
                </div>
            </div>
        `,
        actionsHTML: `
            <button type="button" class="sheet__action" data-confirm-sheet="cancel">Not now</button>
            <button type="button" class="sheet__action sheet__action--primary" data-confirm-sheet="confirm">${named ? 'Save workout' : 'Save days'}</button>
        `,
        onWire(dlg, finish) {
            const input = dlg.querySelector('.confirm-sheet__input');
            const save = () => {
                const name = input.value.trim();
                if (named && !name) { input.focus(); return; }
                finish({ name, days: [...dlg.querySelectorAll('.day-chip.active')].map(b => b.dataset.day) });
            };
            dlg.querySelectorAll('.day-chip').forEach(b => b.addEventListener('click', () => {
                b.setAttribute('aria-pressed', String(b.classList.toggle('active')));
            }));
            dlg.querySelector('[data-confirm-sheet="confirm"]').addEventListener('click', save);
            dlg.querySelector('[data-confirm-sheet="cancel"]').addEventListener('click', () => finish(null));
            input.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); });
            return { cancelValue: null, focusEl: named ? input : dlg.querySelector('.day-chip') };
        },
    });
}
