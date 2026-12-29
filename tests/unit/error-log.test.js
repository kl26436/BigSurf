// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
vi.mock('../../js/core/utils/error-handler.js', () => ({
    getErrorLog: () => [], getUnreadErrorCount: () => 0, markErrorsRead: () => {}, clearErrorLog: () => {},
    clearPersistedErrors: async () => {}, onErrorBadgeChange: () => {},
    loadPersistedErrors: vi.fn(),
}));
vi.mock('../../js/core/ui/confirm-sheet.js', () => ({ confirmSheet: async () => true }));
import { loadPersistedErrors } from '../../js/core/utils/error-handler.js';
import { showErrorLog, toggleErrorLogSource } from '../../js/core/ui/error-log-ui.js';

describe('the saved error log', () => {
    beforeEach(() => { document.body.innerHTML = '<dialog id="error-log-modal"><div id="error-log-list"></div></dialog>'; });
    for (const id of ['a"><img src=b onerror=alert(1)>', "a');alert(1);//"]) {
        it(`names its rows itself, whatever an entry's id is: ${id}`, async () => {
            loadPersistedErrors.mockResolvedValue([{ id, timestamp: '2027-01-06T10:00:00Z', message: 'm', stack: 's', severity: 'error' }]);
            await showErrorLog();
            await toggleErrorLogSource();
            const list = document.getElementById('error-log-list');
            expect(list.querySelectorAll('.error-log-entry')).toHaveLength(1);
            expect(list.querySelector('img')).toBeNull();
            let ran = 0;
            const btn = list.querySelector('.error-expand-btn');
            new Function('alert', 'toggleErrorDetail', btn.getAttribute('onclick'))(() => { ran++; }, () => {});
            expect(ran).toBe(0);
            expect(btn.getAttribute('onclick')).toBe("toggleErrorDetail('e0')");
            expect(list.querySelector('#error-detail-e0')).not.toBeNull();
        });
    }
});
