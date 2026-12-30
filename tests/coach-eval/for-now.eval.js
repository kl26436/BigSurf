// The paid test of workouts that are different for a while: `npx vitest run --config vitest.eval.config.js tests/coach-eval/for-now.eval.js`.
// Needs ANTHROPIC_API_KEY. Starts no new talk past EVAL_MAX_DOLLARS (2.5).
import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { TALKS } from './for-now-talks.js';
import { runTalk, checksFor } from './move-days-talks.js';
import { requestHeaders } from '../../functions/coach-prompts.js';

const KEY = process.env.ANTHROPIC_API_KEY;
const MAX = Number(process.env.EVAL_MAX_DOLLARS) || 2.5;
const ONLY = (process.env.EVAL_ONLY || '').split(',').map(s => s.trim()).filter(Boolean);
let dollars = 0;
const records = [];

async function callRound(body) {
    const r = await fetch('https://api.anthropic.com/v1/messages', { method: 'POST', headers: requestHeaders(KEY, body), body: JSON.stringify(body) });
    if (!r.ok) throw new Error(`Claude API ${r.status}: ${(await r.text().catch(() => '')).slice(0, 300)}`);
    const j = await r.json();
    const u = j.usage || {};
    dollars += (((u.input_tokens || 0) + 1.25 * (u.cache_creation_input_tokens || 0) + 0.1 * (u.cache_read_input_tokens || 0)) * 4 + (u.output_tokens || 0) * 20) / 1e6;
    return { blocks: j.content || [], stopReason: j.stop_reason, usage: { inputTokens: u.input_tokens || 0, outputTokens: u.output_tokens || 0 } };
}

describe.skipIf(!KEY)('different for a while', () => {
    // Four at a time, so it takes a minute or two.
    it.concurrent.each(TALKS.filter(t => !ONLY.length || ONLY.includes(t.id)))('$id', async (talk) => {
        if (dollars >= MAX) { records.push({ id: talk.id, skipped: 'the money ran out', checks: [] }); return; }
        const run = await runTalk(talk, { callRound }).catch(e => ({ id: talk.id, error: e.message, turns: [] }));
        records.push({ ...run, checks: run.error ? [{ id: 'answered', pass: false, detail: run.error }] : checksFor(talk, run) });
        expect(run.error).toBeUndefined();
    });
    afterAll(() => {
        const checks = records.flatMap(r => r.checks);
        const out = { at: new Date().toISOString(), dollars: Math.round(dollars * 100) / 100, passed: checks.filter(c => c.pass).length, of: checks.length, skipped: records.filter(r => r.skipped).length, talks: records };
        const dir = path.join(__dirname, 'results');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, `for-now-${out.at.replace(/[:.]/g, '-')}.json`), JSON.stringify(out, null, 2));
        console.log(`\n${out.passed} of ${out.of} checks passed, $${out.dollars}, ${out.skipped} talks not started`);
        for (const r of records) for (const c of r.checks) if (!c.pass) console.log(`  ${r.id}: ${c.id}: ${c.detail}`);
    });
});
