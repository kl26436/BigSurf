// @vitest-environment jsdom
// The big picture on Home when it can't be loaded: gone, not a box with a "?".
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../js/core/data/firebase-config.js', async () => (await import('../fixtures/firestore-mock.js')).createFirestoreMock(new Map()));
vi.mock('../../js/core/features/exercise-guides.js', async (orig) => ({ ...(await orig()), guideFor: () => ({ still: 'https://pics.test/a.webp' }) }));
const { pictureHtml } = await import('../../js/core/ui/home-ui.js');

describe('the picture on Home', () => {
    it('goes away when it doesn’t load, and is tried again the next time Home is drawn', () => {
        const draw = () => { document.body.innerHTML = `<main><h2>Lower A</h2>${pictureHtml('Leg Press')}<img class="other" src="x"></main>`; };
        draw();
        document.querySelector('.other').dispatchEvent(new Event('error'));
        expect(document.querySelector('.home-pic img')).toBeTruthy();
        document.querySelector('.home-pic img').dispatchEvent(new Event('error'));
        expect(document.querySelector('.home-pic')).toBeNull();
        expect(document.querySelector('h2')).toBeTruthy();
        draw();
        expect(document.querySelector('.home-pic img')).toBeTruthy();
    });
});
