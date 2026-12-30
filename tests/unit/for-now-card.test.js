// @vitest-environment jsdom
// The cards for a different gym, a trip and a sore joint: what they say, and
// what a tap in one does. Nothing here saves anything.
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../js/core/data/firebase-config.js', async () => (await import('../fixtures/firestore-mock.js')).createFirestoreMock(new Map()));
const { nowCard, askCard, pauseCard } = await import('../../js/core/ui/for-now-card.js');

const tidy = (t) => t.replace(/\s+/g, ' ').trim();
const button = (how, label) => `<button data-do="offer-${how}">${label}</button>`;
const draw = (o) => { document.body.innerHTML = o.card(button); return document.body; };
const rows = () => [...document.querySelectorAll('.coach-day')].map(li => [...li.querySelectorAll('.coach-day__when, .coach-day__name, .coach-day__was')].map(e => tidy([...e.childNodes].map(n => n.textContent).join(' '))).filter(Boolean).join(' | '));
const labels = () => [...document.querySelectorAll('button')].map(b => tidy(b.textContent));
const r = (name, more = {}) => ({ name, sets: 3, reps: 10, ...more });

const TODAY = '2026-12-30'; // a Wednesday
const plan = { days: [{ key: 'day1', templateId: 'upper', name: 'Upper B' }, { key: 'day2', templateId: 'lower', name: 'Lower B' }] };
const ahead = { days: ['upper', 'lower', 'rest', 'rest', 'upper', 'lower', 'rest'].map((id, i) => ({ date: new Date(Date.UTC(2026, 11, 31 + i - (0))).toISOString().slice(0, 10), id })) };
const at = { plan, ahead, today: TODAY, typeOf: () => 'upper', heaviest: () => null };

describe('another gym', () => {
    const gym = (list, more = {}) => ({ why: 'gym', gym: 'Harbor Fitness', until: TODAY, days: [{ key: 'day1', name: 'Upper B', rows: list, out: [] }], ...more });
    it('has old and new side by side, and what stays in one line', () => {
        const o = nowCard(gym([r('Seated Chest Press', { equipment: 'Hammer Strength Chest Press', on: true, wasOn: 'Panatta' }), r('Cable Rows', { was: 'Seated Row Machine' }), r('Triceps Pushdown', { wasOn: 'My Cable' }), r('Barbell Curl')]), at);
        draw(o);
        expect(rows()).toEqual(['Seated Chest Press 3 sets of 10, on Hammer Strength Chest Press | was on Panatta', 'Cable Rows 3 sets of 10 | was Seated Row Machine', 'Triceps Pushdown, Barbell Curl | stay']);
        expect(tidy(document.body.textContent)).toContain('Nothing has changed yet');
        expect(tidy(document.body.textContent)).toContain('Just today. Your plan stays as it is.');
        expect(labels()).toEqual(['Triceps Pushdown, Barbell Curl stay', 'Leave it', 'Use this today']);
        expect(o.said).toBe('Done, just for today. Start light on the ones that are new to you.');
    });
    it('says what isn’t known to be there, and what’s left out', () => {
        const card = gym([r('Goblet Squats', { was: 'Machine Squat', unsure: true }), r('Dumbbell Calf Raise', { unsure: true })]);
        card.days[0].out = ['Leg Extension'];
        draw(nowCard(card, at));
        expect(rows()).toEqual(['Goblet Squats 3 sets of 10, not sure it’s there | was Machine Squat', 'Dumbbell Calf Raise 3 sets of 10, not sure it’s there | stays', 'Leg Extension | left out']);
        expect(tidy(document.body.textContent)).toContain('Something not there? Tell me and I’ll change it.');
    });
    it('what stays in one line unfolds to its sets', () => {
        const o = nowCard(gym([r('Cable Rows', { was: 'Seated Row Machine' }), r('Triceps Pushdown'), r('Barbell Curl', { sets: 2 })]), at);
        o.tap('rest');
        draw(o);
        expect([...document.querySelectorAll('.coach-day__in .coach-day')].map(e => tidy(e.textContent))).toEqual(['Triceps Pushdown3 sets of 10', 'Barbell Curl2 sets of 10']);
    });
    it('names are only ever text', () => {
        draw(nowCard(gym([r('<img src=x onerror=alert(1)>', { was: '<b>x</b>', equipment: '<i>y</i>', on: true })]), at));
        expect(document.querySelector('img[src="x"], .coach-day b, .coach-day small i')).toBeNull();
    });
});

describe('a trip', () => {
    const trip = (until = '2027-01-05') => ({ why: 'trip', until, has: ['dumbbells'], days: [{ key: 'day1', name: 'Upper B', rows: [r('Dumbbell Floor Press', { was: 'Seated Chest Press' }), r('Dumbbell Curl')], out: [] }, { key: 'day2', name: 'Lower B', rows: [r('Goblet Squats')], out: [] }] });
    it('is every workout until they’re back', () => {
        const o = nowCard(trip(), at);
        draw(o);
        expect(rows()).toEqual(['Tomorrow | Upper B | 1 of 2 changes', 'Friday | Lower B | stays', 'Monday | Upper B | 1 of 2 changes', 'Tuesday | Lower B | stays', 'Wednesday | Back to normal | by itself']);
        expect(labels().slice(-2)).toEqual(['Leave it', 'Use this for the trip']);
        expect(o.said).toBe('Done, through Tuesday. Wednesday is back to normal.');
    });
    it('a day unfolds under its row, one at a time, and folds again', () => {
        const openPage = vi.fn();
        const o = nowCard(trip(), { ...at, openPage });
        const tapDay = (i) => { draw(o); expect(o.tap(document.querySelector(`[data-do="card-${i}"]`).dataset.do.slice(5))).toBeUndefined(); draw(o); };
        const inside = () => [...document.querySelectorAll('.coach-day__in .coach-day')].map(e => tidy(e.textContent));
        tapDay(0);
        expect(inside()).toEqual(['Dumbbell Floor Press3 sets of 10 was Seated Chest Press', 'Dumbbell Curl3 sets of 10 stays']);
        expect(rows()).toHaveLength(7); // the other days stay in sight
        expect(document.querySelector('[data-do^="card-page"]')).toBeNull(); // its page would show the usual exercises
        tapDay(1);
        expect(inside()).toEqual(['Goblet Squats3 sets of 10']);
        o.tap(document.querySelector('[data-do^="card-page"]').dataset.do.slice(5));
        expect(openPage).toHaveBeenCalledWith('lower');
        tapDay(1);
        expect(inside()).toEqual([]);
    });
    it('a longer one says the date they’re back, not a weekday that’s wrong', () => {
        const o = nowCard(trip('2027-01-20'), at);
        draw(o);
        expect(rows().at(-1)).toBe('January 21 | Back to normal | by itself');
        expect(o.said).toBe('Done, through January 20. January 21 is back to normal.');
    });
});

describe('a sore shoulder', () => {
    const sore = (more = {}) => ({ why: 'sore', joint: 'shoulder', until: '2027-01-03', askOn: '2027-01-04', days: [{ key: 'day1', name: 'Upper B', rows: [r('Dumbbell Floor Press', { was: 'Seated Chest Press' }), r('Rope Face Pulls', { was: 'Shoulder Press Machine' }), r('Triceps Pushdown')], out: [] }], ...more });
    it('has every swap on it, by day', () => {
        const o = nowCard(sore(), at);
        draw(o);
        expect(rows()).toEqual(['Thu | Dumbbell Floor Press 3 sets of 10 | was Seated Chest Press', 'Rope Face Pulls 3 sets of 10 | was Shoulder Press Machine', 'Fri | Lower B | stays']);
        expect(tidy(document.body.textContent)).toContain('Just this week. I’ll ask how it is on Monday.');
        expect(labels()).toEqual(['Leave it', 'Swap both']);
        expect(o.said).toBe('Done, just for this week. I’ll ask how it is on Monday.');
    });
    it('lighter shows both weights when they’ve done it before', () => {
        const card = sore({ lighter: 15, days: [{ key: 'day1', name: 'Upper B', rows: [r('Seated Chest Press', { lighter: 15 }), r('Shoulder Press Machine', { lighter: 15 }), r('Curl')], out: [] }] });
        draw(nowCard(card, { ...at, heaviest: (name) => (name === 'Seated Chest Press' ? { was: 140, now: 120, unit: 'lb' } : null) }));
        expect(rows().slice(0, 2)).toEqual(['Thu | Seated Chest Press 3 sets of 10, 120 lb | was 140 lb', 'Shoulder Press Machine 3 sets of 10, 15% lighter | was your usual']);
        expect(labels()).toEqual(['Leave it', 'Go lighter']);
    });
    it('through next Sunday when this week is nearly over', () => {
        const o = nowCard(sore({ until: '2027-01-10', askOn: '2027-01-11' }), at);
        draw(o);
        expect(tidy(document.body.textContent)).toContain('Through Sunday, January 10. I’ll ask how it is on Monday, January 11.');
    });
});

describe('what it has to ask first', () => {
    const tapOn = (o, label) => { draw(o); const b = [...document.querySelectorAll('button')].find(x => tidy(x.textContent) === label); if (!b || b.disabled) return null; const out = o.tap(b.dataset.do.slice(5)); draw(o); return out; };
    it('how bad it is, whether it lasts, and the warning signs', () => {
        const o = askCard({ what: 'pain', joint: 'shoulder' });
        expect(tapOn(o, 'Show me')).toBeNull();
        tapOn(o, '6'); tapOn(o, 'Yes');
        expect(document.querySelectorAll('[aria-pressed="true"]')).toHaveLength(2);
        expect(tapOn(o, 'Show me')).toBe('6 out of 10, and worse the next morning');
    });
    it('a warning sign says enough on its own', () => {
        const o = askCard({ what: 'pain', joint: 'knee' });
        tapOn(o, 'Locks or gives way');
        expect(tapOn(o, 'Show me')).toBe('My knee locks or gives way');
        tapOn(o, '4'); tapOn(o, 'No');
        expect(tapOn(o, 'Show me')).toBe('4 out of 10, fine the next morning. My knee locks or gives way');
    });
    it('what’s there, or what they’ll have', () => {
        const seen = askCard({ what: 'seen', gym: 'Harbor Fitness' });
        tapOn(seen, 'Dumbbells'); tapOn(seen, 'A bench'); tapOn(seen, 'Cables'); tapOn(seen, 'Cables');
        expect(tapOn(seen, 'Show me the workout')).toBe('There are dumbbells and a bench');
        const gear = askCard({ what: 'gear', until: '2027-01-05' });
        tapOn(gear, 'Dumbbells');
        expect(tapOn(gear, 'Show me')).toBe('I’ll only have dumbbells');
    });
});

it('pausing says what it does', () => {
    const o = pauseCard();
    draw(o);
    expect(labels()).toEqual(['Leave it', 'Pause my plan']);
});
