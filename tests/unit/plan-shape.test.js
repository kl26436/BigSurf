// Three plans that keep changing: more kinds of plan, each fitted to the
// answers, and three new ones each time an answer changes.
import { describe, it, expect } from 'vitest';
import { withDayNames } from '../../js/core/features/workout-names.js';
import library from '../../data/exercises.json';
import { PROGRAMS, programsFor, buildProgram, buildFrom, orderFor } from '../../js/core/features/program-catalog.js';
import { nextPrograms, programChoices, whyFor } from '../../js/core/features/program-path.js';
import { suggestPrograms } from '../../js/core/features/plan-fit.js';
import { threeChoices, everyType, draftOf, rulesFrom, gymQuestion, restChoices, withOrder } from '../../js/core/features/plan-start.js';
import { dealThree, rebuildThree, shapedDraft, dayThemes, aimedSets, whyThisPlan, minutesPerSet } from '../../js/core/features/plan-shape.js';
import { musclesOf } from '../../js/core/features/exercise-pool.js';
import coachTools from '../../functions/coach-tools.js';

const TODAY = '2027-01-13';
const FIRST_ELEVEN = ['full-body', 'upper-lower', 'push-pull-legs', 'body-parts', 'strength-first', 'heavy-light', 'ppl-upper-lower', 'chest-back', 'one-area', 'eight-workouts', 'ease-back'];
const MAINS = ['Flat Barbell Bench Press', 'Leg Press', 'Lat Pulldown', 'Shoulder Press Machine'];
const LOG = [...MAINS, 'Seated Row Machine', 'Lateral Raise Machine', 'Triceps Pushdown', 'Barbell Curl', 'Leg Extension', 'Seated Leg Curl Machine', 'Calf Raise Machine', 'Cable Crunch'];
const workouts = Array.from({ length: 12 }, (_, i) => ({
    date: `2026-12-${String(2 + i * 2).padStart(2, '0')}`, completedAt: 'x',
    exercises: Object.fromEntries(LOG.filter((_, j) => j % 2 === i % 2).map((name, j) => [`exercise_${j}`, { name, sets: [{ reps: 8, weight: 100 }, { reps: 8, weight: 100 }] }])),
}));
const lifter = { days: 5, minutes: 75, goal: 'both', experience: 'some', bringUp: [], disliked: [], gear: [], gymLevel: 'full' };
const rulesOf = (answers, log = workouts) => {
    const data = { workouts: log, equipment: [], locations: [], library, plan: null };
    return { ...rulesFrom(data, answers, gymQuestion(data, { today: TODAY }), { today: TODAY }), mains: log.length ? MAINS : [], stale: [] };
};
const ids = (r) => r.choices.map(c => c.id);
const names = (plan) => [...new Set(plan.days.flatMap(d => d.exercises.map(e => e.name)))];
const size = (plan) => plan.days.reduce((n, d) => n + d.exercises.length, 0);
/** What the screen keeps between one set of cards and the next. */
const remember = (memory, r) => ({ seen: [...memory.seen.filter(id => !ids(r).includes(id)), ...ids(r)], had: { ...memory.had, ...Object.fromEntries(r.choices.map(c => [c.id, names(c.plan)])) } });
const nothing = { seen: [], had: {} };

describe('more kinds of plan', () => {
    it('five days has at least fourteen, six days eleven, and three and four have eight', () => {
        const n = (days) => programsFor({ days, experience: 'years', more: true }).length;
        expect([n(3), n(4), n(5), n(6)].map((x, i) => x >= [8, 8, 14, 11][i])).toEqual([true, true, true, true]);
    });
    it('every one says who it suits, what’s good, the catch, and how long to stay', () => {
        for (const [id, p] of Object.entries(PROGRAMS)) {
            for (const key of ['name', 'about', 'suits', 'good', 'catch', 'style', 'builds']) expect(p[key], `${id} ${key}`).toBeTruthy();
            expect(p.stay[0], id).toBeLessThan(p.stay[1]);
        }
    });
    it('no two share a name, and no name promises a number of days', () => {
        const all = Object.values(PROGRAMS).map(p => p.name);
        expect(new Set(all).size).toBe(all.length);
        expect(all.filter(n => /\d+.day/i.test(n))).toEqual([]);
        expect(PROGRAMS['body-parts'].name).toBe('Body parts');
    });
    it('a type built from its days alone is the same as one built by name', () => {
        const ctx = { ...lifter, ...rulesOf(lifter) };
        const p = PROGRAMS['upper-lower'];
        expect(buildFrom({ id: 'upper-lower', name: p.name, days: p.days }, orderFor('upper-lower', 5), ctx)).toEqual(buildProgram('upper-lower', ctx));
    });
});

describe('the coach still offers what it was tested with', () => {
    const years = { ...lifter, experience: 'years' };
    it('the same eleven types, in its look-ups and in what it can ask for', () => {
        const type = coachTools.TOOL_DEFINITIONS.find(t => t.name === 'get_plan_options') || coachTools.TOOL_DEFINITIONS.find(t => t.input_schema.properties?.type?.enum?.includes('full-body'));
        const lists = JSON.stringify(coachTools.TOOL_DEFINITIONS).match(/\["full-body"[^\]]*\]/g);
        expect(type).toBeTruthy();
        expect(lists.length).toBeGreaterThan(1);
        for (const l of lists) expect(JSON.parse(l)).toEqual(FIRST_ELEVEN);
        expect(everyType(years).map(t => t.id)).toEqual(FIRST_ELEVEN);
    });
    it('nothing new comes up by itself in a suggestion, a next step or its three', () => {
        const more = (list) => list.filter(id => PROGRAMS[id].more);
        for (const days of [2, 3, 4, 5, 6]) {
            const a = { ...years, days };
            const r = rulesOf(a);
            expect(more(programsFor(a))).toEqual([]);
            expect(more(programChoices(a).map(c => c.id))).toEqual([]);
            expect(more(ids(threeChoices(a, r)))).toEqual([]);
            expect(more(suggestPrograms(a, r).map(p => p.programId))).toEqual([]);
            for (const reason of ['review', 'bored', 'stuck', 'more', 'fewer', 'goal']) expect(more(nextPrograms({ current: 'torso-limbs', answers: a, reason, weeksOn: 10 }).map(n => n.id))).toEqual([]);
        }
    });
    it('someone on a new kind goes back to it after the easy weeks', () => {
        expect(nextPrograms({ current: 'ease-back', answers: years, reason: 'review', tried: ['torso-limbs'] })[0].id).toBe('torso-limbs');
    });
});

describe('three plans that keep changing', () => {
    it.each(['muscle', 'both'])('5 days, then 6, then 5 again: nine different kinds (%s)', (goal) => {
        let memory = nothing;
        const shown = [];
        for (const days of [5, 6, 5]) {
            const a = { ...lifter, days, goal };
            const r = dealThree(a, rulesOf(a), { ...memory, current: 'push-pull-legs' });
            expect(r.choices).toHaveLength(3);
            expect(r.choices.every(c => c.isNew && c.plan.check.ok)).toBe(true);
            shown.push(...ids(r));
            memory = remember(memory, r);
        }
        expect(new Set(shown).size).toBe(9);
        expect(shown).not.toContain('push-pull-legs');
    });
    it('the three train in different ways, and only the first is the pick', () => {
        const r = dealThree(lifter, rulesOf(lifter));
        expect(new Set(r.choices.map(c => PROGRAMS[c.id].style)).size).toBe(3);
        expect(r.choices.map(c => c.pick)).toEqual([true, false, false]);
        expect(new Set(r.choices.map(c => c.why)).size).toBe(3);
    });
    it('goes through every kind that fits before one comes round again, and then it brings different exercises', () => {
        const rules = rulesOf(lifter);
        let memory = nothing;
        let r = dealThree(lifter, rules);
        const seen = new Set();
        while (r.choices.every(c => c.isNew)) { ids(r).forEach(id => { expect(seen.has(id)).toBe(false); seen.add(id); }); memory = remember(memory, r); r = dealThree(lifter, rules, memory); }
        expect(seen.size).toBeGreaterThanOrEqual(r.fits - 2);
        const back = r.choices.filter(c => !c.isNew);
        expect(back.length).toBeGreaterThan(0);
        for (const c of back) {
            expect(c.plan.check.ok).toBe(true);
            expect(c.changed).toBe(names(c.plan).filter(n => !memory.had[c.id].includes(n)).length);
            expect(c.changed, c.id).toBeGreaterThan(4);
        }
    });
    it('strength brings strength plans first', () => {
        const a = { ...lifter, goal: 'strength' };
        expect(['strength', 'mixed']).toContain(PROGRAMS[dealThree(a, rulesOf(a)).choices[0].id].style);
    });
    it('leaves out the kind they’re on and any they turned down', () => {
        const a = { ...lifter, disliked: ['torso-limbs'] };
        const rules = rulesOf(a);
        let memory = nothing;
        for (let i = 0; i < 6; i += 1) {
            const r = dealThree(a, rules, { ...memory, current: 'upper-lower' });
            expect(ids(r)).not.toContain('torso-limbs');
            expect(ids(r)).not.toContain('upper-lower');
            memory = remember(memory, r);
        }
    });
    it('a suggestion comes first with its own reason, even one made for easy weeks', () => {
        const r = dealThree(lifter, rulesOf(lifter), { lead: [{ id: 'ease-back', why: 'You’ve been away.' }] });
        expect(r.choices[0]).toMatchObject({ id: 'ease-back', why: 'You’ve been away.', pick: true });
        expect(r.choices).toHaveLength(3);
    });
    it('with something sore, the heaviest kinds are the last ones offered', () => {
        const a = { ...lifter, goal: 'strength', joints: ['knee'] };
        const r = dealThree(a, rulesOf(a));
        expect(PROGRAMS[r.choices[0].id].style).not.toBe('strength');
    });
    it('says how many kinds fit', () => {
        const r = dealThree(lifter, rulesOf(lifter));
        expect(r.fits).toBeGreaterThanOrEqual(9);
        expect(r.left).toBe(r.fits - 3);
    });
});

describe('the plan fits the answers', () => {
    const made = (id, change) => { const a = { ...lifter, ...change }; return shapedDraft(id, a, rulesOf(a)); };
    it('more time means more exercises, and it stays inside the time', () => {
        const n = [45, 60, 75].map(minutes => size(made('upper-lower', { minutes })));
        expect(n[0]).toBeLessThan(n[1]);
        expect(n[1]).toBeLessThan(n[2]);
        for (const minutes of [45, 60, 75]) for (const d of made('upper-lower', { minutes }).days) expect(d.exercises.reduce((x, e) => x + e.sets, 0) * minutesPerSet('both')).toBeLessThanOrEqual(minutes);
    });
    it('what they want more of gets more sets, and never too many', () => {
        const plain = made('upper-lower', {});
        const arms = made('upper-lower', { bringUp: ['biceps', 'triceps'] });
        for (const m of ['biceps', 'triceps']) {
            expect(aimedSets(arms, m), m).toBeGreaterThan(aimedSets(plain, m) + 3);
            expect(aimedSets(arms, m), m).toBeLessThanOrEqual(19);
        }
    });
    it('a short workout still does what its name says, whatever they want more of', () => {
        const says = [[/^(upper|torso|chest and back)/i, ['chest', 'back']], [/^whole body/i, ['chest', 'back', 'legs']], [/shoulders/i, ['shoulders']], [/^(chest|push|bench)/i, ['chest']],
            [/^(pull|back(?! of))|and back/i, ['back']], [/^(lower|legs|squat|front of legs)/i, ['legs']], [/arms/i, ['arms']]];
        const parts = { chest: ['chest'], back: ['back'], shoulders: ['shoulders'], legs: ['quads', 'hamstrings', 'glutes'], arms: ['biceps', 'triceps'] };
        const wrong = [];
        for (const minutes of [30, 45]) for (const goal of ['muscle', 'strength', 'both']) for (const bringUp of [['biceps', 'triceps'], ['shoulders'], ['quads', 'hamstrings'], ['calves', 'core']]) {
            const a = { ...lifter, minutes, goal, bringUp };
            for (const id of programsFor({ ...a, more: true })) for (const d of shapedDraft(id, a, rulesOf(a)).days) {
                const does = new Set(d.exercises.flatMap(e => Object.entries(musclesOf(e)).filter(([, n]) => n === 1).map(([m]) => m)));
                for (const [name, want] of says) if (name.test(d.base || d.name)) for (const w of want) if (!parts[w].some(m => does.has(m))) wrong.push(`${id} ${d.name}, ${minutes} min ${goal} more ${bringUp}: no ${w}`);
            }
        }
        expect(wrong).toEqual([]);
    });
    it('strength is heavier with fewer reps, and health stays as it was', () => {
        const first = (goal) => made('upper-lower', { goal }).days[0].exercises[0].repRange;
        expect(first('strength')).toEqual([3, 6]);
        expect(first('muscle')).toEqual([6, 10]);
        expect(first('health')).toEqual([10, 15]);
    });
    it('the lift that leads a day stays first', () => {
        for (const id of programsFor({ ...lifter, more: true })) for (const d of made(id, { bringUp: ['shoulders'] }).days) expect(d.exercises[0].role, `${id} ${d.name}`).toBe('primary');
    });
    it('someone new gets the simple version, with nothing piled on', () => {
        const a = { ...lifter, days: 3, experience: 'new', bringUp: ['biceps'] };
        const rules = { ...rulesOf(a, []), mains: [] };
        expect(shapedDraft('full-body', a, rules)).toEqual(withDayNames(draftOf('full-body', a, rules)));
        for (const c of dealThree(a, rules).choices) expect(c.plan.check.ok, c.id).toBe(true);
    });
    it('its day off can still move', () => {
        const a = { ...lifter, days: 6, experience: 'years' };
        const rules = rulesOf(a);
        const [four, eight] = restChoices('eight-workouts', 6);
        const plan = shapedDraft('eight-workouts', a, rules);
        expect(withOrder(plan, four.order, a, rules).check.ok).toBe(true);
        expect(withOrder(plan, eight.order, a, rules).check.ok).toBe(true);
    });
});

describe('anyone, anywhere', () => {
    // Every gym, number of days, time and level, with the other answers taking turns.
    const goals = [['muscle', ['shoulders']], ['strength', []], ['both', ['chest', 'back']], ['health', []]];
    const joints = [[], ['knee'], ['shoulder'], [], ['lower back']];
    const cases = ['full', 'standard', 'hotel', 'home'].flatMap(gymLevel => [2, 3, 4, 5, 6].flatMap(days => [30, 45, 60, 75].flatMap(minutes => ['new', 'some', 'years'].map(experience => ({ gymLevel, days, minutes, experience })))))
        .map((a, i) => ({ ...a, goal: goals[i % 4][0], bringUp: goals[i % 4][1], joints: joints[i % 5], gear: ['band', 'bench'], disliked: [] }));
    it(`${cases.length} people: every plan passes the check, and never fewer to pick from than before`, { timeout: 30000 }, () => {
        const bad = [];
        for (const a of cases) {
            const rules = { ...rulesOf(a, []), mains: [] };
            const now = dealThree(a, rules);
            const was = threeChoices(a, rules).choices.length;
            if (now.choices.length < was || now.choices.some(c => !c.plan.check.ok) || (!now.choices.length && !now.closest)) bad.push(`${JSON.stringify(a)}: ${now.choices.length} now, ${was} before`);
        }
        expect(bad).toEqual([]);
    });
});

describe('only the time changed', () => {
    it('the same three, built again', () => {
        const rules = rulesOf(lifter);
        const r = dealThree(lifter, rules);
        const shorter = rebuildThree(r.choices, { ...lifter, minutes: 45 }, rules);
        expect(shorter.map(c => c.id)).toEqual(ids(r));
        expect(shorter.every((c, i) => c.plan.check.ok && size(c.plan) < size(r.choices[i].plan))).toBe(true);
        expect(shorter.map(c => c.why)).toEqual(r.choices.map(c => c.why));
    });
    it('or nothing, when one of them can’t be done in that time or at that gym', () => {
        const rules = rulesOf(lifter);
        const r = dealThree(lifter, rules);
        expect(rebuildThree(r.choices, lifter, { ...rules, pool: [] })).toBe(null);
    });
});

describe('a day about something else', () => {
    const rules = rulesOf(lifter);
    const plan = shapedDraft('upper-lower', lifter, rules);
    const { fit, not } = dayThemes(plan, 'u2', lifter, rules);
    it('offers only what leaves the plan passing its check, and says what’s left out', () => {
        expect(fit.length).toBeGreaterThan(1);
        expect(fit.every(t => t.plan.check.ok)).toBe(true);
        expect(fit.map(t => t.name)).not.toContain('Upper');
        expect(new Set([...fit.map(t => t.name), ...not]).size).toBe(fit.length + not.length);
    });
    it('changes that day and nothing else', () => {
        const next = fit[0].plan;
        expect(next.order).toEqual(plan.order);
        expect(next.days.filter((d, i) => JSON.stringify(d) !== JSON.stringify(plan.days[i])).map(d => d.key)).toEqual(['u2']);
        expect(next.days.find(d => d.key === 'u2').name).toBe(fit[0].name);
        expect(next.name).toBe('Upper and lower, your way');
        const again = dayThemes(next, 'l2', lifter, rules).fit[0];
        expect(again.plan.name).toBe('Upper and lower, your way');
    });
    it('never puts the same area two days running, where it wasn’t already', () => {
        const AREA = { chest: ['chest'], back: ['back'], shoulders: ['shoulders'], legs: ['quads', 'hamstrings', 'glutes'] };
        const load = (d, area) => d.exercises.reduce((n, e) => n + (AREA[area].some(m => musclesOf(e)[m] === 1) ? e.sets : 0), 0);
        const twice = (p) => p.order.flatMap((k, i) => {
            const [x, y] = [k, p.order[(i + 1) % p.order.length]].map(key => p.days.find(d => d.key === key));
            return x && y ? Object.keys(AREA).filter(area => load(x, area) >= 4 && load(y, area) >= 4).map(area => `${i} ${area}`) : [];
        });
        const wrong = [];
        let least = 99;
        for (const a of [{ ...lifter, minutes: 45, goal: 'strength', bringUp: ['biceps', 'triceps'] }, { ...lifter, minutes: 60 }, { ...lifter, days: 6, goal: 'muscle' }]) {
            for (const id of ['torso-limbs', 'upper-lower-arms', 'push-pull-legs']) {
                const now = shapedDraft(id, a, rulesOf(a));
                for (const d of now.days) {
                    const t = dayThemes(now, d.key, a, rulesOf(a));
                    least = Math.min(least, t.fit.length);
                    for (const f of t.fit) for (const x of twice(f.plan)) if (!twice(now).includes(x)) wrong.push(`${id} ${d.name} to ${f.name}: ${x}`);
                }
            }
        }
        expect(wrong).toEqual([]);
        expect(least).toBeGreaterThan(0);
    });
    it('one-lift days are only for someone after strength', () => {
        expect([...fit.map(t => t.name), ...not].filter(n => / day$/.test(n))).toEqual([]);
        const a = { ...lifter, goal: 'strength' };
        const s = dayThemes(shapedDraft('upper-lower', a, rulesOf(a)), 'u2', a, rulesOf(a));
        expect([...s.fit.map(t => t.name), ...s.not]).toContain('Bench day');
    });
});

describe('the reason on a card is true of that plan', () => {
    it('legs and arms together isn’t a day of their own', () => {
        const own = /own day/;
        const a = { ...lifter, bringUp: ['biceps'] };
        expect(whyFor('torso-limbs', a)).not.toMatch(own);
        expect(whyFor('three-way', a)).not.toMatch(own);
        expect(whyFor('body-parts', a)).toMatch(own);
        expect(whyFor('upper-lower-arms', a)).toMatch(own);
    });
    it('a plan that is only partly heavy doesn’t claim a heavy lift every day', () => {
        expect(whyFor('three-heavy', lifter)).not.toMatch(/every day/);
        expect(whyFor('whole-heavy-light', { ...lifter, days: 3 })).not.toMatch(/Two heavy days/);
    });
});

describe('why a plan looks like it does', () => {
    it('names the main lifts that stay, what’s new, and where the work goes', () => {
        const rules = rulesOf(lifter);
        const plan = shapedDraft('upper-lower', lifter, rules);
        const [stay, fresh, most, wait] = whyThisPlan(plan, rules);
        const mains = MAINS.filter(n => names(plan).includes(n));
        expect(mains.length).toBeGreaterThan(1);
        for (const n of mains) expect(stay).toContain(n);
        expect(stay).toMatch(/ stay, so those charts carry on\.$/);
        expect(fresh).toBe(`${names(plan).filter(n => !LOG.includes(n)).length} of the ${names(plan).length} exercises are new to you.`);
        const [, a, b] = most.match(/\((\d+) sets a week\).*\((\d+) sets a week\)/).map(Number);
        expect(a).toBeGreaterThanOrEqual(b);
        expect(wait).toBe('If you miss a day, the next workout waits for you.');
    });
    it('someone with nothing logged isn’t told it’s all new', () => {
        const rules = { ...rulesOf(lifter, []), mains: [] };
        expect(whyThisPlan(shapedDraft('upper-lower', lifter, rules), rules)).toHaveLength(2);
    });
});

it('someone new with three days or fewer is offered everything each time first', () => {
    for (const goal of ['both', 'muscle', 'strength', 'health']) {
        const a = { ...lifter, days: 3, minutes: 60, goal, experience: 'new', gymLevel: 'standard' };
        expect(ids(dealThree(a, rulesOf(a, [])))[0], goal).toBe('full-body');
    }
});
