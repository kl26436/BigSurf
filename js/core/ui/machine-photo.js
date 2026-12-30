// Taking a photo of a machine: opens the camera and draws it again, small, without the place and time a phone writes in the file. One that others will see is only shared once somebody says there's nobody in it - core/ui/machine-photo.js

import { closeSheet, openSheet } from './sheet.js';
import { escapeAttr } from './ui-helpers.js';

const ASK = 'photo-people-sheet';
const SMALL = 112;
const LARGE = 900;
const MOST = { thumb: 9 * 1024, full: 150 * 1024 }; // characters; the server takes a little more (functions/gym-photos.js)

/** The middle of the picture, square, or all of it when `side` is the longest side. Only pixels are copied. */
function draw(bitmap, side, square) {
    const canvas = document.createElement('canvas');
    if (square) {
        const from = Math.min(bitmap.width, bitmap.height);
        canvas.width = side;
        canvas.height = side;
        canvas.getContext('2d').drawImage(bitmap, (bitmap.width - from) / 2, (bitmap.height - from) / 2, from, from, 0, 0, side, side);
    } else {
        const scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
        canvas.width = Math.round(bitmap.width * scale);
        canvas.height = Math.round(bitmap.height * scale);
        canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    }
    return canvas;
}

function fit(canvas, most) {
    for (const quality of [0.8, 0.65, 0.5, 0.35, 0.2]) {
        const url = canvas.toDataURL('image/jpeg', quality);
        if (url.length <= most) return url;
    }
    return null;
}

/** @returns {Promise<{thumb: string, full: string}>} */
export async function shrinkPhoto(file) {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    try {
        const thumb = fit(draw(bitmap, SMALL, true), MOST.thumb);
        const full = fit(draw(bitmap, LARGE), MOST.full) || fit(draw(bitmap, LARGE * 0.6), MOST.full);
        if (!thumb || !full) throw new Error('Photo too large');
        return { thumb, full };
    } finally {
        bitmap.close?.();
    }
}

let answer = null; // while the question is open: what to do with "nobody", "me" or "again"

/** "Is anyone in it?" Any way out but "Nobody's in it" keeps the photo theirs. */
function askWhoIsInIt(photo, gymName, done, again) {
    let said = 'me';
    answer = (what) => {
        said = what;
        closeSheet(ASK, { immediate: what === 'again' });
        // The camera only opens from the tap itself.
        if (what === 'again') again();
    };
    openSheet({
        id: ASK,
        title: 'Is anyone in it?',
        subtitle: `People at ${gymName} will see this photo`,
        bodyHTML: `<img class="machine-shot" src="${escapeAttr(photo.full)}" alt="The photo you took">
            <p class="field-helper">Look at the background and the mirrors too. If you can see a person, take it again or keep it to yourself.</p>
            <p class="field-helper">Shared, it goes on the gym's list and stays there, without your name.</p>
            <button type="button" class="btn btn-secondary btn-block" onclick="answerPhotoPeople('again')">Take it again</button>
            <button type="button" class="btn-text find-more" onclick="answerPhotoPeople('me')">Keep it just for me</button>`,
        actions: [{ label: "Nobody's in it, share it", onClick: "answerPhotoPeople('nobody')", primary: true }],
        onClose: () => {
            answer = null;
            if (said !== 'again') done({ ...photo, nobody: said === 'nobody' });
        },
    });
}
export const answerPhotoPeople = (what) => answer?.(what);

/**
 * Opens the camera. Call it from the tap.
 * @param {(photo: {thumb: string, full: string, nobody?: boolean}|null) => void} done - null: it couldn't be read · nobody: they said there's no one in it
 * @param {{gymName?: string}} [o] - the shared gym whose people would see it: then it asks first
 */
export function takePhoto(done, { gymName = '' } = {}) {
    // A new field each time: iOS doesn't say so when the same file is picked twice.
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.setAttribute('capture', 'environment');
    input.className = 'hidden';
    input.onchange = async () => {
        const file = input.files?.[0];
        input.remove();
        if (!file) return;
        const photo = await shrinkPhoto(file).catch((error) => { console.error('❌ Reading a photo failed:', error); return null; });
        if (photo && gymName) askWhoIsInIt(photo, gymName, done, () => takePhoto(done, { gymName }));
        else done(photo);
    };
    document.body.appendChild(input);
    input.click();
}

if (typeof window !== 'undefined') window.answerPhotoPeople = answerPhotoPeople;
