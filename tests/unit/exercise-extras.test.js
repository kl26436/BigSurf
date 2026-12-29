// The less common exercises (`extra`) and the short ones to finish a workout
// with (`addOn`): what each rule may do with them.
import { describe, it, expect } from 'vitest';
import seed from '../../data/exercises.json';
import { buildPool, standIns, isCompound, shapeOf, isExtra } from '../../js/core/features/exercise-pool.js';
import { addOns, areaOf, ADD_ONS, SMALL_AREAS } from '../../js/core/features/add-ons.js';
import { planChanges } from '../../js/core/features/exercise-clock.js';
import { buildProgram, PROGRAMS } from '../../js/core/features/program-catalog.js';
import { inferPattern } from '../../js/core/features/movement-patterns.js';
import { EQUIPMENT_LEVELS } from '../../js/core/features/gym-profile.js';

const T = '2027-01-10';
const ago = (n) => { const d = new Date(`${T}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };
const did = (name, days, n = 3, extra = {}) => ({ date: ago(days), completedAt: 'x', exercises: { exercise_0: { name, sets: Array.from({ length: n }, () => ({ reps: 12, weight: 20 })), ...extra } } });
const extras = seed.filter(e => e.extra);
const full = (o = {}) => buildPool({ library: seed, level: 'full', ...o });

describe('the labels', () => {
    it('are enough for the rules to use every one', () => {
        expect(extras.length).toBeGreaterThan(80);
        for (const e of extras) {
            expect([1, 2, 3], e.name).toContain(e.learn);
            expect([undefined, 'also', 'only'], e.name).toContain(e.addOn);
            expect(['Machine', 'Cable', 'Dumbbell', 'Barbell', 'Kettlebell', 'Band', 'Bodyweight'], e.name).toContain(e.equipmentType);
            expect(e.weight, `${e.name}: a starting weight nobody checked`).toBe(0);
            if (['Band', 'Kettlebell'].includes(e.equipmentType)) expect(e.setup, e.name).toBe(e.equipmentType.toLowerCase());
        }
    });
    it('`like` names an exercise it can really stand in for', () => {
        for (const e of extras.filter(x => x.like)) {
            const like = seed.find(x => x.name === e.like);
            expect(like, `${e.name} is like ${e.like}`).toBeTruthy();
            expect(like.extra, e.like).toBeUndefined();
            expect([like.pattern, isCompound(like), shapeOf(like.name)], `${e.name} / ${e.like}`).toEqual([e.pattern, isCompound(e), shapeOf(e.name)]);
        }
        expect(extras.filter(e => !e.like).map(e => e.name)).toEqual(['Tibialis Raise', 'Hip Press']);
    });
    it('one nobody has labelled can be searched for, but no rule picks it', () => {
        const lib = [...seed, { name: 'Odd Curl', equipmentType: 'Dumbbell', pattern: 'elbow-flex', extra: true }];
        expect(buildPool({ library: lib, level: 'full' }).some(o => o.name === 'Odd Curl')).toBe(false);
        expect(buildPool({ library: lib, level: 'full', workouts: [did('Odd Curl', 5)] }).some(o => o.name === 'Odd Curl')).toBe(true);
    });
});

describe("machines' own exercises", () => {
    const NEW = { 'Machine Squat': 'knee-dominant', 'Shrug Machine': 'shrug', 'Hip Press': 'hip-dominant', 'Chest-Supported Row Machine': 'horizontal-pull', 'Wrist Curl Machine': 'elbow-flex' };
    it('are in the list once, less common, for the movement their name says', () => {
        for (const [name, pattern] of Object.entries(NEW)) {
            expect(seed.filter(e => [e.name, ...(e.aka || [])].some(n => n.toLowerCase() === name.toLowerCase())), name).toHaveLength(1);
            expect(seed.find(e => e.name === name)).toMatchObject({ pattern, equipmentType: 'Machine', extra: true, setup: 'special machine' });
            expect(inferPattern({ name }), name).toBe(pattern);
        }
        // Machines' names, not movements.
        for (const name of ['45 Degree Linear Row', 'Incline Row', 'Forearm Machine']) expect(seed.some(e => e.name === name), name).toBe(false);
        expect(seed.find(e => e.name === 'Hip Press').tags).toEqual(['glutes', 'quads', 'compound']);
    });
});

describe('bands and kettlebells', () => {
    const has = (o, name) => buildPool({ library: seed, ...o }).some(x => x.name === name);
    it('are never assumed at any size of gym', () => {
        for (const level of EQUIPMENT_LEVELS) for (const n of ['Band Row', 'Kettlebell Gorilla Row', 'Kettlebell Swing']) expect(has({ level }, n), `${level} ${n}`).toBe(false);
    });
    it('count once they say so, save one at that gym, or do one', () => {
        expect(has({ level: 'home', gear: ['band'] }, 'Band Row')).toBe(true);
        expect(has({ level: 'home', gear: ['bench'] }, 'Dumbbell Bench Press')).toBe(true);
        const saved = [{ id: 'k', name: 'Kettlebells', locations: ['Gym'] }];
        expect(has({ level: 'standard', location: 'Gym', equipment: saved }, 'Kettlebell Gorilla Row')).toBe(true);
        expect(has({ level: 'standard', location: 'Hotel', equipment: saved }, 'Kettlebell Gorilla Row')).toBe(false);
        expect(has({ level: 'home', workouts: [did('Band Row', 9)] }, 'Band Row')).toBe(true);
    });
    it('a trap bar at home still needs saying, and saying it doesn’t put a barbell rack there', () => {
        expect(has({ level: 'home', gear: ['trap bar'] }, 'Barbell Back Squat')).toBe(false);
    });
});

describe('swapping them in', () => {
    const row = { name: 'Cable Lateral Raise', equipmentType: 'Cable', pattern: 'lateral-delt' };
    const at = (o = {}, pool = full()) => standIns(row, pool, { today: T, library: seed, ...o });
    const firstExtra = (l) => l.findIndex(isExtra);
    it('the usual ones come first while any is fresh, then a less common one beats a stale usual one', () => {
        const fresh = at();
        expect(fresh.slice(0, firstExtra(fresh)).map(o => o.name)).toEqual(expect.arrayContaining(['Dumbbell Lateral Raise', 'Lateral Raise Machine']));
        const worn = ['Dumbbell Lateral Raise', 'Lateral Raise Machine', 'Leaning Dumbbell Lateral Raise'].map((n, i) => did(n, 20 + i));
        expect(isExtra(at({}, full({ workouts: worn }))[0])).toBe(true);
    });
    it('someone new gets them only when nothing else is left; “a lot” mixes them in', () => {
        const worn = [did('Dumbbell Lateral Raise', 20)];
        const last = at({ extras: 'last' }, full({ workouts: worn }));
        expect(last.slice(firstExtra(last)).every(isExtra)).toBe(true);
        expect(firstExtra(at({ extras: 'sooner' }))).toBeLessThan(firstExtra(at()));
    });
    it('a main lift never hands over to one they haven’t done', () => {
        const main = { name: 'Dumbbell Bench Press', equipmentType: 'Dumbbell', pattern: 'horizontal-push' };
        expect(standIns(main, full(), { today: T, library: seed, newExercise: 'main' }).some(isExtra)).toBe(false);
        expect(standIns(main, full(), { today: T, library: seed }).some(isExtra)).toBe(true);
    });
    it('an exercise and its machine, or its old name, are the same exercise', () => {
        const for_ = (name, pattern) => standIns({ name, pattern }, full(), { today: T, library: seed }).map(o => o.name);
        expect(for_('Back Extension', 'hip-dominant')).toEqual(['Reverse Hyperextension']);
        expect(for_('Converging Chest Press')).not.toContain('Seated Chest Press');
    });
    it('sore joints and difficulty count as they do for any other', () => {
        const small = { name: 'Leg Extension', equipmentType: 'Machine', pattern: 'knee-dominant' };
        expect(standIns(small, full(), { today: T, library: seed, avoid: { joints: ['knee'] } })).toEqual([]);
        expect(standIns({ name: 'Pull-Up', pattern: 'vertical-pull' }, full(), { today: T, library: seed, maxLearn: 2 }).map(o => o.name)).not.toContain('Neutral-Grip Pull-Up');
    });
    it('unfamiliar or much harder, not both, unless they’ve done it before', () => {
        const small = { name: 'Leg Extension', equipmentType: 'Machine', pattern: 'knee-dominant' };
        expect(standIns(small, full(), { today: T, library: seed }).map(o => o.name)).not.toContain('Sissy Squat');
        expect(standIns(small, full({ workouts: [did('Sissy Squat', 100)] }), { today: T, library: seed }).map(o => o.name)).toContain('Sissy Squat');
    });
    it('an exercise that only finishes a workout never fills a slot in one', () => {
        const only = seed.filter(e => e.addOn === 'only').map(e => e.name);
        for (const e of seed.filter(x => x.pattern !== 'cardio')) {
            const got = standIns({ name: e.name }, full({ gear: ['band'] }), { today: T, library: seed }).map(o => o.name);
            expect(got.filter(n => only.includes(n)), e.name).toEqual([]);
        }
    });
    it('the weekly changes use them once the usual ones have had a turn', () => {
        const names = ['Dumbbell Lateral Raise', 'Lateral Raise Machine', 'Leaning Dumbbell Lateral Raise'];
        const workouts = [...Array.from({ length: 9 }, (_, i) => ({ ...did('Cable Lateral Raise', 2 + i * 7), templateId: 't' })), ...names.map((n, i) => did(n, 70 + i))];
        const run = (o) => planChanges({ templates: [{ id: 't', name: 'T', exercises: [row, { name: 'Leg Press' }, { name: 'Plank' }] }], workouts, pool: full({ workouts }), library: seed, today: T, ...o }).changes.find(c => c.from === row.name);
        expect(seed.find(e => e.name === run({}).to).extra).toBe(true);
        expect(seed.find(e => e.name === run({ maxLearn: 2 }).to).extra).toBeUndefined();
    });
});

describe('no more than two in a workout', () => {
    it('whatever the setting', () => {
        const ours = ['Zottman Curl', 'Tate Press'];
        const rows = [...ours, 'Cable Lateral Raise', 'Rear Delt Cable Fly'].map(name => ({ name }));
        const worn = seed.filter(e => !e.extra && ['lateral-delt', 'rear-delt'].includes(e.pattern)).map(e => did(e.name, 30));
        const workouts = [...worn, ...Array.from({ length: 9 }, (_, i) => ({ date: ago(2 + i * 7), completedAt: 'x', templateId: 't', exercises: Object.fromEntries(rows.slice(2).map((r, k) => [`exercise_${k}`, { name: r.name, sets: [{ reps: 12, weight: 20 }] }])) }))];
        for (const variety of ['steady', 'some', 'lots']) {
            const { changes } = planChanges({ templates: [{ id: 't', name: 'T', exercises: rows }], workouts, pool: full({ workouts }), library: seed, today: T, variety });
            expect(changes.filter(c => !ours.includes(c.from) && extras.some(e => e.name === c.to)), variety).toEqual([]);
        }
    });
});

describe('a new plan', () => {
    it('starts from the usual exercises, at every size of gym with enough of them', () => {
        for (const level of ['full', 'standard', 'hotel']) for (const id of Object.keys(PROGRAMS)) for (const days of [2, 3, 4, 5, 6]) {
            const p = buildProgram(id, { days, minutes: 60, goal: 'both', experience: 'years', pool: buildPool({ library: seed, level }) });
            const got = (p?.days || []).flatMap(d => d.exercises.map(e => e.name));
            expect(got.filter(n => seed.find(e => e.name === n).extra), `${id} ${level} ${days}`).toEqual([]);
        }
    });
    it('keeps one they already do', () => {
        const workouts = Array.from({ length: 6 }, (_, i) => did('Spider Curl', i * 5));
        expect(full({ workouts }).find(o => o.name === 'Spider Curl')).toMatchObject({ extra: true, regular: true });
        expect(isExtra(full({ workouts }).find(o => o.name === 'Spider Curl'))).toBe(false);
    });
});

describe('something short to finish with', () => {
    const push = ['Dumbbell Bench Press', 'Dumbbell Shoulder Press', 'Cable Chest Fly', 'Triceps Pushdown'];
    const ask = (o = {}, pool = full({ workouts: o.workouts })) => addOns(pool, { inWorkout: push, workouts: [], library: seed, today: T, ...o });
    it('one extra for an area is enough for a day, unless they asked for more', () => {
        const [first] = ask();
        const after = { inWorkout: [...push.map(n => (typeof n === 'string' ? { name: n } : n)), { name: first.name, _addOn: true }], added: 1 };
        expect(ask(after).length).toBeGreaterThan(0);
        expect(ask(after).map(p => p.area)).not.toContain(first.area);
        expect(ask({ ...after, bringUp: [first.area] })[0].area).toBe(first.area);
    });
    it('offers up to three, each for a different area, two sets, with a reason', () => {
        const got = ask();
        expect(got).toHaveLength(3);
        expect(new Set(got.map(o => o.area)).size).toBe(3);
        for (const o of got) { expect(o.sets).toBe(ADD_ONS.sets); expect(o.reps).toBeGreaterThan(0); expect(o.why).toMatch(/\.$/); expect(push).not.toContain(o.name); }
    });
    it('what they asked to bring up comes first, even when today has some already', () => {
        expect(ask({ bringUp: ['shoulders'], inWorkout: [...push, 'Cable Lateral Raise'] })[0]).toMatchObject({ area: 'shoulders', why: 'You want to bring up your shoulders.' });
    });
    it('then whatever has had the least work, and never what’s had enough', () => {
        const workouts = [1, 4, 8, 11].flatMap(d => [did('Single-Leg Calf Raise', d, 5), did('Plank', d, 5), did('Dumbbell Hammer Curl', d, 2)]);
        const areas = ask({ workouts, limit: 10 }).map(o => o.area);
        expect(areas).not.toContain('calves');
        expect(areas).not.toContain('core');
        expect(areas).toContain('biceps');
        expect(areas.indexOf('glutes')).toBeLessThan(areas.indexOf('biceps'));
    });
    it('fills in grip, shins and rotator cuff when the plan leaves them out', () => {
        const found = ask({ limit: 20 }).map(o => o.area);
        for (const a of ['grip', 'shins', 'rotator cuff']) expect(found).toContain(a);
        expect(ask({ limit: 20, workouts: [did('Tibialis Raise', 6)] }).map(o => o.area)).not.toContain('shins');
    });
    it('one area on request, with nothing sore and nothing too hard', () => {
        expect(ask({ area: 'glutes' }).every(o => o.area === 'glutes')).toBe(true);
        expect(ask({ area: 'quads', avoid: { joints: ['knee'] } })).toEqual([]);
        expect(ask({ limit: 20, maxLearn: 2 }).map(o => seed.find(e => e.name === o.name).learn)).not.toContain(3);
        expect(ask({ limit: 3, area: 'shoulders', isNew: true }).every(o => !o.extra)).toBe(true);
    });
    it('nothing on a lighter day, or after two', () => {
        expect(ask({ light: true })).toEqual([]);
        expect(ask({ added: 2 })).toEqual([]);
        expect(ask({ added: 1 })).not.toEqual([]);
    });
    it('gives something else next time', () => {
        const [first] = ask({ area: 'core' });
        expect(ask({ area: 'core', workouts: [did(first.name, 7)] })[0].name).not.toBe(first.name);
    });
    it('has a choice for every muscle even at home, and every add-on is for something', () => {
        const at = (level) => new Set(buildPool({ library: seed, level }).filter(o => o.addOn).map(areaOf));
        for (const m of ['chest', 'shoulders', 'quads', 'hamstrings', 'glutes', 'biceps', 'triceps', 'calves', 'core']) for (const level of EQUIPMENT_LEVELS) expect(at(level).has(m), `${level} ${m}`).toBe(true);
        for (const e of seed.filter(x => x.addOn)) expect(areaOf(e), e.name).toBeTruthy();
        expect(SMALL_AREAS.every(a => at('full').has(a))).toBe(true);
        expect(inferPattern({ name: 'Tibialis Raise' })).toBe('calf');
    });
});
