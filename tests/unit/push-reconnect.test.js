// @vitest-environment jsdom
// Settings → Notifications: a phone that allowed notifications but has no
// subscription (renewing after a key change failed) used to have no button.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const push = vi.hoisted(() => ({ on: false }));
vi.mock('../../js/core/data/firebase-config.js', () => new Proxy({}, { get: (_, k) => (k === 'then' ? undefined : () => ({})), has: () => true }));
vi.mock('../../js/core/utils/push-notification-manager.js', () => ({
    isFCMAvailable: () => push.on,
    getPushSubscription: () => (push.on ? { endpoint: 'https://push.example/1' } : null),
    initializeFCM: vi.fn(),
    scheduleRestNotification: vi.fn(),
}));
const { renderNotificationDiagnostics } = await import('../../js/core/ui/settings-ui.js');

describe('notification rows', () => {
    beforeEach(() => {
        push.on = false;
        vi.stubGlobal('PushManager', class {});
        Object.defineProperty(navigator, 'serviceWorker', { value: {}, configurable: true });
    });
    const html = (permission) => { vi.stubGlobal('Notification', { permission }); return renderNotificationDiagnostics(); };

    it('allowed but not connected: a button to reconnect', () => {
        expect(html('granted')).toContain('Turn alerts back on');
        expect(html('granted')).toContain('notifDiagEnable()');
    });
    it('not asked yet: one row that asks', () => {
        expect(html('default')).toContain('Turn on alerts');
        expect(html('default')).toContain('notifDiagEnable()');
    });
    it('connected: the test button, no reconnect', () => {
        push.on = true;
        expect(html('granted')).toContain('notifDiagTest()');
        expect(html('granted')).not.toContain('notifDiagEnable()');
    });
    it('blocked in the browser: says where to turn it on, no button that can’t work', () => {
        push.on = true;
        expect(html('denied')).toContain('browser’s settings');
        expect(html('denied')).not.toContain('notifDiagEnable()');
        expect(html('denied')).not.toContain('notifDiagTest()');
    });
});
