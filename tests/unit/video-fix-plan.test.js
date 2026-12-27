// The planner behind scripts/fix-default-videos.mjs, and the check that the
// bundled libraries no longer carry any of the links it replaces.

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import { planVideoFixes } from '../../scripts/lib/video-fix-plan.mjs';

const read = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const fixes = read('scripts/lib/default-video-fixes.json');
const lib = read('data/exercises.json');
const rows = read('data/workouts.json').flatMap(w => w.exercises);

const curl = fixes.find(f => f.name === 'Standing Leg Curl Machine');

describe('default form videos', () => {
    it('every bundled default video is a well-formed YouTube link', () => {
        const bad = [...lib, ...rows].filter(e => e.video && !/^https:\/\/www\.youtube\.com\/(watch\?v=|shorts\/)[\w-]{11}$/.test(e.video));
        expect(bad.map(e => `${e.name}: ${e.video}`)).toEqual([]);
    });

    it('nothing is left to fix in the bundled library or default workouts', () => {
        const plan = planVideoFixes({ fixes, defaults: lib, templates: [{ id: 't', exercises: rows }] });
        expect(plan.defaults).toEqual([]);
        expect(plan.templates).toEqual([]);
    });
});

describe('planVideoFixes', () => {
    it('replaces a video only when the name and the current link both match', () => {
        const plan = planVideoFixes({
            fixes,
            defaults: [
                { id: 'a', name: 'standing leg curl machine ', video: curl.from },
                { id: 'b', name: 'Seated Leg Curl Machine', video: curl.from },   // same link, right for this one
                { id: 'c', name: 'Standing Leg Curl Machine', video: 'https://youtu.be/mine' },
            ],
        });
        expect(plan.defaults).toEqual([{ id: 'a', name: 'standing leg curl machine ', from: curl.from, to: curl.to }]);
        expect(plan.leftover.map(r => r.id)).toEqual(['b']);
    });

    it('plans overrides and saved workout rows by row index', () => {
        const plan = planVideoFixes({
            fixes,
            overrides: [{ id: 'o', name: 'Standing Leg Curl Machine', video: curl.from }],
            templates: [{ id: 't1', name: 'Legs', exercises: [{ machine: 'Leg Press' }, { machine: 'Standing Leg Curl Machine', video: curl.from }] }, { id: 't2', name: 'Pull', exercises: [{ name: 'Leg Curl Machine', video: curl.from }] }, { id: 't3' }],
        });
        expect(plan.overrides).toHaveLength(1);
        expect(plan.templates).toEqual([{ templateId: 't1', template: 'Legs', idx: 1, name: 'Standing Leg Curl Machine', from: curl.from, to: curl.to }]);
        expect(plan.leftover).toEqual([{ id: 't2', name: 'Leg Curl Machine', video: curl.from, template: 'Pull' }]);
    });
});
