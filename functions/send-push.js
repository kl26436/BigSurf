// Sending a notification — functions/send-push.js
//
// Server-only (not mirrored). The one way out: whatever a saved record says,
// the server only ever writes to a browser's own push service.

const { okSubscription } = require('./rest-alert-check');

/** @param {{sendNotification: Function}} webpush */
const pushSender = (webpush) => async (subscription, payload) => {
    if (!okSubscription(subscription)) throw new Error('Not a push service, so nothing was sent');
    return webpush.sendNotification(subscription, payload);
};

module.exports = { pushSender };
