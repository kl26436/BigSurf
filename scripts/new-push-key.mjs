// Replaces the notifications (Web Push) key. Makes a new pair, hands the private
// half straight to Secret Manager through the Firebase CLI's standard input, and
// writes the public half into the two files that need it. The private half is
// never printed, never written to disk and never on a command line.
//
//   node scripts/new-push-key.mjs            says what it would do
//   node scripts/new-push-key.mjs --apply    does it
//
// Nothing changes for anyone until the functions and hosting are deployed. See
// "Notifications" in CLAUDE.md for why every later branch needs the new key.
import { createECDH } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const CLIENT = 'js/core/utils/push-notification-manager.js';
export const SERVER = 'functions/index.js';
const KEY_LINE = /(const VAPID_PUBLIC_KEY = ')([^']+)(')/;

/** A new P-256 pair in the form web-push uses (base64url, 65 and 32 bytes). */
export function makePair() {
    const ecdh = createECDH('prime256v1');
    ecdh.generateKeys();
    // The private half can come back short when it starts with a zero byte.
    const priv = ecdh.getPrivateKey();
    const padded = Buffer.concat([Buffer.alloc(32 - priv.length), priv]);
    return { publicKey: ecdh.getPublicKey().toString('base64url'), privateKey: padded.toString('base64url') };
}

/** `text` with its public key replaced; throws unless there is exactly one. */
export function withPublicKey(text, publicKey) {
    const found = text.match(new RegExp(KEY_LINE, 'g')) || [];
    if (found.length !== 1) throw new Error(`expected one VAPID_PUBLIC_KEY line, found ${found.length}`);
    return text.replace(KEY_LINE, `$1${publicKey}$3`);
}

/** Sends the private key to the Firebase CLI on standard input. True if it was saved. */
function saveSecret(privateKey) {
    const r = spawnSync('firebase functions:secrets:set VAPID_PRIVATE_KEY --data-file - --project workout-tracker-b94b6', {
        cwd: ROOT, shell: true, input: privateKey, stdio: ['pipe', 'inherit', 'inherit'],
    });
    return r.status === 0;
}

/** @returns {number} exit code */
export function run({ apply, root = ROOT, save = saveSecret, log = console.log }) {
    const files = [CLIENT, SERVER].map((f) => ({ f, full: path.join(root, f), text: readFileSync(path.join(root, f), 'utf8') }));
    if (!files[0].text.includes('ensureSubscription')) {
        log('STOPPED: this branch can\'t renew phones on the old key. Switch to main and try again.');
        return 1;
    }
    const pair = makePair();
    const next = files.map((x) => ({ ...x, text: withPublicKey(x.text, pair.publicKey) }));

    if (!apply) {
        log('PREVIEW. With --apply this will:');
        log('  1. make a new pair of keys');
        log('  2. save the private one as the secret VAPID_PRIVATE_KEY');
        log(`  3. write the public one into ${CLIENT} and ${SERVER}`);
        log('Nothing was changed.');
        return 0;
    }
    if (!save(pair.privateKey)) {
        log('STOPPED: the secret wasn\'t saved, so no file was changed. Run "firebase login" and try again.');
        return 1;
    }
    for (const x of next) writeFileSync(x.full, x.text);
    log(`DONE. New public key ${pair.publicKey.slice(0, 12)}… is in both files, and its private half is in Secret Manager.`);
    log('Next: commit the two files, then deploy.');
    return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    process.exitCode = run({ apply: process.argv.includes('--apply') });
}
