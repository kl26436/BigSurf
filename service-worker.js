// Big Surf Workout Tracker - Service Worker
// Provides basic offline functionality and faster loading

const CACHE_NAME = 'big-surf-v8.28-offline';
// Precache list (offline first launch) — its CSS mirrors styles/index.css @import
// order exactly; service-worker.test.js fails when they drift or a path is gone.
const STATIC_ASSETS = [
  '/index.html',
  '/styles/index.css',
  '/styles/fonts.css',
  '/styles/tokens.generated.css',
  '/styles/tokens.css',
  '/styles/reset.css',
  '/styles/components/cards.css',
  '/styles/components/buttons.css',
  '/styles/components/forms.css',
  '/styles/components/modals.css',
  '/styles/components/nav.css',
  '/styles/components/empty-states.css',
  '/styles/components/range-filter.css',
  '/styles/components/charts.css',
  '/styles/components/bodyweight.css',
  '/styles/components/segmented-control.css',
  '/styles/components/chips.css',
  '/styles/components/grouped-rows.css',
  '/styles/components/page-header.css',
  '/styles/components/fields.css',
  '/styles/components/completion-summary.css',
  '/styles/components/toast.css',
  '/styles/components/problem-report.css',
  '/styles/components/access.css',
  '/styles/components/shell-hud.css',
  '/styles/components/sheet.css',
  '/styles/components/library-tabs.css',
  '/styles/components/gym-card.css',
  '/styles/components/quick-add-sheet.css',
  '/styles/components/confirm-sheet.css',
  '/styles/components/quick-edit-sheet.css',
  '/styles/components/exercise-guide.css',
  '/styles/components/exercise-grid.css',
  '/styles/components/muscle-pictures.css',
  '/styles/components/first-use-tip.css',
  '/styles/pages/app-shell.css',
  '/styles/pages/active-workout-v2.css',
  '/styles/pages/templates.css',
  '/styles/pages/history.css',
  '/styles/pages/edit-history.css',
  '/styles/pages/dashboard-v2.css',
  '/styles/pages/detail-pages.css',
  '/styles/pages/home.css',
  '/styles/pages/progress.css',
  '/styles/pages/exercise-lib.css',
  '/styles/pages/equipment-library.css',
  '/styles/pages/locations.css',
  '/styles/pages/manual-workout.css',
  '/styles/pages/settings.css',
  '/styles/pages/plate-calculator.css',
  '/styles/pages/body-measurements.css',
  '/styles/pages/ai-coach.css',
  '/styles/pages/coach-panel.css',
  '/styles/pages/dexa.css',
  '/styles/pages/error-log.css',
  '/styles/pages/metric-detail.css',
  '/styles/pages/block.css',
  '/styles/pages/order-plan.css',
  '/styles/pages/plan-start.css',
  '/styles/pages/goals.css',
  '/styles/pages/report-card.css',
  '/styles/animations.css',
  '/styles/utilities.css',
  '/assets/brand/mark-256.png',
  '/assets/brand/lockup-stacked-600.png',
  '/assets/brand/web-192.png',
  '/assets/brand/badge-96.png',
  '/assets/fonts/barlow-400.woff2',
  '/assets/fonts/barlow-500.woff2',
  '/assets/fonts/barlow-600.woff2',
  '/assets/fonts/barlow-700.woff2',
  '/assets/fonts/barlow-condensed-800.woff2',
  '/js/main.js',
  '/js/core/app-initialization.js',
  '/js/core/utils/app-state.js',
  '/js/core/workout/workout-core.js',
  '/js/core/ui/ui-helpers.js',
  'https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0/css/all.min.css'
];

// Pages that aren't the app: each is its own file, <address>/index.html, which hosting
// serves before it falls back to the app. A new one only needs its address here.
const PLAIN_PAGES = ['/terms', '/privacy', '/health-data', '/support', '/welcome'];

// Install event - cache static assets
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      // One by one, not addAll: addAll rejects on a single 404, and skipWaiting
      // sat behind it — a precache entry for a deleted file (metric-card.css,
      // 10/27) would have parked every later worker in "waiting".
      .then((cache) => Promise.allSettled(STATIC_ASSETS.map((url) => cache.add(url))))
      .then((results) => {
        const failed = results.filter((r) => r.status === 'rejected').length;
        if (failed) console.error(`❌ Service Worker: ${failed} precache file(s) failed`);
      })
      .catch((error) => {
        console.error('❌ Service Worker: Installation failed', error);
      })
      .then(() => self.skipWaiting())
  );
});

// Activate event - clean up old caches
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((cacheNames) => {
        return Promise.all(
          cacheNames
            .filter((name) => name !== CACHE_NAME && !name.startsWith(SAVED) && name !== OPEN_NOW && name !== PICTURES)
            .map((name) => caches.delete(name))
        );
      })
      .then(() => {
        return self.clients.claim();
      })
  );
});

// Fetch strategy (offline support, launch blocker 11a):
//   • Firebase / Google API traffic (Firestore, Auth, Functions, the hosting
//     /__/ auth helper) is NOT intercepted. The Firestore SDK has its own
//     offline cache and needs real network errors to know it's offline — the
//     old handler answered failed API calls with a fake 200 JSON body.
//   • Versioned CDN files (Firebase SDK on gstatic, Font Awesome, Chart.js,
//     Leaflet) never change at a given URL → cache first. The old handler sent
//     the gstatic SDK modules down the "network first, fake JSON offline"
//     path, so the app couldn't boot without a connection.
//   • Our own JS and the page itself → the version saved on the phone when it
//     is the live one, or when the server doesn't answer (see "The whole
//     version" below); otherwise network first. Never a timeout per file: it
//     would serve some modules fresh and others from an old cache — version
//     skew, the exact breakage of the old 1-year cache (see CLAUDE.md
//     "Deployment"). The choice is made once per launch, for every file.
//   • Our CSS → network first too. It used to be cache first, so the first
//     launch after a deploy ran new JS against old CSS: a class renamed in
//     both (DS-4's .vol-chip → .vol-badge) rendered unstyled (10/26 log).
//   • Images → cache first, refreshed in the background. The exercises' pictures
//     → cache first, never asked for again (exercisePicture).
const PASSTHROUGH_HOSTS = [
  'firestore.googleapis.com',
  'firebaseinstallations.googleapis.com',
  'identitytoolkit.googleapis.com',
  'securetoken.googleapis.com',
  'cloudfunctions.net',
  'run.app',
  'firebaseio.com',
  'googleapis.com',
  'apis.google.com',
  'accounts.google.com',
];

const IMMUTABLE_CDN_HOSTS = [
  'www.gstatic.com',
  'cdnjs.cloudflare.com',
  'cdn.jsdelivr.net',
  'unpkg.com',
];

function hostMatches(hostname, list) {
  return list.some((h) => hostname === h || hostname.endsWith('.' + h));
}

const PICTURES = 'big-surf-exercise-pictures'; // stays when the app is updated
const MOST_PICTURES = 700; // about 250 exercises, two pictures each, and room for new ones

const isExercisePicture = (request, url) => request.destination === 'image'
  && url.hostname === 'firebasestorage.googleapis.com' && url.pathname.includes('/exercise-media%2F');

async function exercisePicture(url) {
  const cache = await caches.open(PICTURES).catch(() => null);
  const kept = await cache?.match(url);
  if (kept) return kept;
  const response = await fetch(url, { mode: 'cors', credentials: 'omit' });
  if (cache && response.ok) {
    const copy = response.clone();
    cache.put(url, copy).then(async () => {
      const all = await cache.keys(); // oldest first
      await Promise.all(all.slice(0, Math.max(0, all.length - MOST_PICTURES)).map((old) => cache.delete(old)));
    }).catch(() => {}); // the phone is full: the picture still shows
  }
  return response;
}

function putInCache(request, response) {
  // `request` may be a URL string (the shared '/index.html' key).
  if (!response || !(response.ok || response.type === 'opaque')) return;
  const copy = response.clone();
  caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)).catch(() => {});
}

async function cacheFirst(request) {
  const cached = await caches.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  putInCache(request, response);
  return response;
}

// cacheKey: where the copy lives — every navigation shares '/index.html'
// (it's a single-page app) instead of one entry per URL + query string.
// expectType: only a response of that content type is cached — a captive
// portal answering 200 with its login page must not become a cached module.
async function networkFirst(request, cacheKey = request, expectType = null) {
  try {
    const response = await fetch(request);
    const type = response.headers.get('content-type') || '';
    if (!expectType || type.includes(expectType)) putInCache(cacheKey, response);
    return response;
  } catch (error) {
    const cached = await caches.match(cacheKey);
    if (cached) return cached;
    throw error;
  }
}

// ---- The whole version on the phone ---------------------------------------
// The app is about 280 files. Taking each from the network first meant that a
// connection that goes nowhere (gym Wi-Fi, one bar) left the app on its
// loading screen for good, and that no signal worked only from the second
// visit (Dec 2026). So once a version is running, all of its files go into a
// cache of their own, named after the build. A launch asks one small question
// — which build is live? — and opens the saved one if that's it, or if there
// is no answer in time. A different answer loads the new version as before.
const SAVED = 'big-surf-build-';
const OPEN_NOW = 'big-surf-open-now';
const ANSWER_WAIT_MS = 3000;
const COMPLETE = '/__complete';

function within(ms, promise) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('No answer in time')), ms);
    promise.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
  });
}

/** The live build's stamp; throws offline, or on a login page answering for us. */
async function liveBuild() {
  const { builtAt } = await (await fetch('/version.json?open', { cache: 'no-store' })).json();
  if (!builtAt) throw new Error('No build stamp');
  return builtAt;
}

/** The newest build that is completely on the phone, as a cache name. */
async function savedBuild() {
  const names = (await caches.keys()).filter((n) => n.startsWith(SAVED)).sort().reverse();
  for (const name of names) {
    if (await (await caches.open(name)).match(COMPLETE)) return name;
  }
  return null;
}

// Which saved build the open app runs on (null: the network). Kept in a cache
// too, because the browser stops this worker whenever it's idle.
let openNow;
async function getOpenNow() {
  if (openNow === undefined) {
    const kept = await (await caches.open(OPEN_NOW)).match('/__open');
    const name = kept ? (await kept.json()).name : null;
    if (openNow === undefined) openNow = name;
  }
  return openNow;
}
async function setOpenNow(name) {
  openNow = name;
  await (await caches.open(OPEN_NOW)).put('/__open', new Response(JSON.stringify({ name })));
}

let openSavedUntil = 0; // a launch got stuck half way: don't ask again

async function openApp(request) {
  const saved = await savedBuild().catch(() => null);
  const fromPhone = async () => {
    await setOpenNow(saved);
    return (await caches.open(saved)).match('/index.html');
  };
  if (!saved) return networkFirst(request, '/index.html', 'text/html');
  if (Date.now() < openSavedUntil) return fromPhone();
  let live = null;
  try { live = await within(ANSWER_WAIT_MS, liveBuild()); } catch { /* no signal */ }
  if (!live || saved === SAVED + live) return fromPhone();
  try {
    const page = await within(ANSWER_WAIT_MS, fetch(request));
    if (!page.ok) return fromPhone();
    await setOpenNow(null);
    putInCache('/index.html', page);
    return page;
  } catch {
    return fromPhone();
  }
}

/** A file of the build that's open, or null when that build isn't on the phone. */
async function fromOpenBuild(request) {
  try {
    const name = await getOpenNow();
    if (!name || !(await caches.has(name))) return null;
    return (await (await caches.open(name)).match(request, { ignoreVary: true })) || null;
  } catch {
    return null;
  }
}

let keeping = null;
/** Put every file of the live build on the phone. Carries on where it stopped. */
function keepThisVersion() {
  keeping = keeping || keepNow().catch(() => false).finally(() => { keeping = null; });
  return keeping;
}
async function keepNow() {
  const live = await liveBuild();
  const name = SAVED + live;
  const cache = await caches.open(name);
  if (await cache.match(COMPLETE)) return true;
  const list = await (await fetch('/app-files.json', { cache: 'no-store' })).json();
  if (list.builtAt !== live) return false; // a deploy is under way
  const todo = [...list.files, '/version.json'];
  const one = async (url) => {
    if (await cache.match(url)) return;
    const local = url.startsWith('/');
    const response = await fetch(url, local ? { cache: 'no-cache' } : { mode: 'cors' });
    const type = response.headers.get('content-type') || '';
    // A missing file answers with index.html, and so does a login page.
    if (!response.ok || (url !== '/index.html' && type.includes('text/html'))) throw new Error(`Not a file: ${url}`);
    await cache.put(url, response);
  };
  await Promise.all(Array.from({ length: 6 }, async () => { while (todo.length) await one(todo.shift()); }));
  if ((await liveBuild()) !== live) { await caches.delete(name); return false; }
  await cache.put(COMPLETE, new Response('1'));
  const inUse = await getOpenNow();
  const old = (await caches.keys()).filter((n) => n.startsWith(SAVED) && n !== name && n !== inUse);
  await Promise.all(old.map((n) => caches.delete(n)));
  return true;
}

// Fetch event - serve from cache when offline
self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  const sameOrigin = url.origin === self.location.origin;

  // The exercises' pictures live in Firebase Storage, each file under a name that
  // never gets other content. Kept here, they show without a signal (Kevin, Dec
  // 29, 2026). Pictures only: a phone asks for a clip in pieces.
  if (isExercisePicture(request, url)) {
    event.respondWith(exercisePicture(request.url));
    return;
  }

  // APIs and the Firebase auth helper go straight to the network.
  if (hostMatches(url.hostname, PASSTHROUGH_HOSTS)) return;
  if (sameOrigin && url.pathname.startsWith('/__/')) return;

  if (!sameOrigin) {
    if (hostMatches(url.hostname, IMMUTABLE_CDN_HOSTS)) {
      event.respondWith(fromOpenBuild(request).then((hit) => hit || cacheFirst(request)));
    }
    return; // anything else cross-origin: browser default
  }

  // Not the app: saving one as the shell would open the terms instead of the app.
  if (PLAIN_PAGES.includes(url.pathname.replace(/\/$/, ''))) return;

  // The app shell: any navigation is the single-page app's index.html.
  if (request.mode === 'navigate') {
    event.respondWith(openApp(request));
    return;
  }

  // Which build is live (app-update.js). The check must never be answered from
  // the cache; the copy read at launch may be, offline, beside the cached code.
  if (url.pathname === '/version.json') {
    if (!url.search) event.respondWith(fromOpenBuild(request).then((hit) => hit || networkFirst(request, request, 'json')));
    return;
  }

  // Our modules and styles: network first (fresh code), cache when offline.
  // Same strategy for both so JS and CSS from different deploys never meet.
  if (url.pathname.endsWith('.js')) {
    event.respondWith(fromOpenBuild(request).then((hit) => hit || networkFirst(request, request, 'javascript')));
    return;
  }
  if (url.pathname.endsWith('.css')) {
    event.respondWith(fromOpenBuild(request).then((hit) => hit || networkFirst(request, request, 'text/css')));
    return;
  }

  // Cache first for images and other static files, refreshed in the background.
  event.respondWith(
    caches.match(request).then((cachedResponse) => {
      const network = fetch(request).then((networkResponse) => {
        putInCache(request, networkResponse);
        return networkResponse;
      });
      if (cachedResponse) {
        network.catch(() => {}); // background refresh; offline is fine
        return cachedResponse;
      }
      return network;
    })
  );
});

// Handle messages from the app
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }

  if (event.data && event.data.type === 'KEEP_THIS_VERSION') event.waitUntil(keepThisVersion());

  if (event.data && event.data.type === 'OPEN_SAVED_VERSION') {
    event.waitUntil(savedBuild().then((saved) => {
      if (!saved) return;
      openSavedUntil = Date.now() + 60000;
      event.source.postMessage({ type: 'SAVED_VERSION_READY' });
    }));
  }

  // Schedule a notification after a delay (for rest timer)
  if (event.data && event.data.type === 'SCHEDULE_NOTIFICATION') {
    const { title, body, delay, tag, silent } = event.data;

    setTimeout(() => {
      self.registration.showNotification(title, {
        body: body,
        icon: '/assets/brand/web-192.png',
        badge: '/assets/brand/badge-96.png',
        vibrate: [200, 100, 200],
        tag: tag || 'rest-timer',
        requireInteraction: false,
        silent: silent !== undefined ? silent : false
      });
    }, delay);
  }
});

// Push notification event - handle background push notifications
self.addEventListener('push', (event) => {

  let data = { title: 'Big Surf Fit', body: 'Notification', icon: '/assets/brand/web-192.png' };

  if (event.data) {
    try {
      data = event.data.json();
    } catch (e) {
      data.body = event.data.text();
    }
  }

  const options = {
    body: data.body,
    icon: data.icon || '/assets/brand/web-192.png',
    badge: '/assets/brand/badge-96.png',
    vibrate: [200, 100, 200],
    tag: data.tag || 'bigsurf-notification',
    requireInteraction: data.requireInteraction || false,
    silent: data.silent !== undefined ? data.silent : false,
    data: data.data || {}
  };

  event.waitUntil(
    self.registration.showNotification(data.title, options)
  );
});

// Notification click event - open or focus the app at the notification's
// target (data.url set by the sender, e.g. the weekly review deep link)
self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const targetUrl = (event.notification.data && event.notification.data.url) || '/';

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true })
      .then((clientList) => {
        // If app is already open, focus it and let the page route itself
        for (let client of clientList) {
          if (client.url.includes(self.location.origin) && 'focus' in client) {
            client.postMessage({ type: 'notification-click', url: targetUrl });
            return client.focus();
          }
        }
        // Otherwise, open a new window at the deep link
        if (clients.openWindow) {
          return clients.openWindow(targetUrl);
        }
      })
  );
});
