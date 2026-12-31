// What to say when the coach has used up what it may cost (functions/ai-budget.js
// and the daily counts). Pure.

/** @param {'day'|'month'|'off'} until - from the server; 'month' is also Kevin's own limit at Anthropic, 'off' is Kevin's switch for people who aren't friends */
export const limitWords = (until, day = 'That’s all your coach can answer today. You can talk again tomorrow.') =>
    (until === 'off' ? 'Your coach is off right now. Everything else still works.' : until === 'month' ? 'Your coach is all used up for this month. It’s back on the 1st, and everything else still works.' : day);

/** From a refused request: 'day', 'month' or 'off'. */
export async function limitFrom(resp) {
    try { const { until } = await resp.json(); return ['month', 'off'].includes(until) ? until : 'day'; } catch { return 'day'; }
}

/** What strangers may use in a month, in dollars (LIMITS.strangersMonth in functions/ai-budget.js). */
export const STRANGERS_MONTH = 10;

/** Did Kevin let this person in as a friend? The same rule as isFriend in functions/access.js. */
export const isFriend = (p) => p?.status === 'in' && p.friend !== false;
