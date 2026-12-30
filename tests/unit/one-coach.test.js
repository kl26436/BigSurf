// One coach (Dec 2026): one button on the bottom bar and one in a workout open
// it, and nothing in the app sends it words by itself. Static check over the
// sources, because another way in is one line away and passes every other test.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(__dirname, '../..');
const files = (dir) => fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap(f => (f.isDirectory() ? files(`${dir}/${f.name}`) : f.name.endsWith('.js') ? [`${dir}/${f.name}`] : []));
const sources = [...files('js'), 'index.html'].map(f => [f, fs.readFileSync(path.join(root, f), 'utf8')]);
const calls = (re) => sources.flatMap(([f, src]) => src.split('\n').filter(l => re.test(l) && !/^\s*(\/\/|\*|import|export|window\.)/.test(l)).map(() => f));

describe('one way in', () => {
    it('the bottom bar and the workout screen open it, Monday’s notification, and “worse” on Home about something sore', () => {
        expect(calls(/toggleCoach\(\)/).sort()).toEqual(['js/core/ui/navigation.js', 'js/core/ui/navigation.js', 'js/core/workout/active-workout-ui.js']);
        expect(calls(/openCoach\(\)/).sort()).toEqual(['js/core/features/ai-coach-ui.js', 'js/core/ui/coach-panel.js', 'js/core/ui/for-now-ui.js']);
        expect(calls(/bottomNavTo\('ai-coach'\)/)).toEqual(['index.html']);
        expect(calls(/navigateTo\('ai-coach'\)/)).toEqual([]);
    });
    it('no button names the coach but the coach’s own', () => {
        const named = calls(/(<button[^>]*>|label: ')\s*(Talk to|Ask|Tell) (your|the) coach/).filter(f => f !== 'js/core/ui/coach-panel.js');
        expect(named).toEqual(['js/core/ui/plan-start-ui.js']); // about one exercise of a plan being tried out, in the panel under it
    });
});
