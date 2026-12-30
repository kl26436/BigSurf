// Taking a photo of a machine: opens the camera and draws it again, small, without the place and time a phone writes in the file - core/ui/machine-photo.js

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

/** Opens the camera. Call it from the tap. @param {(photo: {thumb: string, full: string}|null) => void} done - null: it couldn't be read */
export function takePhoto(done) {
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
        done(await shrinkPhoto(file).catch((error) => { console.error('❌ Reading a photo failed:', error); return null; }));
    };
    document.body.appendChild(input);
    input.click();
}
