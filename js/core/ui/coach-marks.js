// What the coach would change, marked on the page they're looking at: in Home's
// list of today's exercises, and under the day on the Plan page. Those pages
// call drawMarks() when they've drawn themselves. Places carry data-coach-day,
// the workout's id.

import { escapeHtml } from './ui-helpers.js';
import { setsLine } from '../features/plan-start.js';

const TAG = { in: 'Would come in', out: 'Would go', changed: 'Would change', moved: 'Would move' };

let _marks = []; // { templateId, rows: [{ row, tag }], was: rows }

const same = (a, b) => String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
const tagHTML = (tag) => `<span class="own-tag own-tag--${tag}">${TAG[tag]}</span>`;

function setsWords({ row, tag }, was) {
    const old = tag === 'changed' ? was.find(r => same(r.name, row.name)) : null;
    return old && setsLine(old) !== setsLine(row) ? `${setsLine(row)}, was ${setsLine(old)}` : setsLine(row);
}

function make(className, html) {
    const el = document.createElement('div');
    el.className = `coach-mark ${className}`;
    el.innerHTML = html;
    return el;
}

/** Home lists the exercises, so each is marked where it is. */
function markList(place, { rows, was }) {
    let last = null;
    for (const m of rows) {
        const there = [...place.querySelectorAll('.home-ex')].find(el => same(el.querySelector('.home-ex__name')?.textContent, m.row.name));
        if (there) {
            last = there;
            if (!m.tag) continue;
            there.classList.add(`own-row--${m.tag}`);
            there.querySelector('.home-ex__name').insertAdjacentHTML('afterend', `<span class="coach-mark">${tagHTML(m.tag)}</span>`);
            if (m.tag === 'changed') there.insertAdjacentHTML('beforeend', `<span class="coach-mark home-ex__line">${escapeHtml(setsWords(m, was))}</span>`);
        } else if (m.tag === 'in') {
            const el = make('home-ex own-row--in', `<span class="home-ex__name">${escapeHtml(m.row.name)}</span>${tagHTML('in')}<span class="home-ex__line">${escapeHtml(setsLine(m.row))}</span>`);
            if (last) last.after(el); else place.prepend(el);
            last = el;
        }
    }
}

/** The Plan page only names the workout, so what would change goes under it. */
function markDay(place, { rows, was }) {
    place.after(make('coach-changes', rows.filter(m => m.tag).map(m => `
        <div class="own-row--${m.tag}"><span class="home-ex__name">${escapeHtml(m.row.name)}</span>${tagHTML(m.tag)}<span class="home-ex__line">${escapeHtml(setsWords(m, was))}</span></div>`).join('')));
}

export function drawMarks() {
    document.querySelectorAll('.coach-mark').forEach(el => el.remove());
    for (const tag of Object.keys(TAG)) document.querySelectorAll(`.own-row--${tag}`).forEach(el => el.classList.remove(`own-row--${tag}`));
    for (const m of _marks) {
        for (const place of document.querySelectorAll('[data-coach-day]')) {
            if (place.dataset.coachDay !== m.templateId) continue;
            if (place.classList.contains('home-list')) markList(place, m); else markDay(place, m);
        }
    }
}

export function setMarks(marks) {
    _marks = marks || [];
    drawMarks();
}

/** The first one, for bringing it into view. */
export const firstMark = () => [...document.querySelectorAll('.coach-mark, .own-row--out')].find(el => el.getClientRects().length) || null;
