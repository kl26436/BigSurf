// What the days of a plan are called when a plan has two or three of a kind.
//
// The catalog calls them "Push A" and "Push B", which says nothing about how
// they differ. On screen they're named for the muscles that lead them. A plan
// with one push day keeps "Push", and a day built on one lift keeps "Squat day".
//
// The catalog's own name stays on the day as `base`, and its category goes with
// the workout, so nothing has to read the new name to know what kind of day it is.
//
// Pure, and only for the screens. The coach still sees the catalog's names,
// which is what its own test was run with.

import { musclesOf, rowName } from './exercise-pool.js';
import { colorOf } from './order-view.js';

const ARMS = ['biceps', 'triceps'];
/**
 * The new name, then what the day has to train for it to be true. A list inside:
 * any of them will do. A second name is for when the first isn't true, such as a
 * half-hour day that ran out of time for arms.
 */
const NAMES = {
    'Push A': [['Chest and triceps', 'chest', 'triceps'], ['Push, chest first', 'chest']],
    'Push B': [['Shoulders and chest', 'shoulders', 'chest']],
    'Pull A': [['Upper back and biceps', 'back', 'biceps']],
    'Pull B': [['Lats and biceps', 'back', 'biceps']],
    'Legs A': [['Quads and hamstrings', 'quads', 'hamstrings']],
    'Legs B': [['Glutes and hamstrings', 'glutes', 'hamstrings']],
    'Upper A': [['Chest, back and shoulders', 'chest', 'back', 'shoulders']],
    'Upper B': [['Back, chest and arms', 'back', 'chest', ARMS], ['Back and chest', 'back', 'chest']],
    'Lower A': [['Quads and hamstrings', 'quads', 'hamstrings']],
    'Lower B': [['Glutes and hamstrings', 'glutes', 'hamstrings']],
    'Full body A': [['Full body, chest and quads', 'chest', 'quads']],
    'Full body B': [['Full body, shoulders and glutes', 'shoulders', 'glutes'], ['Full body, shoulders and back', 'shoulders', 'back']],
    'Whole body A': [['Whole body, quads and chest', 'quads', 'chest']],
    'Whole body B': [['Whole body, glutes and back', 'glutes', 'back']],
    'Chest and back A': [['Chest and upper back', 'chest', 'back']],
    'Chest and back B': [['Lats and chest', 'back', 'chest']],
    'Shoulders and arms A': [['Shoulders and biceps', 'shoulders', 'biceps']],
    'Shoulders and arms B': [['Shoulders and triceps', 'shoulders', 'triceps']],
    'Chest and triceps A': [['Chest and triceps', 'chest', 'triceps']],
    'Chest and triceps B': [['Chest, triceps and core', 'chest', 'triceps', 'core'], ['Triceps and chest', 'triceps', 'chest']],
    'Back and biceps A': [['Upper back and biceps', 'back', 'biceps']],
    'Back and biceps B': [['Lats and biceps', 'back', 'biceps']],
    'Legs and shoulders A': [['Quads and shoulders', 'quads', 'shoulders']],
    'Legs and shoulders B': [['Glutes and shoulders', 'glutes', 'shoulders']],
    'Torso A': [['Chest and upper back', 'chest', 'back']],
    'Torso B': [['Lats and chest', 'back', 'chest']],
    'Torso C': [['Shoulders and back', 'shoulders', 'back']],
    'Legs and arms A': [['Quads and arms', 'quads', ARMS]],
    'Legs and arms B': [['Hamstrings and arms', 'hamstrings', ARMS]],
    'Legs and arms C': [['Glutes and arms', 'glutes', ARMS]],
};
export const LETTERED = Object.keys(NAMES);

const trains = (exercises, needs) => {
    const has = new Set(exercises.flatMap(r => Object.entries(musclesOf(r)).filter(([, share]) => share === 1).map(([m]) => m)));
    return needs.every(n => [n].flat().some(m => has.has(m)));
};

const plainName = (name) => name.replace(/ [ABC]$/, '');

/** The plan with its lettered days named for their muscles. No name it gives has a letter or a number at the end. */
export function withDayNames(plan) {
    const taken = new Set(plan.days.map(d => d.name));
    return { ...plan, days: plan.days.map((d) => {
        const options = NAMES[d.name];
        if (!options) return d;
        const free = options.filter(([name]) => !taken.has(name));
        const [name] = free.find(([, ...needs]) => trains(d.exercises, needs)) || [taken.has(plainName(d.name)) ? null : plainName(d.name)];
        const now = name || free[0]?.[0] || plainName(d.name);
        taken.add(now);
        const category = colorOf({ name: d.name });
        return { ...d, name: now, base: d.name, ...(category === 'other' ? {} : { category }) };
    }) };
}

/**
 * A name that isn't taken, for a workout they're saving. The second "Chest" is
 * told apart by an exercise in it, not by a number: "Chest with Cable Crossover".
 */
export function freeName(base, rows = [], taken = []) {
    const used = new Set(taken.map(t => String(t || '').trim().toLowerCase()));
    const names = [...new Set((rows || []).map(rowName).filter(Boolean))];
    const options = [base, ...names.map(n => `${base} with ${n}`), ...names.flatMap((n, i) => names.slice(i + 1).map(m => `${base} with ${n} and ${m}`)), `${base}, another one`];
    return options.find(o => !used.has(o.toLowerCase())) || base;
}
