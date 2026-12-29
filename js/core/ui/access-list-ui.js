// Requests to join — More, only on Kevin's account (firestore.rules keeps the
// list from everyone else). Who's waiting, who's in, and whether people have to
// ask at all. The alert for a new request opens this.

import { AppState } from '../utils/app-state.js';
import { formatRelative } from '../utils/date-helpers.js';
import { answerPerson, loadPeople, setAskFirst } from '../data/access.js';
import { isOnline, NEEDS_CONNECTION_COPY } from '../data/offline.js';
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

export function accessListHTML({ people, askFirst }) {
    const of = (status, field) => people.filter((p) => p.status === status).sort(newest(field));
    const [waiting, isIn, no] = [of('waiting', 'askedAt'), of('in', 'letInAt'), of('no', 'answeredAt')];
    const group = (label, rows) => (rows.length ? `<div class="group-label">${label}</div><div class="group">${rows.join('')}</div>` : '');
    return `
        ${askFirst && !waiting.length ? '<p class="access-note">Nobody’s waiting. You get an alert when someone asks.</p>' : ''}
        ${group(`Waiting (${waiting.length})`, waiting.map((p) => row(p, `Asked ${formatRelative(p.askedAt)}`, button(p, 'no', 'Deny', 'btn-secondary') + button(p, 'in', 'Approve', 'btn-primary'))))}
        <div class="group-label">New people</div>
        <div class="group">
            <div class="srow">
                <div class="srow-info">
                    <div class="srow-name">Ask to join first</div>
                    <div class="srow-desc">${askFirst ? 'Nobody new gets in until you approve them' : 'Off: anyone with a Google account can use the app and the coach'}</div>
                </div>
                <button class="toggle ${askFirst ? 'on' : ''}" id="ask-first-toggle" aria-label="Ask to join first" aria-pressed="${askFirst}" onclick="toggleAskFirst()"></button>
            </div>
        </div>
        ${group(`In (${isIn.length})`, isIn.map((p) => row(p, p.wasHere || !p.letInAt ? '' : `Let in ${formatRelative(p.letInAt)}`,
        `${p.email && p.askedAt ? `<a class="btn btn-sm btn-secondary" href="${escapeAttr(mailTo(p))}" aria-label="${escapeAttr(`Email ${nameOf(p)}`)}">Email</a>` : ''}${button(p, 'no', 'Remove', 'btn-secondary')}`)))}
        ${group(`Turned down (${no.length})`, no.map((p) => row(p, p.answeredAt ? formatRelative(p.answeredAt) : '', button(p, 'in', 'Approve', 'btn-secondary'))))}`;
}

const paint = () => sheetById(ID)?.setBody(accessListHTML(_list));

export async function openAccessList() {
    if (!sheetById(ID)) openSheet({ id: ID, title: 'Requests to join', size: 'full', bodyHTML: '<p class="access-note">Loading…</p>' });
    try {
        const { people, askFirst } = await loadPeople();
        // Kevin is always in, so there's nothing to answer about that account.
        _list = { people: people.filter((p) => p.uid !== AppState.currentUser?.uid), askFirst };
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
            Object.assign(p, { status: to, answeredAt: now }, to === 'in' ? { letInAt: now } : {});
            paint();
        };
        try {
            await change(status);
            showNotification(status === 'in' ? `${nameOf(p)} is in` : before.status === 'in' ? `${nameOf(p)} is out` : `${nameOf(p)} was turned down`, 'success', undefined,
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
        ...(on ? { title: 'Make new people ask?', message: 'Everyone who already has an account stays in.', confirmLabel: 'Turn on' } : { title: 'Let anyone in?', message: 'Anyone with a Google account can use the app, and you pay for what they ask the coach.', confirmLabel: 'Let anyone in' }),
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

if (typeof window !== 'undefined') {
    window.openAccessList = openAccessList;
    window.answerJoin = answerJoin;
    window.toggleAskFirst = toggleAskFirst;
}
