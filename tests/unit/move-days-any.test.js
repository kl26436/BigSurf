// Whatever the plan, the log and the change: the days on the card are the days every page shows after.
import { it, expect } from 'vitest';
import { daysAhead, keepMoved, realChanges } from '../../js/core/features/move-days.js';
import { arrange, withMoved } from '../../js/core/features/moved-days.js';
import { addDaysTo } from '../../js/core/features/plan-days.js';
let seed = 7; const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 65536) % n; };
const K = ['mon','tue','wed','thu','fri','sat','sun']; const IDS = ['a','b','c','d','e'];
const T = IDS.map(id => ({ id, name: `W ${id}`, exercises: [{ name: 'x' }] }));
for (const ordered of [false, true]) it(ordered ? 'in order' : 'by weekday', () => {
  let total = 0;
  for (let n = 0; n < 800; n++) {
    let saved; const mon = '2026-12-28';
    if (ordered) saved = { mode: 'order', order: Array.from({ length: 3 + rnd(6) }, () => ['rest', ...IDS][rnd(6)]).concat('a'), skips: [], restedOn: null, place: { date: mon, at: `${mon}T06:00:00.000Z`, done: [], last: null } };
    else { const days = {}, restDays = []; const pool = [...IDS]; for (const k of K) { const r = rnd(8); if (r < 5 && pool.length) days[k] = pool.splice(rnd(pool.length), 1)[0]; else if (r === 5) restDays.push(k); } saved = { days, restDays }; }
    const today = addDaysTo(mon, rnd(7)); const workouts = [];
    for (let d = mon; d <= today; d = addDaysTo(d, 1)) if (rnd(3) && (d < today || !rnd(3))) { const id = IDS[rnd(5)]; workouts.push({ id: d, templateId: id, workoutType: `W ${id}`, date: d, completedAt: `${d}T10:00:00.000Z` }); }
    let settings = {}; const byHand = !ordered && !rnd(3);
    for (let round = 0; round < 2; round++) {
      const nowIso = `${today}T1${2 + round}:00:00.000Z`;
      const c = { saved, byHand, settings, workouts, templates: T, today };
      const ahead = daysAhead(c);
      const own = ordered ? saved.order.filter(x => x !== 'rest') : IDS;
      const ch = realChanges(ahead.days, [...new Set([rnd(7), rnd(7), rnd(7)])].map(i => ({ date: ahead.days[i].date, id: rnd(2) ? 'rest' : own[rnd(own.length)] })));
      if (!ch.length) continue;
      const mo = (d) => d <= '2027-01-03'; if (!ordered && ch.some(c => c.id !== 'rest' && mo(c.date) && workouts.some(w => w.templateId === c.id))) continue;
      const next = arrange(withMoved(saved, settings, today), ahead.days, ch, { workouts, templates: T, today, nowIso });
      if (!ordered && [true, false].some(wk => { const l = next.filter(d => d.id !== 'rest' && mo(d.date) === wk).map(d => d.id); return new Set(l).size < l.length; })) continue;
      settings = { movedDays: keepMoved({ ...c, ahead, next, changes: ch, nowIso }) };
      const got = daysAhead({ ...c, settings }).days.map(d => d.id).join(' '); const want = next.map(d => d.id).join(' ');
      total += 1;
      expect(got, JSON.stringify({ saved, today, workouts: workouts.map(w => w.id + w.templateId), ch })).toBe(want);
    }
  }
  expect(total).toBeGreaterThan(500);
});
