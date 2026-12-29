// The map's pictures, from OpenStreetMap. It wants to know which app is asking, and
// the iPhone app's page can't say so by itself, so there the phone fetches them.

import { phoneApp } from '../utils/phone-app.js';

const TILES = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';

export function mapTiles(L, options = {}) {
    const layer = L.tileLayer(TILES, options);
    if (phoneApp()) {
        layer.createTile = function (coords, done) {
            const img = document.createElement('img');
            img.alt = '';
            phoneApp().picture(this.getTileUrl(coords)).then((src) => {
                img.onload = () => done(null, img);
                img.src = src;
            }).catch((e) => done(e, img));
            return img;
        };
    }
    return layer;
}
