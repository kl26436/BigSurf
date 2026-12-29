import { describe, it, expect, vi, afterEach } from 'vitest';
import { reverseGeocode, __resetGeocodingCache } from '../../js/core/features/geocoding.js';

afterEach(() => { vi.unstubAllGlobals(); __resetGeocodingCache(); });

describe('looking up a gym’s town', () => {
    it('sends about where it is, never the exact spot', async () => {
        const fetch = vi.fn(async () => ({ ok: true, json: async () => ({ address: { city: 'Springfield', state: 'Illinois', country_code: 'us', 'ISO3166-2-lvl4': 'US-IL' } }) }));
        vi.stubGlobal('fetch', fetch);
        expect((await reverseGeocode(39.781234, -89.654321)).displayString).toBe('Springfield, IL');
        const url = String(fetch.mock.calls[0][0]);
        expect(url).toContain('lat=39.78&lon=-89.65&');
        expect(url).not.toContain('39.781');
    });
});
