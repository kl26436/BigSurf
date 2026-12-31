// Shared lists: what only the app's owner sees. What needs a decision, and what
// went in by itself in the last week, each with Undo. Opened from More.

import { AppState } from '../utils/app-state.js';
import { Config } from '../utils/config.js';
import { formatRelative, getDateString } from '../utils/date-helpers.js';
import { allSharedGyms, decideShared, loadSuggestions, photosToSettle } from '../data/shared-gyms-data.js';
import { isOfflineError } from '../data/offline.js';
import { ownersList } from '../features/gym-list.js';
import { isPhoto } from './machine-row.js';
import { escapeHtml, escapeAttr, showNotification } from './ui-helpers.js';
import { confirmSheet } from './confirm-sheet.js';
import { openSheet, sheetById } from './sheet.js';
import { once } from './busy.js';

const LIST_ID = 'shared-lists';
const DAYS = 7;

/** The rules decide who can read the list; this only decides who sees the row. */
export const seesSharedLists = () => Config.SHARED_GYMS_ENABLED && !!AppState.currentUser && AppState.currentUser.uid === Config.ADMIN_UID;

let rows = [];          // what's drawn, in order
const settled = new Map(); // row key → { text, undo } while the list is open

export async function openSharedLists() {
    if (!seesSharedLists()) return;
    settled.clear();
    const sheet = openSheet({ id: LIST_ID, title: 'Shared lists', size: 'full', bodyHTML: '<p class="share-gym__small">Loading…</p>' });
    sheet.body.addEventListener('click', (e) => {
        const el = e.target.closest('[data-row]');
        if (el) choose(rows[Number(el.dataset.row)], el.dataset.choice);
    });
    try {
        const since = new Date();
        since.setDate(since.getDate() - DAYS);
        const [suggestions, shared, photos] = await Promise.all([loadSuggestions(), allSharedGyms(), photosToSettle()]);
        rows = toRows(ownersList(suggestions, getDateString(since)), shared, photos);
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
function toRows({ disputes, twice, gyms, lately, fresh, left, takenOff }, shared, photos) {
    const settle = (d, there) => ({ action: 'settleListing', id: d.gymId, machineId: d.machineId, there });
    const line = (kind, id, choices, words) => ({ key: `${kind}:${id}`, choices, ...words });
    const gymName = (id) => shared.find((g) => g.id === id)?.name || 'a gym';
    return [
        ...photos.map((p) => line('photo', `${p.gymId}/${p.machineId}`, {
            yes: { label: p.state === 'waiting' ? 'Show it' : 'Show it again', does: { action: 'photoBack', id: p.gymId, machineId: p.machineId }, done: p.state === 'waiting' ? 'Others see it now' : 'Others see it again' },
            no: { label: 'Delete photo', danger: true, does: { action: 'photoGone', id: p.gymId, machineId: p.machineId }, done: 'Deleted',
                sure: { title: 'Delete this photo?', message: "It goes for everyone, and the same photo can't come back. This can't be undone.", confirmLabel: 'Delete photo', cancelLabel: 'Keep it', destructive: true } },
            out: { label: 'Remove this person', danger: true, does: { action: 'removePerson', id: p.gymId, machineId: p.machineId }, done: 'They’re out, and their photos are gone',
                sure: { title: 'Remove whoever took this?', message: 'They can’t open the app anymore, and all their photos are deleted. Their workouts stay saved. You can let them back in under Requests to join.', confirmLabel: 'Remove them', cancelLabel: 'Keep them', destructive: true } },
        }, {
            part: 'needs', why: p.state === 'waiting' ? 'New photo' : 'Someone reported a photo',
            name: [p.name, gymName(p.gymId)].filter(Boolean).join(', '), picture: p.picture?.full || p.picture?.thumb,
            more: p.state === 'waiting' ? 'Is it just the machine, with nobody in it? Only they see it until you decide.' : 'Nobody sees it until you decide.',
        })),
        ...disputes.map((d) => line('dispute', d.id, {
            yes: { label: 'Keep it', does: settle(d, true), done: 'Stays on the list', back: 'no' },
            no: { label: 'Take it off', does: settle(d, false), done: 'Off the list', back: 'yes' },
        }, { part: 'needs', why: 'People disagree', name: `${d.facts.maker} ${d.facts.name}, ${d.gym}`, more: "It left the list, came back when someone used it, and people still can't find it. It stays listed until you decide." })),
        ...twice.map((t) => line('same', t.id, {
            yes: { label: 'Done', does: { action: 'doneSame', id: t.id }, done: 'Off this list' },
        }, { part: 'needs', why: 'Listed twice?', name: `${t.a.name} and ${t.b.name}`, more: 'Someone says these are one machine. If so, take one of them off below.' })),
        ...gyms.map((g) => {
            const id = g.id.replace('gym__', '');
            return line('gym', g.id, {
                yes: { label: g.near ? 'List it as well' : 'Show it', does: { action: 'approveGym', id }, done: 'Others can see it', back: 'remove' },
                no: { label: 'Keep private', does: { action: 'declineGym', id }, done: 'Stays private', back: 'yes' },
                remove: { does: { action: 'removeGym', id }, done: 'Off the shared lists', back: 'restore' },
                restore: { does: { action: 'restoreGym', id }, done: 'Others can see it', back: 'remove' },
            }, {
                part: 'needs', name: [g.name, g.town].filter(Boolean).join(', '),
                ...(g.byPrivate ? { why: 'Close to a gym you keep private', more: "Make sure it's a public gym. Only you can see it." } : g.near ? { why: `${g.near} is already listed there`, more: "They say it's a different gym. Only they can see it." }
                    : { why: "Can't tell if it's a public gym", more: 'No listing found. Only the person who added it can see it.' }),
            });
        }),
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

function rowHTML(row, i) {
    const now = settled.get(row.key);
    const tap = (choice, label) => `<button type="button" class="btn ${row.choices[choice].danger ? 'btn-danger' : 'btn-secondary'} btn-small" data-row="${i}" data-choice="${choice}" aria-label="${escapeAttr(`${label}: ${row.name}`)}">${label}</button>`;
    const buttons = now ? (row.choices[now].back ? tap(row.choices[now].back, 'Undo') : '')
        : Object.entries(row.choices).filter(([, c]) => c.label).map(([k, c]) => tap(k, c.label)).join('');
    const page = /^https:\/\//.test(row.page || '') ? `<a class="shared-lists__link" href="${escapeAttr(row.page)}" target="_blank" rel="noopener noreferrer">See the page</a>` : '';
    return `
        <div class="shared-lists__row">
            ${isPhoto(row.picture) ? `<img class="machine-shot" src="${escapeAttr(row.picture)}" alt="The photo to decide on">` : ''}
            <div class="shared-lists__words">
                ${row.why ? `<div class="shared-lists__why">${escapeHtml(row.why)}</div>` : ''}
                <div class="shared-lists__name">${escapeHtml(row.name)}</div>
                <div class="shared-lists__why">${escapeHtml(now ? row.choices[now].done : row.more)} ${page}</div>
            </div>
            <div class="shared-lists__buttons">${buttons}</div>
        </div>`;
}

function paint() {
    const section = (title, part) => {
        const html = rows.map((r, i) => (r.part === part ? rowHTML(r, i) : '')).join('');
        const n = rows.filter((r) => r.part === part).length;
        return n ? `<div class="sec-head"><h4>${title} <span class="count">${n}</span></h4></div>${html}` : '';
    };
    sheetById(LIST_ID)?.setBody(rows.length
        ? section('Needs you', 'needs') + section('Went in by itself this week', 'lately') + section('Left a list this week', 'left') + section('New machines from others', 'fresh') + section('Shared gyms', 'shared') + section('Taken off', 'off')
        : `<div class="empty-state-compact"><p>Nothing needs you</p><p class="empty-state-hint">New gyms and machines show up here when people share them.</p></div>`);
}

function choose(row, choice) {
    const picked = row?.choices[choice];
    if (!picked) return undefined;
    return once(`shared-list-${row.key}`, async () => {
        if (picked.sure && !(await confirmSheet(picked.sure))) return;
        try {
            await decideShared(picked.does);
            settled.set(row.key, choice);
            showNotification(picked.done, 'success');
        } catch (error) {
            if (!isOfflineError(error)) console.error('❌ Settling a shared list failed:', error);
            // The server's own words say why, like a gym renamed since.
            const said = /failed-precondition|not-found/.test(error?.code || '') ? error.message : null;
            showNotification(said || "Couldn't save that — try again", 'error');
        }
        paint();
    });
}

if (typeof window !== 'undefined') window.openSharedLists = openSharedLists;
