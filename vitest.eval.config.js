import { defineConfig } from 'vitest/config';

// AP-20 — the coach eval: real API calls, so it never runs with `npm test`.
// `npm run eval:coach` (see tests/coach-eval/coach.eval.js for env knobs).
export default defineConfig({
    test: {
        environment: 'node',
        include: ['tests/coach-eval/**/*.eval.js'],
        globals: true,
        maxConcurrency: 4,
        testTimeout: 1500000, // three answers, each up to a few minutes
        hookTimeout: 60000,
        fileParallelism: false,
    },
});
