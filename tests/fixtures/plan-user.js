// One made-up person in an in-memory stand-in for the Admin SDK, so the real
// server modules can run against it. Shared by the plan-* tests.
import { written } from './merge-like-firestore.js';

export const SUN = '2027-01-10';
export const NOW = `${SUN}T23:30:00.000Z`;
export const day = (n) => { const d = new Date(`${SUN}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };

export function fakeUser(init = {}) {
    const store = new Map(Object.entries(init).map(([c, docs]) => [c, new Map(Object.entries(docs))]));
    const coll = (n) => { if (!store.has(n)) store.set(n, new Map()); return store.get(n); };
    const snap = (id, d) => ({ id, exists: d !== undefined, data: () => (d === undefined ? undefined : JSON.parse(JSON.stringify(d))) });
    const query = (n, order, max, match) => ({
        orderBy: (f, dir) => query(n, [f, dir], max, match), limit: (m) => query(n, order, m, match), where: (f, op, v) => query(n, order, max, [f, v]),
        get: async () => {
            let l = [...coll(n)].map(([id, d]) => snap(id, d)).filter(d => !match || d.data()[match[0]] === match[1]);
            if (order) l.sort((a, b) => String(a.data()[order[0]]).localeCompare(String(b.data()[order[0]])) * (order[1] === 'desc' ? -1 : 1));
            if (max) l = l.slice(0, max);
            return { docs: l, empty: !l.length };
        },
    });
    const put = (n, id, d, o) => { coll(n).set(id, written(coll(n).get(id), JSON.parse(JSON.stringify(d)), o)); };
    const ref = { collection: (n) => ({ ...query(n), doc: (id) => ({ get: async () => snap(id, coll(n).get(id)), set: async (d, o) => put(n, id, d, o), put: (d, o) => put(n, id, d, o) }) }) };
    // Everything in a batch lands at once, or not at all.
    const batch = () => { const ops = []; return { set: (r, d, o) => ops.push(() => r.put(d, o)), commit: async () => ops.forEach(op => op()) }; };
    const db = { batch, collection: () => ({ doc: () => ref }) };
    return { ref, db, get: (n, id) => coll(n).get(id), size: (n) => coll(n).size };
}

export const NAMES = ['Flat Barbell Bench Press', 'Shoulder Press Machine', 'Cable Chest Fly', 'Cable Lateral Raise', 'Triceps Pushdown', 'Cable Overhead Triceps Extension'];
export const push = { name: 'Push', exercises: NAMES.map((n, i) => ({ name: n, machine: n, sets: 3, reps: 10, ...(i === 0 ? { role: 'primary' } : {}) })) };
export const logs = (last = 3) => Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`w${i}`, {
    date: day(i * 7 + last), completedAt: `${day(i * 7 + last)}T18:00:00Z`, templateId: 'push', workoutType: 'Push', location: 'Gym',
    exercises: Object.fromEntries(NAMES.map((n, k) => [`exercise_${k + 1}`, { name: n, sets: [{ weight: 50, reps: 10, completed: true }] }])),
}]));
export const user = (o = {}) => fakeUser({
    preferences: { weekPlan: { days: { mon: 'push' }, restDays: [] }, settings: { ...(o.settings || {}) } },
    plan: o.plan === null ? {} : { current: { rotationPolicy: 'auto', ...(o.plan || {}) } }, workoutTemplates: { push: JSON.parse(JSON.stringify(o.template || push)) },
    workouts: o.workouts || logs(), programs: o.programs || {}, events: o.events || {},
});
export const names = (u) => u.get('workoutTemplates', 'push').exercises.map(r => r.name);
