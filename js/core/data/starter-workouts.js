// The ready-made workouts a new account sees. In the app, not the database:
// they change with a release, load offline, and can be tested against the
// exercise list. No weights: everyone starts from their own.
//
// `starterSet` + `starterOrder`: which ones belong together, so Home can offer
// the next one (features/next-workout.js).

const x = (name, bodyPart, equipmentType, sets, reps) =>
    ({ name, machine: name, bodyPart, equipmentType, sets, reps });

const starter = (id, name, category, starterSet, starterOrder, note, exercises) =>
    ({ id: `starter-${id}`, name, day: name, category, starterSet, starterOrder, note, exercises });

export const STARTER_WORKOUTS = [
    starter('full-a', 'Full body, chest and quads', 'other', 'full', 1, 'New to lifting: take turns with the other full body one, 2 or 3 days a week', [
        x('Leg Press', 'Legs', 'Machine', 3, 10),
        x('Seated Chest Press', 'Chest', 'Machine', 3, 10),
        x('Seated Row Machine', 'Back', 'Machine', 3, 10),
        x('Dumbbell Romanian Deadlift', 'Legs', 'Dumbbell', 3, 10),
        x('Plank', 'Core', 'Bodyweight', 3, 1),
    ]),
    starter('full-b', 'Full body, shoulders and back', 'other', 'full', 2, 'Take turns with the other full body one', [
        x('Goblet Squats', 'Legs', 'Dumbbell', 3, 10),
        x('Lat Pulldown', 'Back', 'Machine', 3, 10),
        x('Dumbbell Shoulder Press', 'Shoulders', 'Dumbbell', 3, 10),
        x('Seated Leg Curl Machine', 'Legs', 'Machine', 3, 12),
        x('Cable Crunch', 'Core', 'Cable', 3, 12),
    ]),
    starter('push', 'Push', 'push', 'split', 1, 'Chest, shoulders, triceps', [
        x('Flat Barbell Bench Press', 'Chest', 'Barbell', 3, 8),
        x('Dumbbell Shoulder Press', 'Shoulders', 'Dumbbell', 3, 10),
        x('Incline Dumbbell Press', 'Chest', 'Dumbbell', 3, 10),
        x('Dumbbell Lateral Raise', 'Shoulders', 'Dumbbell', 3, 15),
        x('Triceps Pushdown', 'Arms', 'Cable', 3, 12),
    ]),
    starter('pull', 'Pull', 'pull', 'split', 2, 'Back and biceps', [
        x('Lat Pulldown', 'Back', 'Machine', 3, 10),
        x('Barbell Bent-Over Row', 'Back', 'Barbell', 3, 8),
        x('Cable Rows', 'Back', 'Cable', 3, 10),
        x('Rope Face Pulls', 'Back', 'Cable', 3, 15),
        x('Dumbbell Bicep Curls', 'Arms', 'Dumbbell', 3, 12),
    ]),
    starter('legs', 'Legs', 'legs', 'split', 3, 'Quads, hamstrings, calves', [
        x('Barbell Back Squat', 'Legs', 'Barbell', 3, 8),
        x('Barbell Romanian Deadlift', 'Legs', 'Barbell', 3, 10),
        x('Leg Press', 'Legs', 'Machine', 3, 12),
        x('Seated Leg Curl Machine', 'Legs', 'Machine', 3, 12),
        x('Calf Raise Machine', 'Legs', 'Machine', 3, 15),
    ]),
    starter('dumbbells', 'Dumbbells only', 'other', 'dumbbells', 1, 'At home or in a hotel gym', [
        x('Goblet Squats', 'Legs', 'Dumbbell', 3, 12),
        x('Dumbbell Floor Press', 'Chest', 'Dumbbell', 3, 10),
        x('Bent-Over Dumbbell Row', 'Back', 'Dumbbell', 3, 10),
        x('Reverse Lunge', 'Legs', 'Dumbbell', 3, 10),
        x('Dumbbell Shoulder Press', 'Shoulders', 'Dumbbell', 3, 10),
        x('Dead Bug', 'Core', 'Bodyweight', 3, 10),
    ]),
];

/** Fresh copies: the app marks up the rows it's given. */
export function starterWorkouts() {
    return STARTER_WORKOUTS.map((t, starterRank) => ({
        ...t, starterRank, exercises: t.exercises.map(e => ({ ...e })),
        source: 'app-default', isDefault: true, isCustom: false,
    }));
}
