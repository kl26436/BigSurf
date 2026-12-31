// Needs you: everything that waits for the owner's answer, in one list, each with
// its buttons. Opened from More and from the alerts. Someone the owner picked sees
// photos, gyms and machines here, and nothing else. For the owner, the doors to the
// full lists: people, shared gyms and machines, and problem reports.

import { formatRelative } from '../utils/date-helpers.js';
import { Config } from '../utils/config.js';
import { AppState } from '../utils/app-state.js';
import { canApprove, isTheOwner, loadNeeds } from '../data/needs-you.js';
import { answerPerson, readApprover } from '../data/access.js';
import { setReportOpen } from '../features/problem-reports.js';
import { decisionRows } from './decision-rows.js';
import { refreshNeeds } from './needs-count.js';
import { openOneReport, whereLine } from './problem-report-ui.js';
import { openSheet, sheetById } from './sheet.js';
import './access-list-ui.js'; // puts what the doors below open on window
import './shared-lists-ui.js';

const ID = 'needs-you';
let rows = [];
const decide = decisionRows(() => { paint(); refreshNeeds(); });

export async function openNeedsYou() {
    if (!canApprove()) {
        const uid = AppState.currentUser?.uid; // from an alert, the app may not know yet
        if (!uid || !await readApprover(uid).catch(() => false)) return;
        AppState.approver = true;
    }
    decide.clear();
    rows = [];
    const sheet = openSheet({ id: ID, title: 'Needs you', size: 'full', bodyHTML: '<p class="share-gym__small">Loading…</p>' });
    decide.listen(sheet.body, () => rows);
    try {
        rows = needsRows(await loadNeeds());
        paint();
    } catch (error) {
        console.error('❌ Loading what needs you failed:', error);
        sheetById(ID)?.setBody(`<p class="share-gym__small">Couldn't load the list. Close this and try again.</p>${doors()}`);
    }
    refreshNeeds();
}

const byNewest = (field) => (a, b) => String(b[field] || '').localeCompare(String(a[field] || ''));

const personRow = (p) => {
    const name = p.name || p.email || 'No name';
    return {
        key: `person:${p.id}`, why: 'Wants to join', name, more: [p.name && p.email, `asked ${formatRelative(p.askedAt)}`].filter(Boolean).join(', '),
        choices: {
            yes: { label: 'Approve', primary: true, does: () => answerPerson(p.id, 'in'), done: 'They’re in', back: 'again' },
            no: { label: 'Deny', does: () => answerPerson(p.id, 'no'), done: 'Turned down', back: 'again' },
            again: { does: () => answerPerson(p.id, 'waiting'), done: 'Waiting for your answer again', resets: true },
        },
    };
};

const reportRow = (r) => ({
    key: `report:${r.id}`, why: `Report from ${r.userName || r.userEmail || 'someone'}`,
    name: r.text ? `“${r.text.length > 160 ? `${r.text.slice(0, 160).trimEnd()}…` : r.text}”` : 'A screenshot, no words',
    more: `${whereLine(r)}, ${formatRelative(r.sentAt)}`,
    choices: {
        open: { label: 'Open', opens: () => openOneReport(r) },
        done: { label: 'Done', does: () => setReportOpen(r.id, false), done: 'Done. It’s still under All reports', back: 'again' },
        again: { does: () => setReportOpen(r.id, true), done: 'Back on your list', resets: true },
    },
});

/** People first: they can't get in until there's an answer. */
export function needsRows({ people, photos, gyms, machines, reports, gymNames }) {
    const settle = (d, there) => ({ action: 'settleListing', id: d.gymId, machineId: d.machineId, there });
    const line = (kind, id, choices, words) => ({ key: `${kind}:${id}`, choices, ...words });
    const gymName = (id) => gymNames[id] || 'a gym';
    const disputes = machines.filter((m) => m.kind === 'dispute');
    const twice = machines.filter((m) => m.kind === 'same');
    return [
        ...[...people].sort(byNewest('askedAt')).map(personRow),
        ...[...photos].sort((a, b) => (b.state === 'reported') - (a.state === 'reported')).map((p) => line('photo', `${p.gymId}/${p.machineId}`, {
            yes: { label: p.state === 'waiting' ? 'Show it' : 'Show it again', does: { action: 'photoBack', id: p.gymId, machineId: p.machineId }, done: p.state === 'waiting' ? 'Others see it now' : 'Others see it again' },
            no: { label: 'Delete photo', danger: true, does: { action: 'photoGone', id: p.gymId, machineId: p.machineId }, done: 'Deleted',
                sure: { title: 'Delete this photo?', message: "It goes for everyone, and the same photo can't come back. This can't be undone.", confirmLabel: 'Delete photo', cancelLabel: 'Keep it', destructive: true } },
            ...(isTheOwner() ? { out: { label: 'Remove this person', danger: true, does: { action: 'removePerson', id: p.gymId, machineId: p.machineId }, done: 'They’re out, and their photos are gone',
                sure: { title: 'Remove whoever took this?', message: 'They can’t open the app anymore, and all their photos are deleted. Their workouts stay saved. You can let them back in under People.', confirmLabel: 'Remove them', cancelLabel: 'Keep them', destructive: true } } } : {}),
        }, {
            why: p.state === 'waiting' ? 'New photo' : 'Someone reported a photo',
            name: [p.name, gymName(p.gymId)].filter(Boolean).join(', '), picture: p.picture?.full || p.picture?.thumb,
            more: p.state === 'waiting' ? 'Is it just the machine, with nobody in it? Only they see it until you decide.' : 'Nobody sees it until you decide.',
        })),
        ...disputes.map((d) => line('dispute', d.id, {
            yes: { label: 'Keep it', does: settle(d, true), done: 'Stays on the list', back: 'no' },
            no: { label: 'Take it off', does: settle(d, false), done: 'Off the list', back: 'yes' },
        }, { why: 'People disagree', name: `${d.facts.maker} ${d.facts.name}, ${d.gym}`, more: "It left the list, came back when someone used it, and people still can't find it. It stays listed until you decide." })),
        ...twice.map((t) => line('same', t.id, {
            yes: { label: 'Done', does: { action: 'doneSame', id: t.id }, done: 'Off this list' },
        }, { why: 'Listed twice?', name: `${t.a.name} and ${t.b.name}`, more: 'Someone says these are one machine. If so, take one off under Shared gyms and machines first.' })),
        ...gyms.map((g) => {
            const id = g.id.replace('gym__', '');
            return line('gym', g.id, {
                yes: { label: g.near ? 'List it as well' : 'Show it', does: { action: 'approveGym', id }, done: 'Others can see it', back: 'remove' },
                no: { label: 'Keep private', does: { action: 'declineGym', id }, done: 'Stays private', back: 'yes' },
                remove: { does: { action: 'removeGym', id }, done: 'Off the shared lists', back: 'restore' },
                restore: { does: { action: 'restoreGym', id }, done: 'Others can see it', back: 'remove' },
            }, {
                name: [g.name, g.town].filter(Boolean).join(', '),
                ...(g.byPrivate ? { why: 'Close to a gym you keep private', more: "Make sure it's a public gym. Only you can see it." } : g.near ? { why: `${g.near} is already listed there`, more: "They say it's a different gym. Only they can see it." }
                    : { why: "Can't tell if it's a public gym", more: 'No listing found. Only the person who added it can see it.' }),
            });
        }),
        ...[...reports].sort(byNewest('sentAt')).map(reportRow),
    ];
}

const door = (go, title, status) => `
        <button type="button" class="srow srow--clickable srow--button" onclick="${go}()">
            <span class="srow-info"><span class="srow-name">${title}</span><span class="srow-desc">${status}</span></span>
            <i class="fas fa-chevron-right srow-chev" aria-hidden="true"></i>
        </button>`;
const doors = () => (!isTheOwner() ? '' : `
    <div class="group-label">Look things up</div>
    <div class="group">
        ${door('openAccessList', 'People', 'Who’s in, who can join, and the coach for strangers')}
        ${Config.SHARED_GYMS_ENABLED ? door('openSharedLists', 'Shared gyms and machines', 'What went in by itself, with Undo') : ''}
        ${Config.PROBLEM_REPORTS_ENABLED ? door('openProblemReports', 'All reports', 'Every problem and idea people sent') : ''}
    </div>`);

function paint() {
    sheetById(ID)?.setBody((rows.map(decide.html).join('')
        || `<div class="empty-state-compact"><p>Nothing needs you</p><p class="empty-state-hint">${isTheOwner() ? 'You get an alert when someone asks to join, and one at 6 PM if anything else came in.' : 'You get one alert at 6 PM if a photo, gym or machine came in.'}</p></div>`) + doors());
}
