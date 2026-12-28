// @vitest-environment jsdom
// "Change" on Home. Talking it over is the Coach button's, on every page.
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../js/core/utils/app-state.js', () => ({ AppState: { currentUser: { uid: 'u1' }, workoutPlans: [{ id: 'legs', name: 'Legs' }], settings: {}, getTodayDateString: () => '2027-01-06' } }));
vi.mock('../../js/core/data/firebase-config.js', async () => (await import('../fixtures/firestore-mock.js')).createFirestoreMock(new Map()));

const { openHomeChange } = await import('../../js/core/ui/home-ui.js');
const rows = () => [...document.querySelectorAll('#home-change .order-choice__title')].map(b => b.textContent);

beforeEach(() => { document.body.innerHTML = ''; });

describe('Change on Home', () => {
    it('offers another workout, an empty one, and editing today’s', () => {
        openHomeChange('legs');
        expect(rows()).toEqual(['Do a different workout', 'Start empty', 'Edit Legs']);
    });
    it('has nothing to edit without a workout', () => {
        openHomeChange();
        expect(rows()).toEqual(['Do a different workout', 'Start empty']);
    });
});
