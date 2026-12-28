// Replacing the notifications key: the script that does it, and the server's
// check that the two halves belong together.
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { makePair, withPublicKey, run, CLIENT, SERVER } from '../../scripts/new-push-key.mjs';
import { isKeyPair, describePushError } from '../../functions/push-key.js';

const OLD = 'OLD_public-key';
const keyIn = (text) => text.match(/const VAPID_PUBLIC_KEY = '([^']+)'/)[1];
let dir;

function project(client = `// ensureSubscription\r\nconst VAPID_PUBLIC_KEY = '${OLD}';\r\n`) {
    dir = mkdtempSync(path.join(tmpdir(), 'push-key-'));
    for (const f of [CLIENT, SERVER]) mkdirSync(path.join(dir, path.dirname(f)), { recursive: true });
    writeFileSync(path.join(dir, CLIENT), client);
    writeFileSync(path.join(dir, SERVER), `const VAPID_PUBLIC_KEY = '${OLD}';\n`);
    return dir;
}
const read = (f) => readFileSync(path.join(dir, f), 'utf8');

afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); dir = null; });

describe('new-push-key', () => {
    it('makes pairs of the right size whose halves belong together', () => {
        for (let i = 0; i < 300; i++) {
            const { publicKey, privateKey } = makePair();
            expect(Buffer.from(publicKey, 'base64url')).toHaveLength(65);
            expect(Buffer.from(privateKey, 'base64url')).toHaveLength(32);
            expect(isKeyPair(publicKey, privateKey)).toBe(true);
        }
    });

    it('a preview changes nothing', () => {
        const save = vi.fn();
        expect(run({ apply: false, root: project(), save, log: () => {} })).toBe(0);
        expect(save).not.toHaveBeenCalled();
        expect(keyIn(read(CLIENT))).toBe(OLD);
    });

    it('saves the private half, writes the public half to both files, and never prints or writes the private one', () => {
        const save = vi.fn(() => true);
        const lines = [];
        expect(run({ apply: true, root: project(), save, log: (l) => lines.push(l) })).toBe(0);
        const privateKey = save.mock.calls[0][0];
        expect(keyIn(read(CLIENT))).toBe(keyIn(read(SERVER)));
        expect(isKeyPair(keyIn(read(CLIENT)), privateKey)).toBe(true);
        expect(lines.join('\n') + read(CLIENT) + read(SERVER)).not.toContain(privateKey);
        expect(read(CLIENT)).toMatch(/^\/\/ ensureSubscription\r\n.*\r\n$/); // Windows line endings kept
    });

    it('changes no file when the secret was not saved', () => {
        expect(run({ apply: true, root: project(), save: () => false, log: () => {} })).toBe(1);
        expect(keyIn(read(CLIENT))).toBe(OLD);
        expect(keyIn(read(SERVER))).toBe(OLD);
    });

    it('stops on a branch that can\'t renew old subscriptions', () => {
        const save = vi.fn();
        expect(run({ apply: true, root: project(`const VAPID_PUBLIC_KEY = '${OLD}';`), save, log: () => {} })).toBe(1);
        expect(save).not.toHaveBeenCalled();
    });

    it('works on the real files', () => {
        for (const f of [CLIENT, SERVER]) expect(keyIn(withPublicKey(readFileSync(f, 'utf8'), 'NEW'))).toBe('NEW');
        expect(() => withPublicKey('nothing here', 'NEW')).toThrow(/found 0/);
    });
});

describe('isKeyPair', () => {
    it('says no to halves of different pairs, and to nonsense', () => {
        expect(isKeyPair(makePair().publicKey, makePair().privateKey)).toBe(false);
        expect(isKeyPair(makePair().publicKey, '')).toBe(false);
        expect(isKeyPair(makePair().publicKey, undefined)).toBe(false);
    });

    it('a failed send logs the push service\'s status and reason', () => {
        expect(describePushError({ statusCode: 403, message: 'Received unexpected response code', body: '{"reason":"BadJwtToken"}\n' }))
            .toBe('403 | Received unexpected response code | {"reason":"BadJwtToken"}');
        expect(describePushError(new Error('offline'))).toBe('offline');
    });
});
