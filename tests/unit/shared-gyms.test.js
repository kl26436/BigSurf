// What may be shared about a gym, and who is right when people disagree.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { toCommonJs } from '../../scripts/mirror-transform.mjs';
import { mayShareGym, soundsPrivate, sharedMachine, nameIsFit, whichGym, machineAtGym, provenAtGym, checkedBy, startingWeightOffer } from '../../js/core/features/shared-gyms.js';

const at = (metres) => ({ latitude: 40 + metres / 111195, longitude: -70 });
const gym = (name, metres, more = {}) => ({ id: name, name, ...at(metres), ...more });
const said = (uid, what, day) => ({ uid, said: what, on: `2027-01-${String(day).padStart(2, '0')}` });
const read = (uid, lb) => ({ uid, lb, on: '2027-01-01' });

it('the server copy matches', () => {
    const src = readFileSync('js/core/features/shared-gyms.js', 'utf8');
    expect(readFileSync('functions/shared-gyms.js', 'utf8')).toBe(toCommonJs(src, 'js/core/features/shared-gyms.js'));
});

describe('which gyms may be shared', () => {
    it('a home gym never, whatever else it says', () => {
        expect(mayShareGym(gym('Harbor Fitness', 0, { equipmentLevel: 'home', shared: true, publicPlace: true }))).toEqual({ ok: false, why: 'home' });
    });
    it('nothing saved before sharing existed', () => {
        expect(mayShareGym(gym('Harbor Fitness', 0)).why).toBe('not-asked');
        expect(mayShareGym(gym('Harbor Fitness', 0, { shared: 'yes' })).why).toBe('not-asked');
        expect(mayShareGym(undefined).ok).toBe(false);
    });
    it('a name that sounds like a home needs a second yes', () => {
        const garage = gym('The Garage', 0, { shared: true });
        expect(mayShareGym(garage).why).toBe('sounds-private');
        expect(mayShareGym({ ...garage, publicPlace: true }).ok).toBe(true);
        for (const n of ['Home', 'Work', "Dad's basement", 'my place']) expect(soundsPrivate(n), n).toBe(true);
        for (const n of ['Powerhouse Gym', 'Homewood Athletic', 'Workout World']) expect(soundsPrivate(n), n).toBe(false);
    });
    it('needs a place', () => {
        expect(mayShareGym({ name: 'Harbor', shared: true }).why).toBe('no-place');
        expect(mayShareGym(gym('Harbor', 0, { shared: true })).ok).toBe(true);
    });
});

it('only named fields of a machine leave the account', () => {
    expect(sharedMachine({ name: ' Low Row ', maker: 'Norwell', model: '', maxLoad: 400, notes: 'seat 4', nickname: 'x', locations: ['Home'], baseWeight: 20, id: 'e1' }))
        .toEqual({ name: 'Low Row', maker: 'Norwell', maxLoad: 400 });
});

it('names with links, contact details or rude words are not shown to others', () => {
    for (const n of ['Norwell Low Row', 'M-1 Lateral Raise', 'Series 3000 Press']) expect(nameIsFit(n), n).toBe(true);
    for (const n of ['', 'x', 'see www.spam.com', 'me@mail.test', 'call 555-010-1234', 'shitty row', 'a'.repeat(81)]) expect(nameIsFit(n), n).toBe(false);
});

describe('whichGym', () => {
    const here = { name: 'Harbor Street Fitness', ...at(0), accuracy: 20 };
    it('same place and a similar name is the same gym', () => {
        expect(whichGym(here, [gym('Harbor Street Gym', 100)]).answer).toBe('same');
    });
    it('another name in the same building is asked about', () => {
        expect(whichGym(here, [gym('Iron Temple', 40)]).answer).toBe('ask');
    });
    it('two that both fit are asked about', () => {
        expect(whichGym(here, [gym('Harbor Street', 40), gym('Harbor Street Fitness', 60)]).gyms).toHaveLength(2);
    });
    it('a bit further is asked about, and a poor signal reaches further, up to 1 km', () => {
        expect(whichGym(here, [gym('Harbor Street Fitness', 400)]).answer).toBe('ask');
        expect(whichGym(here, [gym('Harbor Street Fitness', 851)]).answer).toBe('new');
        expect(whichGym({ ...here, accuracy: 900 }, [gym('Harbor Street Fitness', 851)]).answer).toBe('ask');
        expect(whichGym({ ...here, accuracy: 4000 }, [gym('Harbor Street Fitness', 1100)]).answer).toBe('new');
    });
    it('without a place, never picks by name', () => {
        expect(whichGym({ name: 'Harbor Street Fitness' }, [gym('Harbor Street Fitness', 0)])).toEqual({ answer: 'search', gyms: [] });
    });
});

describe('machineAtGym', () => {
    it('one "Not here" is a doubt, two take it off', () => {
        expect(machineAtGym([said('a', 'used', 1), said('b', 'gone', 5)])).toBe('doubted');
        expect(machineAtGym([said('a', 'used', 1), said('b', 'gone', 5), said('c', 'gone', 6)])).toBe('gone');
    });
    it('the same person twice is still one person', () => {
        expect(machineAtGym([said('a', 'used', 1), said('b', 'gone', 5), said('b', 'gone', 6)])).toBe('doubted');
    });
    it('a later set brings it back, also on the same day', () => {
        const gone = [said('b', 'gone', 5), said('c', 'gone', 6)];
        expect(machineAtGym([...gone, said('d', 'used', 6)])).toBe('listed');
        expect(machineAtGym([...gone, said('d', 'used', 9)])).toBe('listed');
    });
    it('"It\'s here" cancels one "Not here"', () => {
        expect(machineAtGym([said('b', 'gone', 5), said('c', 'gone', 6), said('d', 'here', 7)])).toBe('doubted');
    });
    it('gone, back and gone again goes to the owner and stays listed', () => {
        expect(machineAtGym([said('d', 'used', 9), said('b', 'gone', 12), said('c', 'gone', 13)], { wasGone: true })).toBe('disputed');
    });
    it("the owner's answer settles it until something newer", () => {
        const two = [said('b', 'gone', 5), said('c', 'gone', 6)];
        expect(machineAtGym(two, { owner: said('k', 'here', 8) })).toBe('listed');
        expect(machineAtGym([said('a', 'used', 1)], { owner: said('k', 'gone', 8) })).toBe('gone');
        expect(machineAtGym([said('a', 'used', 9)], { owner: said('k', 'gone', 8) })).toBe('listed');
    });
    it('whoever added it can take it back, unless someone else has used it', () => {
        expect(machineAtGym([said('a', 'gone', 2)], { addedBy: 'a' })).toBe('gone');
        expect(machineAtGym([said('a', 'gone', 3), said('b', 'used', 2)], { addedBy: 'a' })).toBe('doubted');
    });
});

it("adding a machine isn't proof it's there, using it is", () => {
    expect(provenAtGym([said('a', 'here', 1)], 'a')).toBe(false);
    expect(provenAtGym([said('a', 'used', 1)], 'a')).toBe(true);
    expect(provenAtGym([said('b', 'here', 1)], 'a')).toBe(true);
});

it('the mark comes off for the maker\'s page, a second person or the owner', () => {
    expect(checkedBy()).toBe(null);
    expect(checkedBy({ usedBy: ['a', 'a'] })).toBe(null);
    expect(checkedBy({ usedBy: ['a', 'b'] })).toBe('people');
    expect(checkedBy({ makerPage: 'https://maker.test/row' })).toBe('maker');
    expect(checkedBy({ makerPage: 'not found' })).toBe(null);
    expect(checkedBy({ owner: true })).toBe('owner');
});

describe('startingWeightOffer', () => {
    const page = (lb) => ({ lb, url: 'https://maker.test/row' });
    it('nothing known is nothing, never 0', () => {
        expect(startingWeightOffer([read('a', 0)], page(0)).state).toBe('none');
    });
    it('one number is offered as unchecked', () => {
        expect(startingWeightOffer([read('a', 40)]).state).toBe('one');
        expect(startingWeightOffer([read('a', 40), read('a', 40)]).state).toBe('one');
        expect(startingWeightOffer([], page(40)).state).toBe('one');
    });
    it('two that agree are checked, with kg rounding', () => {
        expect(startingWeightOffer([read('a', 40), read('b', 39.7)]).state).toBe('checked');
        expect(startingWeightOffer([read('a', 40)], page(40)).state).toBe('checked');
    });
    it('two that differ are both shown, with the likely reason', () => {
        const differ = (a, b) => startingWeightOffer([read('a', a)], page(b));
        expect(differ(40, 20)).toMatchObject({ state: 'differ', why: 'arms' });
        expect(differ(20, 44)).toMatchObject({ state: 'differ', why: 'kg' });
        expect(differ(52, 40)).toMatchObject({ state: 'differ', why: 'version' });
        expect(differ(52, 40).offers.map(o => o.lb).sort()).toEqual([40, 52]);
    });
    it('more people settle it, an even split does not', () => {
        expect(startingWeightOffer([read('a', 52), read('b', 52)], page(40))).toMatchObject({ state: 'checked', offers: [{ lb: 52 }] });
        expect(startingWeightOffer([read('a', 52), read('b', 52), read('c', 40)], page(40)).state).toBe('differ');
    });
});
