// @vitest-environment jsdom
// Two machines with the same name and brand: the row says which line each is from.
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../js/core/data/firebase-config.js', async () => ({ ...(await import('../fixtures/firestore-mock.js')).createFirestoreMock(new Map()), functions: {}, httpsCallable: () => async () => ({ data: {} }) }));

const { machineRowHTML, ownRow } = await import('../../js/core/ui/machine-row.js');
const words = (html) => { document.body.innerHTML = html; return [document.querySelector('.maker-tag')?.textContent, document.querySelector('.maker-tag + span, .row-card__subtitle > span:not(.maker-tag)')?.textContent]; };
const press = (line, over = {}) => ownRow({ function: 'Chest Press', brand: 'Panatta', line, ...over }, { onclick: '' });

describe('a machine in a list', () => {
    it('says its line, so two of the same name are not the same row', () => {
        expect(words(press('SEC'))).toEqual(['Panatta', 'SEC']);
        expect(words(press('FreeWeight Special', { baseWeight: 45 }))).toEqual(['Panatta', 'FreeWeight Special · Starts at 45 lb']);
        expect(words(machineRowHTML({ name: 'Chest Press', maker: null, line: 'SEC', about: 'Upstairs', onclick: '' }))).toEqual([undefined, 'SEC · Upstairs']);
    });
    it('no line, or one that only repeats the name: nothing extra', () => {
        expect(words(press(null))).toEqual(['Panatta', undefined]);
        expect(words(press('Chest Press'))).toEqual(['Panatta', undefined]);
    });
});
