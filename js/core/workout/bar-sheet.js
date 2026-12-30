// "Which bar?" — the usual bars, your own, and a way to add one. Shared by the
// lift screen and the History editor. A tap picks; Done only closes.

import { AppState } from '../utils/app-state.js';
import { escapeHtml, showNotification, unitLabel } from '../ui/ui-helpers.js';
import { openSheet, closeSheet } from '../ui/sheet.js';
import { barsFor, barIn } from '../features/barbell.js';

const SHEET_ID = 'bar-sheet';

/** "EZ bar, 30 lb" */
export const barText = (bar) => `${bar.name}, ${bar.weight} ${unitLabel(bar.unit)}`;

/** The bar in use: the row's own, else the one that weighs what the Barbell entry says. */
export function currentBar(doc, bar) {
    if (bar) return bar;
    if (!(doc?.baseWeight > 0)) return null;
    return barsFor(doc).find((b) => barIn(b, doc.baseWeightUnit === 'kg' ? 'kg' : 'lbs') === doc.baseWeight) || null;
}

/** What was typed under "Add another bar", or null when it isn't a bar yet. */
export function readNewBar(name, weight, unit) {
    const w = Number.parseFloat(weight);
    const n = String(name || '').trim();
    return n && w > 0 ? { name: n, weight: w, unit: unit === 'kg' ? 'kg' : 'lbs' } : null;
}

/** Keep a bar on the Barbell entry. Same name replaces. */
async function saveOwnBar(doc, bar) {
    doc.bars = [...(doc.bars || []).filter((b) => b.name.toLowerCase() !== bar.name.toLowerCase()), bar];
    const { doc: ref, db, updateDoc } = await import('../data/firebase-config.js');
    await updateDoc(ref(db, 'users', AppState.currentUser.uid, 'equipment', doc.id), { bars: doc.bars });
}

/**
 * @param {{doc:object, bar?:object|null, subtitle?:string, onPick:(bar:object)=>void, onOther:()=>void}} args
 *   onOther: "Not a barbell?", which opens the machine picker
 */
export function openBarSheet({ doc, bar = null, subtitle = '', onPick, onOther }) {
    let picked = currentBar(doc, bar);
    let adding = false;
    let unit = AppState.globalUnit === 'kg' ? 'kg' : 'lbs';
    const body = () => {
        const bars = barsFor(doc);
        const rows = bars.map((b, i) => `
            <button type="button" class="row-card bar-row${b.name === picked?.name ? ' bar-row--on' : ''}" data-bar="${i}" aria-pressed="${b.name === picked?.name}">
                <span class="row-card__content">
                    <span class="row-card__title">${escapeHtml(b.name)}</span>
                    <span class="row-card__subtitle">${b.weight} ${unitLabel(b.unit)}</span>
                </span>
                ${b.name === picked?.name ? '<i class="fas fa-check" aria-hidden="true"></i>' : ''}
            </button>`).join('');
        const add = adding ? `
            <div class="bar-add">
                <label class="field-label" for="bar-add-name">Name</label>
                <input class="field-input" id="bar-add-name" autocomplete="off" maxlength="40">
                <label class="field-label" for="bar-add-weight">Weight</label>
                <div class="bar-add__weight">
                    <input class="field-input" id="bar-add-weight" type="number" inputmode="decimal" step="0.5" min="0">
                    <div class="segmented" role="group" aria-label="Weight unit">
                        <button type="button" data-unit="lbs" class="${unit === 'lbs' ? 'active' : ''}">lb</button>
                        <button type="button" data-unit="kg" class="${unit === 'kg' ? 'active' : ''}">kg</button>
                    </div>
                </div>
                <button type="button" class="btn btn-primary btn-block" data-do="save">Add and use</button>
            </div>` : `
            <button type="button" class="row-card bar-row" data-do="add">
                <span class="row-card__content">
                    <span class="row-card__title">Add another bar</span>
                    <span class="row-card__subtitle">Give it a name and a weight</span>
                </span>
                <i class="fas fa-plus" aria-hidden="true"></i>
            </button>`;
        return `<div class="group">${rows}${adding ? '' : add}</div>${adding ? add : ''}<button type="button" class="btn-text" data-do="other">Not a barbell?</button>`;
    };
    const sheet = openSheet({
        id: SHEET_ID, title: 'Which bar?', subtitle: subtitle || 'The app adds the bar to your plates.',
        bodyHTML: body(), bodyClass: 'bar-sheet',
        footerHTML: '<button type="button" class="sheet__action sheet__action--primary" data-do="done">Done</button>',
    });
    const pick = (b) => { picked = b; onPick(b); adding = false; sheet.setBody(body()); };
    sheet.el.addEventListener('click', (e) => {
        const t = e.target.closest('[data-bar], [data-unit], [data-do]');
        if (!t) return;
        if (t.dataset.bar) { pick(barsFor(doc)[Number(t.dataset.bar)]); return; }
        if (t.dataset.unit) {
            unit = t.dataset.unit;
            t.parentElement.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b === t));
            return;
        }
        const what = t.dataset.do;
        if (what === 'add') { adding = true; sheet.setBody(body()); sheet.el.querySelector('#bar-add-name')?.focus(); }
        if (what === 'done' || what === 'other') closeSheet(SHEET_ID, { immediate: what === 'other' });
        if (what === 'other') onOther();
        if (what === 'save') {
            const own = readNewBar(sheet.el.querySelector('#bar-add-name').value, sheet.el.querySelector('#bar-add-weight').value, unit);
            if (!own) { showNotification('Give the bar a name and a weight', 'warning'); return; }
            saveOwnBar(doc, own).catch((err) => {
                console.error('Saving the bar failed:', err);
                showNotification("Couldn't save the bar", 'error');
            });
            pick(own);
        }
    });
}
