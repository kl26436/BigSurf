// Shared gyms and machines: what only the app's owner sees. What went in by itself
// in the last week, each with Undo, and every shared gym. Opened from "Needs you"
// (needs-you-ui.js), which has what needs a decision.

import { Config } from '../utils/config.js';
import { formatRelative, getDateString } from '../utils/date-helpers.js';
import { allSharedGyms, loadSuggestions } from '../data/shared-gyms-data.js';
import { isTheOwner } from '../data/needs-you.js';
import { ownersList } from '../features/gym-list.js';
import { decisionRows } from './decision-rows.js';
import { openSheet, sheetById } from './sheet.js';

const LIST_ID = 'shared-lists';
const DAYS = 7;

/** The rules decide who can read the list; this only decides who sees the row. */
export const seesSharedLists = () => Config.SHARED_GYMS_ENABLED && isTheOwner();

let rows = [];          // what's drawn, in order
const decide = decisionRows(() => paint());

export async function openSharedLists() {
    if (!seesSharedLists()) return;
    decide.clear();
    const sheet = openSheet({ id: LIST_ID, title: 'Shared gyms and machines', size: 'full', bodyHTML: '<p class="share-gym__small">Loading…</p>' });
    decide.listen(sheet.body, () => rows);
    try {
        const since = new Date();
        since.setDate(since.getDate() - DAYS);
        const [suggestions, shared] = await Promise.all([loadSuggestions(), allSharedGyms()]);
        rows = toRows(ownersList(suggestions, getDateString(since)), shared);
        paint();
    } catch (error) {
        console.error('❌ Loading the shared lists failed:', error);
        sheetById(LIST_ID)?.setBody('<p class="share-gym__small">Couldn\'t load the lists. Close this and try again.</p>');
    }
}

const offAndOn = ({ kind, id }, offLabel, onLabel) => ({
    off: { label: offLabel, does: kind === 'gym' ? { action: 'removeGym', id } : { action: 'settleMachine', id, hidden: true }, done: 'Off the shared lists', back: 'on' },
    on: { label: onLabel, does: kind === 'gym' ? { action: 'restoreGym', id } : { action: 'settleMachine', id, hidden: false }, done: 'Back on the shared lists', back: 'off' },
});

/** Each choice, what it says once done, and the choice that takes it back. */
function toRows({ lately, fresh, left, takenOff }, shared) {
    const settle = (d, there) => ({ action: 'settleListing', id: d.gymId, machineId: d.machineId, there });
    const line = (kind, id, choices, words) => ({ key: `${kind}:${id}`, choices, ...words });
    return [
        ...lately.map((l) => line(l.kind, l.id, offAndOn(l, 'Undo', null), { part: 'lately', name: l.name, page: l.page, more: `${l.why}, ${formatRelative(l.on)}` })),
        ...left.map((l) => line('left', l.id, {
            yes: { label: 'Put it back', does: settle(l, true), done: 'Back on the list', back: 'no' },
            no: { does: settle(l, false), done: 'Off the list', back: 'yes' },
        }, { part: 'left', name: `${l.facts.maker} ${l.facts.name}, ${l.gym}`, more: `Two people said "Not here", ${formatRelative(l.on)}` })),
        ...fresh.map((m) => line(m.kind, m.id, offAndOn(m, 'Take it off', null), { part: 'fresh', name: m.name, more: `Not checked yet${m.on ? `, added ${formatRelative(m.on)}` : ''}` })),
        ...shared.sort((a, b) => a.name.localeCompare(b.name)).map((g) => {
            const { off, on } = offAndOn({ kind: 'gym', id: g.id }, 'Take gym off', null);
            const n = `${g.count} machine${g.count === 1 ? '' : 's'}`;
            return line('shared', g.id, {
                off, on,
                ...(g.count ? { empty: {
                    label: 'Clear machines', does: { action: 'emptyGym', id: g.id }, done: 'No machines listed now',
                    sure: { title: `Clear ${n} from ${g.name}?`, message: "Nobody sees them there any more, and what people said about them goes too. This can't be undone. The gym stays, and a machine comes back when someone uses it there.", confirmLabel: `Clear ${n}`, cancelLabel: 'Keep them', destructive: true },
                } } : {}),
            }, { part: 'shared', name: [g.name, g.town].filter(Boolean).join(', '), more: `${n} listed` });
        }),
        ...takenOff.map((l) => line(l.kind, l.id, offAndOn(l, null, 'Put it back'), { part: 'off', name: l.name, more: 'Nobody else sees it' })),
    ];
}

function paint() {
    const section = (title, part) => {
        const html = rows.map((r, i) => (r.part === part ? decide.html(r, i) : '')).join('');
        const n = rows.filter((r) => r.part === part).length;
        return n ? `<div class="sec-head"><h4>${title} <span class="count">${n}</span></h4></div>${html}` : '';
    };
    sheetById(LIST_ID)?.setBody(rows.length
        ? section('Went in by itself this week', 'lately') + section('Left a list this week', 'left') + section('New machines from others', 'fresh') + section('Shared gyms', 'shared') + section('Taken off', 'off')
        : `<div class="empty-state-compact"><p>Nothing shared yet</p><p class="empty-state-hint">New gyms and machines show up here when people share them.</p></div>`);
}

if (typeof window !== 'undefined') window.openSharedLists = openSharedLists;
