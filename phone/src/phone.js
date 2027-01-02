// What the iPhone app can do that a web page can't, as one object: window.phoneApp.
// The web code asks for it through js/core/utils/phone-app.js and gets null in a
// browser, so nothing in js/ knows about Capacitor. build-web.mjs bundles this file.

import { registerPlugin } from '@capacitor/core';
import { FirebaseAuthentication } from '@capacitor-firebase/authentication';
import { FirebaseMessaging } from '@capacitor-firebase/messaging';
import { Browser } from '@capacitor/browser';
import { Filesystem, Directory, Encoding } from '@capacitor/filesystem';
import { Geolocation } from '@capacitor/geolocation';
import { Haptics, ImpactStyle, NotificationType } from '@capacitor/haptics';
import { LocalNotifications } from '@capacitor/local-notifications';
import { Share } from '@capacitor/share';

const Surf = registerPlugin('Surf'); // ios/App/App/SurfPlugin.swift
const Health = registerPlugin('Health'); // ios/App/App/HealthPlugin.swift
const REST = 1; // one rest alert at a time; RestCard.swift moves it by this id
const REST_LATE = 2; // the second one, when a rest runs long; RestCard.swift moves and drops it too
const WAY_OVER_SEC = 120; // the same number is in RestCard.swift
const REST_OVER = 'Rest is over';
const STILL_RESTING = 'Still resting?';

/** What a location error looks like in a browser: 1 refused, 2 can't tell, 3 too slow. */
const placeError = (e) => {
    const code = /denied|permission|0003|0007|0008/i.test(`${e?.code} ${e?.message}`) ? 1 : /time|0010/i.test(`${e?.code} ${e?.message}`) ? 3 : 2;
    return Object.assign(new Error(e?.message || 'No position'), { code });
};

let alerts = 'prompt'; // 'granted' | 'denied' | 'prompt', kept so a screen can ask without waiting
const alertState = async () => {
    const { display } = await LocalNotifications.checkPermissions();
    alerts = display === 'granted' || display === 'denied' ? display : 'prompt';
    return alerts;
};
alertState().catch(() => {});

window.phoneApp = {
    /** @param {'google'|'apple'} how */
    async signIn(how) {
        const { credential, user } = how === 'apple'
            ? await FirebaseAuthentication.signInWithApple({ scopes: ['email', 'name'] })
            : await FirebaseAuthentication.signInWithGoogle();
        return { idToken: credential?.idToken, accessToken: credential?.accessToken, nonce: credential?.nonce, code: credential?.authorizationCode, name: user?.displayName || '' };
    },
    /** So the next person picks an account instead of getting the last one. */
    signOut: () => FirebaseAuthentication.signOut(),

    alerts: () => alerts,
    checkAlerts: alertState,
    async askForAlerts() {
        await LocalNotifications.requestPermissions();
        return alertState();
    },
    /** The end of a rest with the app open: heard in silent mode too, and music only goes quieter for it. */
    chime: () => Surf.chime(),
    /**
     * The rest alert comes from the phone itself: on time, and without signal. Its sound is for a
     * locked phone or another app: with Big Surf open, chime() does it (presentationOptions in
     * capacitor.config.json leaves it out). Without `sound` the plugin sends a silent alert.
     */
    async restAlert(seconds, body, sound = true, lateBody = '') {
        const alert = (id, title, text, after) => ({ id, title, body: text, ...(sound ? { sound: 'rest-chime.wav' } : {}), schedule: { at: new Date(Date.now() + after * 1000) } });
        if (!lateBody) await LocalNotifications.cancel({ notifications: [{ id: REST_LATE }] });
        await LocalNotifications.schedule({
            notifications: [alert(REST, REST_OVER, body, seconds), ...(lateBody ? [alert(REST_LATE, STILL_RESTING, lateBody, seconds + WAY_OVER_SEC)] : [])],
        });
    },
    cancelRestAlert: () => LocalNotifications.cancel({ notifications: [{ id: REST }, { id: REST_LATE }] }),
    /**
     * The rest on the lock screen and in the Dynamic Island. A second call changes the card that's there.
     * @param {{ exercise: string, detail: string, startsAt: number, endsAt: number, alertBody: string, alertSound: boolean, lateBody: string }} rest
     */
    showRest: (rest) => Surf.showRest({ ...rest, alertTitle: REST_OVER, lateTitle: STILL_RESTING }),
    endRest: () => Surf.endRest(),
    /** The countdown ended: takes the card away, unless the phone is locked or in another app. */
    restOver: () => Surf.restOver(),
    /** +30s or Skip on the card: ask takeRestChange what. */
    onRestChange: (fn) => Surf.addListener('restChange', () => fn()),
    /** {skipped: true} | {startsAt, endsAt} | {}. The card has already moved or dropped the alert itself. */
    takeRestChange: () => Surf.takeRestChange(),
    /** This phone's address for messages from the server. */
    messageToken: async () => (await FirebaseMessaging.getToken()).token,
    onNewToken: (fn) => FirebaseMessaging.addListener('tokenReceived', ({ token }) => fn(token)),
    dropToken: () => FirebaseMessaging.deleteToken(),
    onAlertTap: (fn) => FirebaseMessaging.addListener('notificationActionPerformed', ({ notification }) => fn(String(notification?.data?.url || ''))),

    async position(options) {
        try {
            return await Geolocation.getCurrentPosition(options);
        } catch (e) {
            throw placeError(e);
        }
    },

    buzz(type) {
        const done = { success: NotificationType.Success, complete: NotificationType.Success, pr: NotificationType.Success, warning: NotificationType.Warning, countdown: NotificationType.Warning }[type];
        return done ? Haptics.notification({ type: done }) : Haptics.impact({ style: ImpactStyle.Light });
    },

    /** Save or send a file: the phone's own share sheet. */
    async shareFile(name, text) {
        const { uri } = await Filesystem.writeFile({ path: name, data: text, directory: Directory.Cache, encoding: Encoding.UTF8 });
        try {
            await Share.share({ files: [uri] });
        } catch (e) {
            if (!/cancel/i.test(e?.message || '')) throw e;
        } finally {
            await Filesystem.deleteFile({ path: name, directory: Directory.Cache }).catch(() => {});
        }
    },

    /** Someone else's sign-in page (Withings), in the phone's own sheet. Gives the address it ended on, or null. */
    signInPage: async (url) => (await Surf.signInPage({ url, scheme: 'fitbigsurf' })).url || null,

    /** Someone else's web page, in Safari's own sheet over the app. "Done" comes back to where they were. */
    openPage: (url) => Browser.open({ url }),

    /** 'adult' (18 and up) | 'teen' (16, 17) | 'under' | 'unknown': what Apple says, if they share it. */
    age: async () => (await Surf.age()).age,

    /** Apple Health, for js/core/workout/health-link.js. Every time is in milliseconds. Apple's own page comes up only from ask(). */
    health: {
        /** {available, write: 'ask' | 'on' | 'off', more: Apple has something new to ask}. Apple doesn't say when reading was refused. */
        state: () => Health.state(),
        ask: () => Health.ask(),
        /** {bpm, at}, the newest reading, or {} when there was none in the last five minutes. */
        heart: () => Health.heart(),
        /** The workout while it's going. {live: false} before iOS 26. */
        start: (workout) => Health.start(workout),
        reattach: (workout) => Health.reattach(workout),
        discard: () => Health.discard(),
        /** {saved: true} or {other: true}: another app already has this workout. */
        finish: (workout) => Health.finish(workout),
        save: (workout) => Health.save(workout),
        remove: (workout) => Health.remove(workout),
        /** {workouts: [{id, version, startsAt, endsAt}]}: the ones we saved for this account. */
        saved: (which) => Health.saved(which),
        covered: (time) => Health.covered(time),
        /** {workouts: [{id, kind, startsAt, endsAt, minutes, from, watch, meters?, average?, calories?}]}: what other apps saved. */
        cardio: (time) => Health.cardio(time),
        /** {average, highest, calories}, each only when it was measured. With `id`, the calories of that saved workout. */
        numbers: (time) => Health.numbers(time),
        /** {samples: [{id, at, kg, from}], gone: [id], anchor}: what changed since the kept anchor. */
        weighIns: (who) => Health.weighIns(who),
        keepAnchor: (anchor) => Health.keepAnchor(anchor),
    },
};
