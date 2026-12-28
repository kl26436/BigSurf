// One type of plan as a card: its days as colors, why it suits them, the catch
// and how long to stay on it. Drawn the same after the questions
// (plan-start-ui.js) and in the coach's chat (coach-plan-cards.js).

import { colorOf } from '../features/order-view.js';
import { escapeHtml, escapeAttr } from './ui-helpers.js';

export const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One mark per day in the color of what it trains; a day off is gray. @param {Array<string|null>} days - workout names, null for a day off */
export function daysStrip(days) {
    return `<div class="order-strip plan-type__strip" aria-hidden="true">${days.map(name => `<span class="order-strip__day cat-txt-${name ? colorOf({ name }) : 'none'}"></span>`).join('')}</div>`;
}

export function roundLine(days) {
    const off = days.filter(d => !d).length;
    return `${count(days.length - off, 'workout')}${off ? ` and ${count(off, 'day')} off` : ''}, then it starts again`;
}

/**
 * @param {{name:string, about?:string, why?:string, catch?:string, stay?:[number,number]|null, days:Array<string|null>}} type
 * @param {{pick?: string, note?: string, facts?: Array<[string, string]>, onClick: string}} opts - pick: the words over the one we'd choose ·
 *   note: under that, about this showing of it · facts: more rows after the reason; with them, how the days run is one of the rows
 */
export function typeCard({ name, about = '', why = '', catch: snag = '', stay = null, days }, { pick = '', note = '', facts = null, onClick }) {
    const row = (label, text) => (text ? `<div class="plan-type__why"><span class="plan-type__label">${label}</span> ${escapeHtml(text)}</div>` : '');
    const said = about && !/[.!?]$/.test(about) ? `${about}.` : about;
    return `
        <section class="hero-card plan-type">
            ${pick ? `<div class="plan-type__pick">${escapeHtml(pick)}</div>` : ''}
            ${note ? `<div class="plan-type__pick">${escapeHtml(note)}</div>` : ''}
            <h3 class="plan-type__name">${escapeHtml(name)}</h3>
            ${daysStrip(days)}
            <p class="plan-type__about">${escapeHtml((facts ? said : `${said} ${roundLine(days)}.`).trim())}</p>
            ${row('Why it suits you', why)}
            ${(facts || []).map(([label, text]) => row(label, text)).join('')}
            ${row('The catch', snag && !/[.!?]$/.test(snag) ? `${snag}.` : snag)}
            ${row('Stay on it', Array.isArray(stay) ? `${stay[0]} to ${stay[1]} weeks` : '')}
            <button type="button" class="btn ${pick ? 'btn-primary' : 'btn-secondary'} btn-block" onclick="${onClick}" aria-label="${escapeAttr(`See ${name}`)}">See this plan</button>
        </section>`;
}
