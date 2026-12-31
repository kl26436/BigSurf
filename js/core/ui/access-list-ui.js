// People — from "Needs you" in More, only on Kevin's account (firestore.rules keeps the
// list from everyone else). Who's waiting, who's in, and whether people have to
// ask at all. Also everyone who signed up,
// newest first, and who's a friend: friends
// keep the coach when the strangers' part of what it may cost is used up. An approver
// answers photos, gyms and machines (needs-you-ui.js).

import { AppState } from '../utils/app-state.js';
import { formatRelative } from '../utils/date-helpers.js';
import { answerPerson, loadPeople, setApprover, setAskFirst, setFriend, setStrangersCoach } from '../data/access.js';
import { isOnline, NEEDS_CONNECTION_COPY } from '../data/offline.js';
import { isFriend, STRANGERS_MONTH } from '../features/coach-limits.js';
import { once } from './busy.js';
import { confirmSheet } from './confirm-sheet.js';
import { openSheet, sheetById } from './sheet.js';
import { escapeAttr, escapeHtml, escapeJsArg, showNotification } from './ui-helpers.js';

const ID = 'access-list';
let _list = null;

const nameOf = (p) => p.name || p.email || 'No name';
const newest = (field) => (a, b) => String(b[field] || '').localeCompare(String(a[field] || ''));

/** An email Kevin sends from their own mail app. */
function mailTo(p) {
    const body = `Hi${p.name ? ` ${p.name.split(' ')[0]}` : ''},\n\nYou're in. Open Big Surf here: https://bigsurf.fit/?app\n`;
    return `mailto:${encodeURIComponent(p.email)}?subject=${encodeURIComponent('You’re in: Big Surf')}&body=${encodeURIComponent(body)}`;
}

function row(p, when, buttons) {
    return `
        <div class="srow access-person">
            <div class="srow-info">
                <div class="srow-name">${escapeHtml(nameOf(p))}</div>
                ${p.name && p.email ? `<div class="srow-desc">${escapeHtml(p.email)}</div>` : ''}
                ${when ? `<div class="srow-desc">${escapeHtml(when)}</div>` : ''}
            </div>
            <div class="access-do">${buttons}</div>
        </div>`;
}
const button = (p, status, label, kind) => `<button type="button" class="btn btn-sm ${kind}" onclick="answerJoin('${escapeJsArg(p.uid)}', '${status}')" aria-label="${escapeAttr(`${label} ${nameOf(p)}`)}">${label}</button>`;

const friendButton = (p, yes) => `<button type="button" class="chip ${yes ? 'active' : ''}" onclick="markFriend('${escapeJsArg(p.uid)}', ${!yes})" aria-pressed="${yes}" aria-label="${escapeAttr(`${nameOf(p)} is a friend`)}">Friend</button>`;
const approverButton = (p) => `<button type="button" class="chip ${p.approver ? 'active' : ''}" onclick="markApprover('${escapeJsArg(p.uid)}', ${!p.approver})" aria-pressed="${!!p.approver}" aria-label="${escapeAttr(`${nameOf(p)} is an approver`)}">Approver</button>`;

/** The coach for people who aren't friends: what they used, and the switch. */
function coachRows({ strangersCoach = true, strangersSpent = null }) {
    const spent = strangersSpent == null ? '' : `They’ve used $${strangersSpent.toFixed(2)} of $${STRANGERS_MONTH} this month. `;
    return `
        <div class="group-label">Coach</div>
        <div class="group">
            <div class="srow">
                <div class="srow-info">
                    <div class="srow-name">Coach for strangers</div>
                    <div class="srow-desc">${spent}${strangersCoach ? 'At the limit it stops for them, not for you and your friends.' : 'Off: only you and your friends can use it.'}</div>
                </div>
                <button class="toggle ${strangersCoach ? 'on' : ''}" id="strangers-coach-toggle" aria-label="Coach for strangers" aria-pressed="${strangersCoach}" onclick="toggleStrangersCoach()"></button>
            </div>
        </div>`;
}

export function accessListHTML({ people, askFirst, missing = false, ...coach }) {
    const of = (status, field) => people.filter((p) => p.status === status).sort(newest(field));
    const [waiting, isIn, no] = [of('waiting', 'askedAt'), of('in', 'letInAt'), of('no', 'answeredAt')];
    const joined = (p) => p.joinedAt || p.letInAt || '';
    const when = (p) => (p.joinedAt ? `Joined ${formatRelative(p.joinedAt)}` : p.wasHere || !p.letInAt ? '' : `Let in ${formatRelative(p.letInAt)}`);
    const everyone = [...isIn].sort((a, b) => joined(b).localeCompare(joined(a)));
    const friends = isIn.filter(isFriend).length;
    const approvers = isIn.filter((p) => p.approver).length;
    const inRow = (p) => row(p, when(p),
        `${p.email && p.askedAt ? `<a class="btn btn-sm btn-secondary" href="${escapeAttr(mailTo(p))}" aria-label="${escapeAttr(`Email ${nameOf(p)}`)}">Email</a>` : ''}${button(p, 'no', 'Remove', 'btn-secondary')}${friendButton(p, isFriend(p))}${approverButton(p)}`);
    const group = (label, rows) => (rows.length ? `<div class="group-label">${label}</div><div class="group">${rows.join('')}</div>` : '');
    return `
        ${askFirst && !waiting.length ? '<p class="access-note">Nobody’s waiting. You get an alert when someone asks.</p>' : ''}
        ${group(`Waiting (${waiting.length})`, waiting.map((p) => row(p, `Asked ${formatRelative(p.askedAt)}`, button(p, 'no', 'Deny', 'btn-secondary') + button(p, 'in', 'Approve', 'btn-primary'))))}
        <div class="group-label">New people</div>
        <div class="group">
            <div class="srow">
                <div class="srow-info">
                    <div class="srow-name">Ask to join first</div>
                    <div class="srow-desc">${askFirst ? 'Nobody new gets in until you approve them' : 'Off: anyone with a Google account can use the app'}</div>
                </div>
                <button class="toggle ${askFirst ? 'on' : ''}" id="ask-first-toggle" aria-label="Ask to join first" aria-pressed="${askFirst}" onclick="toggleAskFirst()"></button>
            </div>
        </div>
        ${coachRows(coach)}
        ${missing ? '<p class="access-note">Couldn’t look for new people. Close this and open it again.</p>' : ''}
        ${group(`People (${isIn.length}), ${friends} ${friends === 1 ? 'friend' : 'friends'}${approvers ? `, ${approvers} ${approvers === 1 ? 'approver' : 'approvers'}` : ''}`, everyone.map(inRow))}
        ${group(`Turned down (${no.length})`, no.map((p) => row(p, p.answeredAt ? formatRelative(p.answeredAt) : '', button(p, 'in', 'Approve', 'btn-secondary'))))}`;
}

const paint = () => sheetById(ID)?.setBody(accessListHTML(_list));

export async function openAccessList() {
    if (!sheetById(ID)) openSheet({ id: ID, title: 'People', size: 'full', bodyHTML: '<p class="access-note">Loading…</p>' });
    try {
        const { people, ...rest } = await loadPeople();
        // Kevin is always in, so there's nothing to answer about that account.
        _list = { people: people.filter((p) => p.uid !== AppState.currentUser?.uid), ...rest };
        paint();
    } catch (e) {
        console.error('❌ Loading requests failed:', e);
        sheetById(ID)?.setBody('<p class="access-note">Couldn’t load the list. Close this and try again.</p>');
    }
}

export async function answerJoin(uid, status) {
    const p = _list?.people.find((x) => x.uid === uid);
    if (!p) return;
    if (p.status === 'in' && status === 'no' && !await confirmSheet({
        title: `Remove ${nameOf(p)}?`, message: 'They can’t open the app anymore. Their workouts stay saved, and you can approve them again.', confirmLabel: 'Remove', cancelLabel: 'Keep them', destructive: true,
    })) return;
    await once(`access-${uid}`, async () => {
        if (!isOnline()) return showNotification(NEEDS_CONNECTION_COPY, 'info');
        const before = { ...p };
        const change = async (to) => {
            await answerPerson(uid, to);
            const now = new Date().toISOString();
            Object.assign(p, { status: to, answeredAt: now }, to === 'in' ? { letInAt: now } : { approver: false });
            paint();
        };
        try {
            await change(status);
            // Removing them asked first, and the list shows it.
            if (before.status !== 'in') showNotification(status === 'in' ? `${nameOf(p)} is in` : `${nameOf(p)} was turned down`, 'success', undefined,
                { label: 'Undo', onClick: () => change(before.status).catch(() => showNotification('That didn’t go through. Try again.', 'error')) });
        } catch (e) {
            console.error('❌ Answering a request failed:', e);
            showNotification('That didn’t go through. Try again.', 'error');
        }
    });
}

export async function toggleAskFirst() {
    const on = !_list?.askFirst;
    const yes = await confirmSheet({
        cancelLabel: 'Go back',
        ...(on ? { title: 'Make new people ask?', message: 'Everyone who already has an account stays in.', confirmLabel: 'Turn on' } : { title: 'Let anyone in?', message: 'Anyone with a Google account can use the app. They get the coach like a stranger until you make them a friend.', confirmLabel: 'Let anyone in' }),
    });
    if (!yes) return;
    await once('ask-first', async () => {
        try {
            await setAskFirst(on);
            showNotification(on ? 'New people have to ask now' : 'Anyone can join now', 'success');
        } catch (e) {
            console.error('❌ Changing who can join failed:', e);
            showNotification('That didn’t go through. Try again.', 'error');
        }
        await openAccessList();
    }, { button: document.getElementById('ask-first-toggle') });
}

export async function markFriend(uid, yes) {
    const p = _list?.people.find((x) => x.uid === uid);
    if (!p) return;
    await once(`access-${uid}`, async () => {
        if (!isOnline()) return showNotification(NEEDS_CONNECTION_COPY, 'info');
        const change = async (to) => { await setFriend(uid, to); p.friend = to; paint(); };
        try {
            await change(yes);
            showNotification(yes ? `${nameOf(p)} is a friend now` : `${nameOf(p)} gets the coach like a stranger now`, 'success', undefined,
                { label: 'Undo', onClick: () => change(!yes).catch(() => showNotification('That didn’t go through. Try again.', 'error')) });
        } catch (e) {
            console.error('❌ Marking a friend failed:', e);
            showNotification('That didn’t go through. Try again.', 'error');
        }
    });
}

export async function markApprover(uid, yes) {
    const p = _list?.people.find((x) => x.uid === uid);
    if (!p) return;
    const first = p.name ? p.name.split(' ')[0] : nameOf(p);
    if (yes && !await confirmSheet({
        title: `Make ${first} an approver?`, message: `${first} can answer new photos, gyms and machine questions for everyone. They don’t see who wants to join, emails or problem reports, and they can’t remove people.`, confirmLabel: `Make ${first} an approver`, cancelLabel: 'Not now',
    })) return;
    await once(`access-${uid}`, async () => {
        if (!isOnline()) return showNotification(NEEDS_CONNECTION_COPY, 'info');
        try {
            await setApprover(uid, yes);
            p.approver = yes;
            paint();
            showNotification(yes ? `${first} is an approver now` : `${first} isn’t an approver anymore`, 'success');
        } catch (e) {
            console.error('❌ Marking an approver failed:', e);
            showNotification('That didn’t go through. Try again.', 'error');
        }
    });
}

export async function toggleStrangersCoach() {
    const on = _list?.strangersCoach === false;
    await once('strangers-coach', async () => {
        if (!isOnline()) return showNotification(NEEDS_CONNECTION_COPY, 'info');
        try {
            await setStrangersCoach(on);
            _list.strangersCoach = on;
            paint();
            showNotification(on ? 'Strangers can use the coach' : 'The coach is off for strangers', 'success');
        } catch (e) {
            console.error('❌ Changing the coach for strangers failed:', e);
            showNotification('That didn’t go through. Try again.', 'error');
        }
    }, { button: document.getElementById('strangers-coach-toggle') });
}

if (typeof window !== 'undefined') {
    window.markFriend = markFriend;
    window.markApprover = markApprover;
    window.toggleStrangersCoach = toggleStrangersCoach;
    window.openAccessList = openAccessList;
    window.answerJoin = answerJoin;
    window.toggleAskFirst = toggleAskFirst;
}
