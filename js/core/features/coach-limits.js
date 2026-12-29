// What to say when the coach has used up what it may cost (functions/ai-budget.js
// and the daily counts). Pure.

/** @param {'day'|'month'} until - from the server; 'month' is also Kevin's own limit at Anthropic */
export const limitWords = (until, day = 'That’s all your coach can answer today. You can talk again tomorrow.') =>
    (until === 'month' ? 'Your coach is all used up for this month. It’s back on the 1st, and everything else still works.' : day);

/** From a refused request: 'day' or 'month'. */
export async function limitFrom(resp) {
    try { return (await resp.json()).until === 'month' ? 'month' : 'day'; } catch { return 'day'; }
}
