// Form video helpers — core/workout/form-video.js
//
// What a form-video link is and how to play it, and which link an exercise on
// a machine should use. The active workout's viewer and cog menu use both.

import { AppState } from '../utils/app-state.js';
import { phoneApp, WEBSITE } from '../utils/phone-app.js';
import { escapeAttr, escapeHtml } from '../ui/ui-helpers.js';

/** The site a link belongs to, as the user knows it. */
const SITE_NAMES = {
    'youtube.com': 'YouTube', 'youtu.be': 'YouTube', 'youtube-nocookie.com': 'YouTube',
    'vimeo.com': 'Vimeo', 'instagram.com': 'Instagram', 'tiktok.com': 'TikTok',
    'fast.wistia.net': 'Wistia', // Precor's own how-to videos
};

/**
 * How the app can play a link. The one place that knows about video sites, so
 * every video slot plays the same things:
 *   embed: the site's own player in a frame (YouTube, Vimeo, Instagram, TikTok, Wistia)
 *   file:  a video file (mp4, webm, mov, m4v)
 *   image: an animation or picture (gif, webp, png, jpg)
 *   link:  a page that can only be opened outside the app
 * `tall` marks upright video. null = not a web link.
 *
 * @param {string} url - what the user pasted
 * @returns {{kind: 'embed'|'file'|'image'|'link', src: string, tall: boolean, site: string, link: string}|null}
 */
export function videoSource(url) {
    const typed = String(url || '').trim();
    let u;
    try {
        u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(typed) ? typed : `https://${typed}`);
    } catch {
        return null;
    }
    if (!/^https?:$/.test(u.protocol) || !u.hostname.includes('.')) return null;
    u.protocol = 'https:'; // the app is on https, which blocks plain http video

    const host = u.hostname.replace(/^(www|m|player|vm|vt)\./, '');
    const site = SITE_NAMES[host] || host;
    const as = (kind, src = u.href, tall = false) => ({ kind, src, tall, site, link: u.href });
    const path = u.pathname;

    if (site === 'YouTube') {
        const id = host === 'youtu.be' ? path.slice(1) : u.searchParams.get('v') || path.match(/^\/(?:embed|shorts|live)\/([^/]+)/)?.[1];
        // Ids are 11 long; the exercise library has a few saved with a stray 12th.
        if (/^[\w-]{11,12}$/.test(id || '')) return as('embed', `https://www.youtube.com/embed/${id.slice(0, 11)}`, path.startsWith('/shorts/'));
    } else if (site === 'Vimeo') {
        // An unlisted video carries a key, in the path or as ?h=
        const m = path.match(/\/(\d{6,})(?:\/(\w+))?\/?$/);
        const key = m?.[2] || u.searchParams.get('h');
        if (m) return as('embed', `https://player.vimeo.com/video/${m[1]}${key ? `?h=${encodeURIComponent(key)}` : ''}`);
    } else if (site === 'Instagram') {
        // /share/reel/<code> is a redirect with a code of its own, not the reel's
        const m = path.match(/^\/(?!share\/)(?:[\w.]+\/)?(reels?|p|tv)\/([\w-]+)/);
        if (m) return as('embed', `https://www.instagram.com/${m[1].replace('reels', 'reel')}/${m[2]}/embed/`, true);
    } else if (site === 'TikTok') {
        const id = path.match(/\/video\/(\d+)/)?.[1];
        if (id) return as('embed', `https://www.tiktok.com/player/v1/${id}`, true);
    } else if (site === 'Wistia') {
        const id = path.match(/^\/embed\/iframe\/(\w+)\/?$/)?.[1];
        if (id) return as('embed', `https://fast.wistia.net/embed/iframe/${id}`);
    }

    if (/\.(mp4|webm|mov|m4v)$/i.test(path)) return as('file');
    if (/\.(gif|webp|png|jpe?g)$/i.test(path)) return as('image');
    return as('link');
}

/**
 * The player for a link, ready to drop into a page or sheet, with a way to open
 * the original underneath: a site can refuse to play inside another app, and a
 * frame can't tell us when it has. '' when there is nothing to show.
 */
export function videoPlayerHtml(url, title) {
    const v = videoSource(url);
    if (!v) return '';
    // In the iPhone app a player needs a page of ours around it (clip/index.html).
    const src = escapeAttr(v.kind === 'embed' && phoneApp() ? `${WEBSITE}/clip/?v=${encodeURIComponent(v.src)}` : v.src);
    const name = escapeAttr(title || 'Form video');
    const player = {
        embed: () => `<iframe src="${src}" title="${name}"
                        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture"
                        allowfullscreen></iframe>`,
        file: () => `<video src="${src}" aria-label="${name}" controls playsinline preload="metadata"></video>`,
        image: () => `<img src="${src}" alt="${name}">`,
        link: () => '<p class="aw-form-video__note">This page can\'t play inside the app.</p>',
    }[v.kind]();
    return `
        <div class="aw-form-video__frame aw-form-video__frame--${v.tall ? 'tall' : v.kind}">${player}</div>
        <a class="aw-form-video__open" href="${escapeAttr(v.link)}" target="_blank" rel="noopener noreferrer">
            Open on ${escapeHtml(v.site)} <i class="fas fa-arrow-up-right-from-square" aria-hidden="true"></i>
        </a>
    `;
}

/**
 * Pure: the footage saved on a machine, one entry per link, with the exercises
 * each one shows. An empty `shows` is a general video of the machine.
 *
 * @param {Object|null} equipment - an equipment doc
 * @returns {Array<{url: string, shows: string[]}>}
 */
export function machineVideos(equipment) {
    const byUrl = new Map();
    const add = (url, exercise) => {
        const link = typeof url === 'string' ? url.trim() : '';
        if (!link) return;
        if (!byUrl.has(link)) byUrl.set(link, { url: link, shows: [] });
        if (exercise) byUrl.get(link).shows.push(exercise);
    };
    add(equipment?.video, null);
    Object.keys(equipment?.exerciseVideos || {}).sort().forEach(ex => add(equipment.exerciseVideos[ex], ex));
    return [...byUrl.values()];
}

// Types where one doc is one physical machine, so its footage for one exercise
// is worth seeing for another. A barbell or cable video is about the lift.
const ONE_MACHINE_TYPES = ['Plate-Loaded', 'Selectorized', 'Machine'];

/**
 * Pure: the machine's own footage to show for an exercise: that exercise's, else
 * a general one, else the only one it has (`shows` then names another exercise).
 * Never the exercise library's default, which can be a different machine.
 *
 * @returns {{url: string, shows: string[]}|null}
 */
export function machineVideoFor(equipment, exerciseName) {
    const videos = machineVideos(equipment);
    const exact = videos.find(v => v.shows.includes(exerciseName));
    if (exact) return exact;
    const general = videos.find(v => v.url === equipment?.video?.trim?.());
    if (general) return general;
    return videos.length === 1 && ONE_MACHINE_TYPES.includes(equipment.equipmentType) ? videos[0] : null;
}

/** The machine a lift was logged on: by id, else by name when only one has it. */
function findMachine(list, name, id) {
    const byId = id && list.find(eq => eq.id === id);
    if (byId) return byId;
    const named = name ? list.filter(eq => eq.name === name) : [];
    return named.length === 1 ? named[0] : null;
}

/**
 * The form video for an exercise on a machine: the machine's own footage
 * (source 'equipment'), else the exercise library's default (source
 * 'exercise'), which is a general example and may show another machine.
 *
 * @param {string} exerciseName
 * @param {string|null} equipmentName
 * @param {string|null} [equipmentId]
 * @returns {Promise<{url: string|null, source: 'equipment'|'exercise'|null, shows: string[]}>}
 */
export async function resolveFormVideo(exerciseName, equipmentName, equipmentId = null) {
    if (equipmentName || equipmentId) {
        try {
            // The workout already holds the machine list. Asking the server again
            // made picking a machine wait up to 10 s on gym signal (Dec 2026).
            let all = AppState._cachedEquipment;
            if (!all?.length) {
                const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
                all = await new FirebaseWorkoutManager(AppState).getUserEquipment();
            }
            const own = machineVideoFor(findMachine(all, equipmentName, equipmentId), exerciseName);
            if (own) return { url: own.url, source: 'equipment', shows: own.shows };
        } catch (error) {
            console.error('❌ Error resolving equipment video:', error);
        }
    }
    const exerciseDef = (AppState.exerciseDatabase || []).find(ex => (ex.name || ex.machine) === exerciseName);
    if (exerciseDef?.video) return { url: exerciseDef.video, source: 'exercise', shows: [] };
    return { url: null, source: null, shows: [] };
}
