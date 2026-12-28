// What History says: types, sets in one line, new bests, and finding an exercise.

import { describe, it, expect, vi } from 'vitest';

vi.mock('../../js/core/data/firebase-config.js', () => ({ db: {} }));

const {
    bestLine, betterLine, effortLine, exerciseLog, findExercises, logCheckTitle, newBests, setsLine, workoutType, WORKOUT_TYPES,
} = await import('../../js/core/features/history-view.js');

const s = (reps, weight, over = {}) => ({ reps, weight, originalUnit: 'lbs', completed: true, ...over });
const three = (weight, reps = 10) => [s(reps, weight), s(reps, weight), s(reps, weight)];
const session = (names) => ({ workoutType: 'Tuesday', exercises: Object.fromEntries(names.map((name, i) => [`exercise_${i}`, { name, sets: three(50) }])) });
const log = (date, name, sets, over = {}) => ({ id: date, date, completedAt: `${date}T10:00:00Z`, exercises: { exercise_0: { name, sets, ...over } } });

describe('the type of a workout', () => {
    it('goes by a name that says it', () => {
        expect(workoutType({ workoutType: 'Pull day' })).toBe('pull');
        expect(workoutType({ workoutType: 'Push and pull' })).toBe('upper');
        expect(workoutType({ workoutType: 'Full body A' })).toBe('full');
        expect(workoutType({ ...session(['Bench Press']), workoutType: 'Leg Day' })).toBe('legs');
    });

    it.each([
        ['chest', ['Bench Press', 'Cable Fly', 'Lateral Raise']],
        ['push', ['Bench Press', 'Shoulder Press', 'Triceps Pushdown']],
        ['pull', ['Lat Pulldown', 'Seated Row', 'Bicep Curl', 'Face Pull']],
        ['back', ['Lat Pulldown', 'Seated Row', 'Bicep Curl']],
        ['back-shoulders', ['Seated Row', 'Lat Pulldown', 'Lateral Raise', 'Face Pull']],
        ['chest-arms', ['Bench Press', 'Bicep Curl', 'Triceps Pushdown']],
        ['shoulders', ['Shoulder Press', 'Lateral Raise', 'Face Pull']],
        ['arms', ['Bicep Curl', 'Hammer Curl', 'Triceps Pushdown']],
        ['legs', ['Leg Press', 'Leg Curl', 'Calf Raise']],
        ['glutes', ['Hip Thrust', 'Glute Kickback', 'Leg Curl']],
        ['core', ['Cable Crunch', 'Plank']],
        ['upper', ['Bench Press', 'Seated Row', 'Shoulder Press', 'Bicep Curl', 'Lat Pulldown']],
        ['full', ['Bench Press', 'Seated Row', 'Leg Press', 'Leg Curl']],
        ['cardio', ['Treadmill']],
    ])('%s: from what was trained', (type, names) => {
        expect(workoutType(session(names))).toBe(type);
    });

    it('always has a picture to show', () => {
        expect(WORKOUT_TYPES).toHaveProperty(workoutType({}));
        expect(WORKOUT_TYPES).toHaveProperty(workoutType(null));
    });
});

describe('sets in one line', () => {
    it('says it once when they were the same', () => {
        expect(setsLine({ sets: three(145) })).toBe('3 × 10 at 145 lb');
        expect(setsLine({ sets: [s(10, 145), s(9, 145), s(8, 145)] })).toBe('10, 9, 8 at 145 lb');
        expect(setsLine({ sets: [s(10, 135), s(8, 145), s(8, 145)] })).toBe('10 at 135, 2 × 8 at 145 lb');
        expect(setsLine({ sets: [s(12, 0), s(12, 0)] })).toBe('2 × 12 reps');
    });
    it('leaves out warm-ups and speaks the unit in use', () => {
        expect(setsLine({ sets: [s(10, 45, { type: 'warmup' }), s(5, 100, { originalUnit: 'kg' })] }, 'kg')).toBe('5 at 100 kg');
        expect(setsLine({ sets: [] })).toBe('');
    });
    it('says the effort when there was one', () => {
        expect(effortLine({ sets: [s(5, 100, { rpe: 7 }), s(5, 100, { rpe: 9 })] })).toBe('Effort 7 to 9 of 10');
        expect(effortLine({ sets: [s(5, 100, { rpe: 8 })] })).toBe('Effort 8 of 10');
        expect(effortLine(null)).toBe('');
    });
});

describe('what went up', () => {
    const days = ['2026-01-01', '2026-01-05', '2026-01-09', '2026-01-13'];
    it('a new best needs three times before it, on the same machine', () => {
        const climb = days.map((d, i) => log(d, 'Cable Row', three(100 + i * 10)));
        const bests = newBests(climb);
        expect([...bests.keys()]).toEqual(['2026-01-13']);
        expect(bestLine(bests.get('2026-01-13'))).toBe('Cable Row 130 lb, new best');
        const switched = climb.map((w, i) => (i === 3 ? log(days[3], 'Cable Row', three(300), { equipmentId: 'other' }) : w));
        expect(newBests(switched).size).toBe(0);
    });
    it('compares with the last time on that machine', () => {
        const before = log(days[0], 'Row', three(100));
        const now = log(days[1], 'Row', three(105));
        expect(betterLine(now, 'Row', now.exercises.exercise_0, [before, now])).toBe('Up 5 lb');
        const more = log(days[1], 'Row', three(100, 12));
        expect(betterLine(more, 'Row', more.exercises.exercise_0, [before, more])).toBe('2 more reps');
        const less = log(days[1], 'Row', three(90));
        expect(betterLine(less, 'Row', less.exercises.exercise_0, [before, less])).toBe('');
        expect(betterLine(now, 'Row', null, [before])).toBe('');
    });
});

it('names what looks off', () => {
    const weight = { kind: 'weight', problem: { why: 'high' } };
    expect(logCheckTitle([])).toBe('');
    expect(logCheckTitle([weight])).toBe('1 weight looks off');
    expect(logCheckTitle([weight, weight])).toBe('2 weights look off');
    expect(logCheckTitle([weight, { kind: 'pair' }])).toBe('2 things in your log look off');
});

describe('finding an exercise', () => {
    const library = [{ name: 'Lat Pulldown', aka: ['Pull Down'], bodyPart: 'Back' }, { name: 'Bench Press', bodyPart: 'Chest' }];
    const all = [log('2026-01-01', 'Pull Down', three(140)), log('2026-01-05', 'Lat Pulldown', three(145)), log('2026-01-06', 'Bench Press', three(185)), log('2026-01-07', 'Incline Bench Press', three(135))];
    const names = (q) => findExercises(exerciseLog(all, library), q).found.map((e) => e.name);

    it('counts an old name for the exercise it is now, newest first', () => {
        const lat = exerciseLog(all, library).find((e) => e.name === 'Lat Pulldown');
        expect(lat.times.map((t) => t.workout.date)).toEqual(['2026-01-05', '2026-01-01']);
    });
    it('puts the best match first', () => {
        expect(names('bench press')).toEqual(['Bench Press', 'Incline Bench Press']);
        expect(names('pull down')).toEqual(['Lat Pulldown']);
        expect(names('zottman')).toEqual([]);
    });
    it('takes a muscle or a body part too', () => {
        expect(findExercises(exerciseLog(all, library), 'back')).toMatchObject({ byMuscle: true, found: [{ name: 'Lat Pulldown' }] });
        expect(names('lats')).toEqual(['Lat Pulldown']);
        expect(names('')).toHaveLength(3);
    });
});
