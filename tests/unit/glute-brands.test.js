// Booty Builder and Glutebuilder: a label can say "Glute Builder", or Precor, who sells them.
import { describe, expect, it } from 'vitest';
import { parseEquipmentName } from '../../js/core/data/equipment-create.js';
import { searchCatalogMachines } from '../../js/core/data/catalog-search.js';
import { listMatches, nameWords } from '../../js/core/features/machine-finds.js';

const brand = (slug, name, lines) => ({ slug, name, lines: lines.map(([line, type, ...machines]) => ({ name: line, slug: line, type, machines: machines.map((m) => ({ id: `${slug}/${line}/${m}`, name: m, type, uses: [] })) })) });
const CATALOG = [
    brand('precor', 'Precor', [['Resolute', 'Selectorized', 'Leg Extension', 'Glute Extension']]),
    brand('glutebuilder', 'Glutebuilder', [['Precor Plate-Loaded', 'Plate-Loaded', 'Hip Thrust Elite', 'Pendulum Kickback', 'Leg Extension Pro'], ['Precor Selectorized', 'Selectorized', 'Hip Thrust Elite']]),
    brand('booty-builder', 'Booty Builder', [['Selectorized', 'Selectorized', 'V8 Hip Thrust', 'Kick Back']]),
];
const BRANDS = CATALOG.map((b) => b.name);
const typed = (name, equipmentType = 'Machine') => ({ name, ...parseEquipmentName(name, BRANDS), equipmentType });
const fits = (name, type) => listMatches(typed(name, type), CATALOG).fits.map((f) => f.catalogRef);

describe('a maker written with or without a space', () => {
    it('is the same maker', () => {
        expect(parseEquipmentName('Glute Builder hip thrust', BRANDS)).toEqual({ brand: 'Glutebuilder', function: 'hip thrust' });
        expect(parseEquipmentName('BootyBuilder — V8', BRANDS)).toEqual({ brand: 'Booty Builder', function: 'V8' });
        expect(parseEquipmentName('Glute kickback', BRANDS)).toEqual({ brand: null, function: null });
        expect(parseEquipmentName('Precorish row', BRANDS)).toEqual({ brand: null, function: null });
    });
    it('is found by search either way, and by who sells it', () => {
        for (const q of ['glute builder', 'glutebuilder', 'precor hip thrust', 'Glute Builder hip thrust']) {
            expect(searchCatalogMachines(q, CATALOG).map((h) => h.brandName)).toContain('Glutebuilder');
        }
    });
});

describe('which machine a label means', () => {
    it('Glute Builder, Glutebuilder and Precor all lead to it', () => {
        const both = ['glutebuilder/Precor Plate-Loaded/Hip Thrust Elite', 'glutebuilder/Precor Selectorized/Hip Thrust Elite'];
        for (const name of ['Glute Builder hip thrust', 'Glutebuilder hip thrust elite', 'Precor hip thrust', 'Precor Glutebuilder hip thrust', 'Precor Glute Builder hip thrust']) expect(fits(name).sort()).toEqual(both);
        expect(listMatches(typed('Precor hip thrust elite', 'Plate-Loaded'), CATALOG).sure?.catalogRef).toBe(both[0]);
    });
    it("Precor's own machine comes before one it only sells", () => {
        expect(fits('Precor leg extension')).toEqual(['precor/Resolute/Leg Extension']);
        expect(fits('Precor Glutebuilder leg extension')).toEqual(['glutebuilder/Precor Plate-Loaded/Leg Extension Pro']);
    });
    it('the four asked about are machines before benches', () => {
        const many = [brand('booty-builder', 'Booty Builder', [['Plate-Loaded', 'Plate-Loaded', 'Platinum V4 Hip Thrust', 'Standing Hip Thrust'], ['Benches', 'Bench', 'Dual Hip Thrust'], ['Selectorized', 'Selectorized', 'Standing Hip Thrust', 'V8 Hip Thrust']])];
        const asked = listMatches(typed('Booty Builder hip thrust'), many).fits.map((f) => f.machine.name);
        expect(asked).toEqual(['Standing Hip Thrust', 'Standing Hip Thrust', 'V8 Hip Thrust', 'Platinum V4 Hip Thrust']);
        expect(listMatches(typed('Booty Builder dual hip thrust'), many).sure?.machine.name).toBe('Dual Hip Thrust');
    });
    it('Kick Back and kickback are one word', () => {
        expect(nameWords('Kick Backs')).toEqual(['kickback']);
        expect(fits('Booty Builder kickback')).toEqual(['booty-builder/Selectorized/Kick Back']);
    });
});
