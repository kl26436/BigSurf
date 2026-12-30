// What the server refuses, and what never leaves Kevin's folder with a deploy.
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { pushSender } from '../../functions/send-push.js';
import { okDeviceToken } from '../../functions/rest-alert-check.js';

const server = readFileSync('functions/index.js', 'utf8');
const hosting = JSON.parse(readFileSync('firebase.json', 'utf8')).hosting;

describe('notifications', () => {
    const to = (endpoint) => ({ endpoint, keys: { p256dh: 'a', auth: 'b' } });
    it('go only to a browser’s own push service, whatever was saved', async () => {
        const sendNotification = vi.fn().mockResolvedValue('sent');
        const send = pushSender({ sendNotification });
        await expect(send(to('https://web.push.apple.com/abc'), 'x')).resolves.toBe('sent');
        for (const bad of [to('https://example.com/abc'), to('http://web.push.apple.com/a'), to('https://fcm.googleapis.com.example.com/a'), undefined, {}]) {
            await expect(send(bad, 'x')).rejects.toThrow(/Not a push service/);
        }
        expect(sendNotification).toHaveBeenCalledTimes(1);
    });
    it('nothing in index.js goes around that', () => {
        expect(server.match(/webpush\.sendNotification/g)).toBeNull();
        expect(server.match(/sendWebPush\(/g).length).toBeGreaterThanOrEqual(3);
        // Two functions have a yes-or-no option called sendPush: calling that would send nothing.
        expect(server.match(/\bsendPush\(/g)).toBeNull();
        expect(server.match(/\{[^{}]*\bsendWebPush\b[^{}]*\} = \{\}/g)).toBeNull();
    });
    it('the web sender leaves the iPhone app’s alerts to theirs', () => {
        expect(server).toMatch(/if \(notification\.type === 'native'\) return;/);
    });
    it('a phone’s address looks like one', () => {
        expect(okDeviceToken('fGh1:APA91bE_x-Y.z' + 'a'.repeat(130))).toBe(true);
        for (const bad of [null, {}, '', 'short', 'a b'.repeat(10), 'a'.repeat(5000)]) expect(okDeviceToken(bad)).toBe(false);
    });
});

describe('every function people can call', () => {
    it('has a ceiling on how many run at once', () => {
        const calls = [...server.matchAll(/exports\.(\w+) = functions([\s\S]*?)\.https\s*\.?onCall/g)];
        expect(calls.length).toBeGreaterThan(15);
        for (const [, name, setup] of calls) expect(`${name} ${setup}`).toMatch(/QUICK|maxInstances/);
    });
    it('place searches are counted per person', () => {
        expect(server.match(/enforceAiDailyLimit\(context\.auth\.uid, 'places', 100\)/g)).toHaveLength(2);
    });
    it('asking to join needs an address Google or Apple vouched for', () => {
        expect(server).toMatch(/token\.email_verified !== true/);
    });
});

describe('the site', () => {
    it('never publishes a key file or a log', () => {
        for (const site of hosting) {
            for (const p of ['**/*serviceAccount*.json', '**/*firebase-adminsdk*.json', '**/*[kK]ey*.json']) expect(site.ignore).toContain(p);
            expect(site.ignore.join()).toMatch(/log/);
        }
    });
    it('can’t be shown inside someone else’s page, but sign-in’s own frame and the clip player can', () => {
        for (const site of hosting) {
            const rule = site.headers.find((h) => h.headers.some((x) => x.key === 'X-Frame-Options'));
            const re = new RegExp(rule.regex);
            for (const p of ['/', '/index.html', '/welcome', '/privacy', '/anything/else', '/c', '/cl', '/cli', '/coach', '/client']) expect(re.test(p)).toBe(true);
            for (const p of ['/__/auth/iframe', '/__/auth/handler', '/__/firebase/init.json', '/clip', '/clip/', '/clip/map/']) expect(re.test(p)).toBe(false);
        }
    });
});
