// Rows with a decision on each: what it is, its buttons, and Undo once it's
// settled. The owner's two lists use it, "Needs you" and the shared gyms.
//
// A row: { key, why?, name, more, page?, picture?, choices }. A choice:
// { label, does, done, back?, danger?, primary?, sure?, resets?, opens? }. `does` is what
// decideShared gets, or a function. `back` names the choice that takes it back.
// `resets` puts the row back to unanswered. `opens` only shows something.

import { decideShared } from '../data/shared-gyms-data.js';
import { isOfflineError } from '../data/offline.js';
import { isPhoto } from './machine-row.js';
import { escapeHtml, escapeAttr, showNotification } from './ui-helpers.js';
import { confirmSheet } from './confirm-sheet.js';
import { once } from './busy.js';

/** @param {() => void} paint - draws the list again */
export function decisionRows(paint) {
    const settled = new Map(); // row key → the choice made, while the list is open

    function html(row, i) {
        const now = settled.get(row.key);
        const tap = (choice, label) => {
            const c = row.choices[choice];
            const kind = c.danger ? 'btn-danger' : c.primary && !now ? 'btn-primary' : 'btn-secondary';
            return `<button type="button" class="btn ${kind} btn-small" data-row="${i}" data-choice="${choice}" aria-label="${escapeAttr(`${label}: ${row.name}`)}">${label}</button>`;
        };
        const buttons = now ? (row.choices[now].back ? tap(row.choices[now].back, 'Undo') : '')
            : Object.entries(row.choices).filter(([, c]) => c.label).map(([k, c]) => tap(k, c.label)).join('');
        const page = /^https:\/\//.test(row.page || '') ? `<a class="shared-lists__link" href="${escapeAttr(row.page)}" target="_blank" rel="noopener noreferrer">See the page</a>` : '';
        return `
        <div class="shared-lists__row">
            ${isPhoto(row.picture) ? `<img class="machine-shot" src="${escapeAttr(row.picture)}" alt="The photo to decide on">` : ''}
            <div class="shared-lists__words">
                ${row.why ? `<div class="shared-lists__why">${escapeHtml(row.why)}</div>` : ''}
                <div class="shared-lists__name">${escapeHtml(row.name)}</div>
                <div class="shared-lists__why">${escapeHtml(now ? row.choices[now].done : row.more)} ${page}</div>
            </div>
            <div class="shared-lists__buttons">${buttons}</div>
        </div>`;
    }

    function choose(row, choice) {
        const picked = row?.choices[choice];
        if (!picked) return undefined;
        if (picked.opens) return picked.opens();
        return once(`decide-${row.key}`, async () => {
            if (picked.sure && !(await confirmSheet(picked.sure))) return;
            try {
                await (typeof picked.does === 'function' ? picked.does() : decideShared(picked.does));
                if (picked.resets) settled.delete(row.key); else settled.set(row.key, choice);
                showNotification(picked.done, 'success');
            } catch (error) {
                if (!isOfflineError(error)) console.error('❌ Saving a decision failed:', error);
                // The server's own words say why, like a gym renamed since.
                const said = /failed-precondition|not-found/.test(error?.code || '') ? error.message : null;
                showNotification(said || "Couldn't save that — try again", 'error');
            }
            paint();
        });
    }

    return {
        html, choose, clear: () => settled.clear(),
        listen: (body, rows) => body.addEventListener('click', (e) => {
            const el = e.target.closest('[data-row]');
            if (el) choose(rows()[Number(el.dataset.row)], el.dataset.choice);
        }),
    };
}
