// Someone who said yes to the coach, for tests that talk to it.
export async function sayYesToCoach(store, uid = 'u1') {
    store.set(`users/${uid}/agreements/coach_1`, { kind: 'coach', yes: true, version: 'coach-2026-12-29', at: '2026-12-29T12:00:00.000Z' });
    const { loadAgreements } = await import('../../js/core/data/agreements.js');
    await loadAgreements();
}
