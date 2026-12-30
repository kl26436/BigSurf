// @vitest-environment jsdom
// The iPhone app: what js/ does differently when window.phoneApp is there, and what
// the server sends to it. The app's own side is phone/src/phone.js.

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fb = vi.hoisted(() => ({
    auth: { currentUser: null, app: { options: { apiKey: 'key' } } },
    signInWithCredential: vi.fn(),
    updateProfile: vi.fn(async () => {}),
    call: vi.fn(async () => ({ data: { success: true } })),
    calls: [],
}));
vi.mock('../../js/core/data/firebase-config.js', () => ({
    auth: fb.auth,
    functions: {},
    httpsCallable: (_f, name) => (data) => { fb.calls.push([name, data]); return fb.call(name, data); },
    signInWithCredential: fb.signInWithCredential,
    updateProfile: fb.updateProfile,
    GoogleAuthProvider: { credential: (id, access) => ({ google: id, access }) },
    OAuthProvider: class { constructor(id) { this.id = id; } credential(c) { return { [this.id]: c }; } },
}));

const { sendMessage } = createRequire(import.meta.url)('../../functions/phone-push.js');

let phone;
beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
    fb.calls.length = 0;
    fb.auth.currentUser = { uid: 'kim' };
    fb.signInWithCredential.mockReset();
    fb.updateProfile.mockClear();
    phone = {
        signIn: vi.fn(),
        alerts: vi.fn(() => 'granted'),
        checkAlerts: vi.fn(async () => 'granted'),
        askForAlerts: vi.fn(async () => 'granted'),
        restAlert: vi.fn(async () => {}),
        cancelRestAlert: vi.fn(async () => {}),
        messageToken: vi.fn(async () => 'token-1'),
        onNewToken: vi.fn(),
        dropToken: vi.fn(async () => {}),
        age: vi.fn(async () => 'adult'),
    };
    window.phoneApp = phone;
});
afterEach(() => { delete window.phoneApp; document.body.innerHTML = ''; });

describe('signing in', () => {
    const load = () => import('../../js/core/ui/phone-sign-in.js');

    it('hands Google’s answer to Firebase', async () => {
        phone.signIn.mockResolvedValue({ idToken: 'i', accessToken: 'a' });
        fb.signInWithCredential.mockResolvedValue({ user: { displayName: 'Kim' } });
        expect(await (await load()).signInOnPhone('google')).toBe(true);
        expect(fb.signInWithCredential).toHaveBeenCalledWith(fb.auth, { google: 'i', access: 'a' });
    });

    it('sends Apple’s nonce along and keeps the name, which Apple gives only once', async () => {
        phone.signIn.mockResolvedValue({ idToken: 'i', nonce: 'n', name: 'Kim Lee' });
        const user = { displayName: null, getIdToken: vi.fn(async () => '') };
        fb.signInWithCredential.mockResolvedValue({ user });
        await (await load()).signInOnPhone('apple');
        expect(fb.signInWithCredential).toHaveBeenCalledWith(fb.auth, { 'apple.com': { idToken: 'i', rawNonce: 'n' } });
        expect(fb.updateProfile).toHaveBeenCalledWith(user, { displayName: 'Kim Lee' });
    });

    it('closing the window is not an error; anything else is', async () => {
        const { signInOnPhone } = await load();
        phone.signIn.mockRejectedValueOnce(new Error('The user canceled the sign-in flow.'));
        expect(await signInOnPhone('google')).toBe(false);
        phone.signIn.mockRejectedValueOnce(new Error('network'));
        await expect(signInOnPhone('google')).rejects.toThrow('network');
    });

    it('puts Apple above Google, once', async () => {
        document.body.innerHTML = '<div><button id="loading-signin-btn">G</button></div>';
        const { addAppleButton } = await load();
        const tap = vi.fn();
        addAppleButton(tap);
        addAppleButton(tap);
        const buttons = [...document.querySelectorAll('button')];
        expect(buttons.map((b) => b.id)).toEqual(['apple-signin-btn', 'loading-signin-btn']);
        buttons[0].click();
        expect(tap).toHaveBeenCalledTimes(1);
    });

    it('deleting the account asks Apple to forget the link, and never throws', async () => {
        const { unlinkApple } = await load();
        const ask = vi.fn(async () => ({ ok: true }));
        fb.auth.currentUser = { providerData: [{ providerId: 'google.com' }] };
        await unlinkApple(ask);
        expect(ask).not.toHaveBeenCalled();
        fb.auth.currentUser = { providerData: [{ providerId: 'apple.com' }], getIdToken: async () => 'me' };
        phone.signIn.mockResolvedValue({ code: 'c' });
        await unlinkApple(ask);
        expect(JSON.parse(ask.mock.calls[0][1].body)).toEqual({ providerId: 'apple.com', tokenType: '3', token: 'c', idToken: 'me' });
        vi.spyOn(console, 'error').mockImplementation(() => {});
        await unlinkApple(async () => { throw new Error('offline'); });
    });
});

describe('alerts', () => {
    const load = () => import('../../js/core/utils/push-notification-manager.js');

    it('the phone itself does the rest alert, without the server', async () => {
        const m = await load();
        expect(await m.scheduleRestNotification(90, 'Bench Press')).toBe('rest');
        const [seconds, body, sound] = phone.restAlert.mock.calls[0];
        expect(sound).toBe(true);
        expect(seconds).toBeGreaterThan(89);
        expect(body).toBe('Time for Bench Press');
        await m.cancelRestNotification();
        expect(phone.cancelRestAlert).toHaveBeenCalled();
        expect(fb.calls).toEqual([]);
    });

    it('skipping the rest right after ticking the set leaves no alert behind', async () => {
        const m = await load();
        const scheduled = m.scheduleRestNotification(90, 'Row');
        await m.cancelRestNotification();
        await scheduled;
        expect(phone.restAlert.mock.calls.length).toBeLessThanOrEqual(phone.cancelRestAlert.mock.calls.length);
    });

    it('saves this phone’s token once per person, and forgets it at sign-out', async () => {
        const m = await load();
        await m.initializeFCM({ ask: false });
        await vi.waitFor(() => expect(localStorage.getItem('bigsurf-phone-token')).toBe('kim:token-1'));
        await m.initializeFCM({ ask: false });
        await Promise.resolve();
        expect(fb.calls).toEqual([['saveDeviceToken', { token: 'token-1', platform: 'ios' }]]);
        await m.unsubscribeThisDevice();
        expect(phone.dropToken).toHaveBeenCalled();
        expect(localStorage.getItem('bigsurf-phone-token')).toBe(null);
    });

    it('doesn’t ask at launch', async () => {
        phone.checkAlerts.mockResolvedValue('prompt');
        const m = await load();
        expect(await m.initializeFCM({ ask: false })).toBe(false);
        expect(phone.askForAlerts).not.toHaveBeenCalled();
    });
});

describe('Apple’s age question', () => {
    const load = () => import('../../js/core/ui/phone-age.js');

    it('is asked once, and an answer of nothing lets them on', async () => {
        phone.age.mockResolvedValue('unknown');
        const { askAge } = await load();
        expect(await askAge()).toBe(true);
        expect(await askAge()).toBe(true);
        expect(phone.age).toHaveBeenCalledTimes(1);
    });

    it('under 18 stops here, with a way to take or delete their data', async () => {
        phone.age.mockResolvedValue('under');
        const { askAge } = await load();
        expect(await askAge()).toBe(false);
        expect(document.getElementById('age-overlay').textContent).toMatch(/18 or older.*Export my data.*Sign out.*Delete account/s);
    });

    it('never comes up in a browser', async () => {
        delete window.phoneApp;
        const { askAge } = await load();
        expect(await askAge()).toBe(true);
        expect(document.getElementById('age-overlay')).toBe(null);
    });
});

describe('pages on the website', () => {
    it('form videos go through /clip, which plays only the players the app uses', async () => {
        const { videoPlayerHtml } = await import('../../js/core/workout/form-video.js');
        const src = 'https://www.youtube.com/embed/dQw4w9WgXcQ';
        expect(videoPlayerHtml('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toContain('https://bigsurf.fit/clip/?v=https%3A%2F%2Fwww.youtube.com%2Fembed%2FdQw4w9WgXcQ');
        const page = readFileSync('clip/index.html', 'utf8');
        const allowed = new RegExp(page.match(/PLAYERS = \/(.*)\/;/)[1]);
        expect(allowed.test(src)).toBe(true);
        expect(allowed.test('https://fast.wistia.net/embed/iframe/t9ebgr40qu')).toBe(true);
        expect(allowed.test('https://evil.example/?https://www.youtube.com/embed/')).toBe(false);
        expect(allowed.test('javascript:alert(1)')).toBe(false);
    });

    it('Withings’ answer is handed to the app only when the app asked', () => {
        const script = readFileSync('index.html', 'utf8').match(/<script>([\s\S]*?)<\/script>/)[1];
        const run = (search) => {
            const at = { pathname: '/', search, hash: '', replace: vi.fn() };
            new Function('window', 'navigator', 'indexedDB', script)({ location: at }, { onLine: true }, undefined);
            return at.replace.mock.calls.flat();
        };
        expect(run('?code=c&state=phone.1')).toEqual(['fitbigsurf://withings?code=c&state=phone.1']);
        expect(run('?code=c&state=kim')).toEqual([]);
    });
});

describe('Withings coming back', () => {
    const back = async (search, asked) => {
        sessionStorage.clear();
        if (asked) localStorage.setItem('withings_state', asked);
        window.history.replaceState({}, '', `/${search}`);
        const { handleWithingsCallback } = await import('../../js/core/features/withings-integration.js');
        return [await handleWithingsCallback(), sessionStorage.getItem('withings_pending_code'), window.location.search];
    };

    it('counts only when this phone asked for it', async () => {
        delete window.phoneApp;
        expect(await back('?code=c&state=web.1', 'web.1')).toEqual([true, 'c', '']);
        expect(await back('?code=c&state=web.1', 'web.2')).toEqual([false, null, '']);
        expect(await back('?code=c&state=web.1')).toEqual([false, null, '']); // the same address a second time
    });
});

describe('what the server sends', () => {
    const user = (web, token) => {
        const gone = vi.fn(async () => {});
        const doc = (data) => ({ get: async () => ({ exists: Boolean(data), data: () => data, ref: { delete: gone } }) });
        return { gone, ref: { collection: (c) => ({ doc: () => doc(c === 'device_tokens' ? token && { token } : web && { subscription: web }) }) } };
    };
    const message = { title: 'T', body: 'B', tag: 'weekly-review', data: { url: '/?open=weekly-review' } };

    it('goes to the web app and the iPhone app', async () => {
        const send = { web: vi.fn(async () => {}), app: vi.fn(async () => {}) };
        expect(await sendMessage(user({ endpoint: 'e' }, 'tok').ref, message, send)).toBe(2);
        expect(JSON.parse(send.web.mock.calls[0][1])).toMatchObject({ ...message, icon: '/assets/brand/web-192.png' });
        expect(send.app.mock.calls[0][0]).toMatchObject({ token: 'tok', notification: { title: 'T', body: 'B' }, data: { url: '/?open=weekly-review' } });
    });

    it('one place failing doesn’t stop the other; a deleted app is forgotten', async () => {
        const u = user({ endpoint: 'e' }, 'tok');
        const send = { web: vi.fn(async () => {}), app: vi.fn(async () => { throw Object.assign(new Error('gone'), { code: 'messaging/registration-token-not-registered' }); }) };
        expect(await sendMessage(u.ref, message, send)).toBe(1);
        expect(u.gone).toHaveBeenCalled();
        await expect(sendMessage(user(null, 'tok').ref, message, send)).rejects.toThrow('gone');
        expect(await sendMessage(user(null, null).ref, message, send)).toBe(0);
    });
});
