// The one conversation with the coach, a day at a time: what's kept of it, how
// it's told to the coach on the next screen, and the list of earlier talks.
//
// A line is { who: 'me'|'it', text, at, on, via, … }: `on` is the screen it was
// said on, `via` which part of the coach answered ('own' the plan they're on,
// 'plan' one they're trying out, 'live' a workout, 'chat' everything else).
//
// Pure. ui/coach-panel.js draws and saves it.

import { firstSentence, visibleQuestion } from './coach-context.js';

/** One doc a day in coachHistory. */
export const talkId = (day) => `talk_${day}`;
export const dayOfTalk = (id) => /^talk_(\d{4}-\d{2}-\d{2})$/.exec(id || '')?.[1] || null;

const KEEP = 120;        // lines of a day
const KEEP_CHARS = 6000; // of one line
const TELL = 16;         // lines the coach gets, as functions/plan-talk.js#saidIn reads them
const TELL_CHARS = 1500;

const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** "12:15 PM" */
export const clockOf = (at) => new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });

const ENDED = { today: 'Just that day.', always: 'From then on.', once: 'Just that day.', days: 'Just that once.', now: 'You took it.' };

/** What became of a change, for a line that's kept. Its buttons don't come back. */
function outcome(m) {
    if (m.did) return { did: m.did, ...(m.changed ? { changed: true } : {}) };
    if (m.offer?.asks) return {}; // a question to tap, not a change
    if (m.offer) {
        const lines = m.offer.lines.join(' ');
        if (m.undone) return { did: `${lines} You put it back.` };
        return ENDED[m.end] ? { did: `${lines} ${ENDED[m.end]}`, changed: true } : { did: `${lines} You didn’t take it.` };
    }
    if (m.lines?.length) return { did: m.undone ? `${m.lines.join(' ')} You put it back.` : m.lines.join(' ') };
    return {};
}

/** The day as it's saved: words only, no answers that never came. */
export function savedTalk(msgs) {
    return msgs
        .filter(m => !m.failed && !m.review && (m.text || m.did || m.offer || m.lines?.length))
        .slice(-KEEP)
        .map(m => ({ who: m.who, text: clip(m.text || '', KEEP_CHARS), at: m.at || null, on: m.on || null, via: m.via || 'chat', ...outcome(m) }));
}

/** And back again, to read. */
export const fromSaved = (lines) => (Array.isArray(lines) ? lines : [])
    .filter(m => (m?.who === 'me' || m?.who === 'it') && typeof m.text === 'string')
    .map(({ who, text, at, on, via, did, changed }) => ({ who, text, at, on, via, ...(did ? { did, ...(changed ? { changed: true } : {}) } : {}), old: true }));

/** The doc for the day. `messages` (with the training data in it) is the server's. */
export function talkDoc(msgs, day, now) {
    const talk = savedTalk(msgs);
    const first = talk.find(m => m.who === 'me');
    if (!first) return null;
    return {
        talk, day, threadId: talkId(day), timestamp: now,
        question: clip(oneLine(first.text), 200),
        response: talk.find(m => m.who === 'it' && m.text)?.text || '',
    };
}

const said = (m) => [m.text, m.did || (m.offer || m.lines?.length ? outcome(m).did : '')].filter(Boolean).join(' ');

/** An answer that never came is left out, with its question. */
const heard = (msgs) => msgs.filter((m, i) => said(m) && !m.failed && !(m.who === 'me' && msgs[i + 1]?.failed));

/**
 * What was said on other screens since the coach here last heard from them, so
 * nobody has to say it twice. Dated: "the leg press is taken" is about then.
 * @param {Array} msgs - the day, without what they're saying now
 * @param {string} via - who's asking
 */
export function saidElsewhere(msgs, via) {
    const last = msgs.findLastIndex((m, i) => m.via === via && m.who === 'me' && !msgs[i + 1]?.failed);
    return told(heard(msgs.slice(last + 1)).filter(m => m.via !== via));
}

function told(lines) {
    if (!lines.length) return '';
    const rows = lines.slice(-TELL).map(m => `${m.who === 'me' ? `They, ${[m.at ? clockOf(m.at) : '', m.on].filter(Boolean).join(', ')}` : 'You'}: ${clip(oneLine(said(m)), 400)}`);
    return clip(`(Said earlier today on other screens, about how things were then:\n${rows.join('\n')})`, TELL_CHARS * 2);
}

/** An earlier talk they opened and are answering now. */
export function lookingBack(title, when, msgs) {
    const rows = heard(msgs).slice(-TELL).map(m => `${m.who === 'me' ? 'They' : 'You'}: ${clip(oneLine(said(m)), 300)}`);
    return clip(`(They went back to your talk from ${when}, "${title}", and are writing about it now:\n${rows.join('\n')})`, TELL_CHARS * 2);
}

const STALE_MS = 3 * 3600 * 1000;

/**
 * The day as one part of the coach should read it: its own lines as they are,
 * lines from another screen or from hours ago with when and where they were said.
 * @param {string|null} [on] - only what was said here counts as its own: another plan they tried out isn't this one
 */
export function linesFor(msgs, via, on = null, now = Date.now()) {
    return heard(msgs).map((m) => {
        const far = m.via !== via || m.old || (on !== null && m.on !== on);
        const late = m.at && now - Date.parse(m.at) > STALE_MS;
        if (!far && !late) return m;
        const where = m.who === 'me' && m.at ? `(${[clockOf(m.at), m.on].filter(Boolean).join(', ')}) ` : '';
        return far ? { who: m.who, text: clip(where + said(m), TELL_CHARS) } : { ...m, text: where + m.text };
    });
}

/** Words only, for a part of the coach that keeps no list of its own. */
export function asTurns(msgs, words, via, now = Date.now()) {
    const turns = linesFor(msgs, via, null, now).slice(-TELL).map(m => ({ role: m.who === 'me' ? 'user' : 'assistant', content: clip(said(m), TELL_CHARS) }));
    while (turns[0]?.role === 'assistant') turns.shift();
    return [...turns, { role: 'user', content: words }];
}

// ── Earlier talks ────────────────────────────────────────────────────

/** The lines of any saved talk, from before this file too. */
export function linesOf(doc) {
    if (Array.isArray(doc.talk) && doc.talk.length) return fromSaved(doc.talk);
    const at = doc.timestamp || null;
    if (doc.type === 'weekly_review') return [{ who: 'it', text: doc.response || '', at, via: 'chat', old: true }];
    if (Array.isArray(doc.messages) && doc.messages.length) {
        return doc.messages.filter(m => m?.role && typeof m.content === 'string')
            .map(m => ({ who: m.role === 'user' ? 'me' : 'it', text: m.role === 'user' ? visibleQuestion(m.content) : m.content, at, via: 'chat', old: true }));
    }
    return [{ who: 'me', text: visibleQuestion(doc.question), at, via: 'chat', old: true }, { who: 'it', text: doc.response || '', at, via: 'chat', old: true }].filter(m => m.text);
}

const localDay = (at) => { const d = new Date(at); return Number.isNaN(d.getTime()) ? null : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
export const dayOf = (doc) => doc.day || localDay(doc.timestamp);

/** "Today", "Yesterday", "Saturday", "Monday, December 21" */
export function dayWords(day, today) {
    const at = (d) => new Date(`${d}T12:00:00`);
    const ago = Math.round((at(today) - at(day)) / 86400000);
    if (ago === 0) return 'Today';
    if (ago === 1) return 'Yesterday';
    if (ago > 1 && ago < 7) return at(day).toLocaleDateString('en-US', { weekday: 'long' });
    return at(day).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', ...(day.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }) });
}

/** One row of the list. line: what it changed; '' when an older talk doesn't say. */
export function earlierRow(doc, today) {
    const day = dayOf(doc) || today;
    const when = dayWords(day, today);
    if (doc.type === 'weekly_review') return { id: doc.id, day, when: `${when}, from your coach`, title: 'How your week went', line: clip(oneLine(firstSentence(doc.response)), 90) };
    const lines = linesOf(doc);
    const first = lines.find(m => m.who === 'me');
    const kept = Array.isArray(doc.talk);
    const changes = kept ? lines.filter(m => m.changed).map(m => m.did) : (doc.actions || []).filter(a => a?.name && !['program_choices', 'plan_draft'].includes(a.kind)).map(a => a.name);
    const line = changes.length > 2 ? plural(changes.length, 'change') : changes.length ? changes.join(' ') : kept ? 'Nothing changed' : '';
    return { id: doc.id, day, when: first?.on ? `${when}, ${first.on}` : when, title: clip(oneLine(first?.text || doc.question || 'A talk with your coach'), 60), line: clip(oneLine(line), 90) };
}
