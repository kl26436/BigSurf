// The notifications (Web Push) key: does the private half in Secret Manager
// belong to the public half in the code? Push services answer a mismatch with a
// bare 400 or 403, so without this the log never says what is wrong. It happens
// when functions are deployed from a branch older than the last key change.

const { createECDH } = require('node:crypto');

/** Is `privateKey` the private half of `publicKey`? Both base64url. */
function isKeyPair(publicKey, privateKey) {
    try {
        const ecdh = createECDH('prime256v1');
        ecdh.setPrivateKey(Buffer.from(privateKey, 'base64url'));
        return ecdh.getPublicKey().toString('base64url') === publicKey;
    } catch {
        return false;
    }
}

/** One log line for a failed send: the push service's status and reason. */
function describePushError(error) {
    return [error?.statusCode, error?.message, String(error?.body || '').trim().slice(0, 200)]
        .filter(Boolean).join(' | ');
}

module.exports = { isKeyPair, describePushError };
