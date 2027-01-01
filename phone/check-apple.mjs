// Asks Apple whether the app this build is for exists there, before a Mac spends ten
// minutes on it: without it the upload only says "Error Downloading App Information".
//
//   APP_ID=fit.bigsurf.app.test KEY=… KEY_ID=… ISSUER=… node phone/check-apple.mjs
import { createPrivateKey, sign } from 'node:crypto';

const { APP_ID, KEY, KEY_ID, ISSUER } = process.env;
const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const now = Math.floor(Date.now() / 1000);
const text = `${part({ alg: 'ES256', kid: KEY_ID, typ: 'JWT' })}.${part({ iss: ISSUER, iat: now, exp: now + 600, aud: 'appstoreconnect-v1' })}`;
const pass = `${text}.${sign('sha256', Buffer.from(text), { key: createPrivateKey(KEY), dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;

const ask = async (path) => {
    const res = await fetch(`https://api.appstoreconnect.apple.com/v1/${path}`, { headers: { Authorization: `Bearer ${pass}` } });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Apple says ${res.status}: ${(body.errors || []).map((e) => e.detail || e.title).join(' ')}`);
    return body;
};

// Apple's filters also find ids that only start the same.
const ids = await ask(`bundleIds?filter[identifier]=${APP_ID}&include=bundleIdCapabilities&limit=200`);
const caps = new Map((ids.included || []).map((c) => [c.id, c.attributes?.capabilityType]));
let missing = 0;
for (const id of [APP_ID, `${APP_ID}.rest`]) {
    const found = (ids.data || []).find((d) => d.attributes.identifier === id)
        || (await ask(`bundleIds?filter[identifier]=${id}&limit=200`)).data.find((d) => d.attributes.identifier === id);
    const has = (found?.relationships?.bundleIdCapabilities?.data || []).map((c) => caps.get(c.id)).filter(Boolean);
    console.log(found ? `✔ Identifier ${id}${has.length ? ` (${has.join(', ')})` : ''}` : `✘ No identifier ${id} at Apple`);
    if (!found) missing++;
}
const app = (await ask(`apps?filter[bundleId]=${APP_ID}&limit=200`)).data.find((a) => a.attributes.bundleId === APP_ID);
console.log(app ? `✔ App "${app.attributes.name}" in App Store Connect` : `✘ No app with ${APP_ID} in App Store Connect (Apps, +, New App)`);
if (!app) {
    const ours = (await ask('apps?limit=200')).data.filter((a) => a.attributes.bundleId.startsWith('fit.bigsurf'));
    console.log(`  Apps there: ${ours.map((a) => `"${a.attributes.name}" with ${a.attributes.bundleId}`).join(', ') || 'none'}`);
}
if (!app || missing) process.exit(1);
