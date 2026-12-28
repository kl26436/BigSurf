// Dec 2026 new-user re-check: five setup screens and a notification prompt
// stood between signing in and a first set. Now one screen, and the prompt
// waits for the first rest.

import { describe, it, expect } from 'vitest';
import fs from 'fs';

const src = (f) => fs.readFileSync(f, 'utf8');
const settings = src('js/core/ui/settings-ui.js');
const fn = settings.slice(settings.indexOf('export function likelyUnit'), settings.indexOf('/**\n * Check if onboarding'));
const likelyUnit = new Function(`${fn.replace('export ', '')}; return likelyUnit;`)();

describe('the unit starts on the likely one', () => {
    it('pounds in the US and Canada, or when the phone does not say', () => {
        for (const l of ['en-US', 'en-CA', 'es-US', 'en', '', undefined]) expect(likelyUnit(l)).toBe('lbs');
    });
    it('kilos elsewhere', () => {
        for (const l of ['en-GB', 'en-AU', 'de-DE', 'pt_BR']) expect(likelyUnit(l)).toBe('kg');
    });
});

describe('one screen, no steps', () => {
    it('has no Next or Back left, and every button it draws is reachable', () => {
        expect(settings).not.toMatch(/onboardingNext|onboardingBack|onboardingSkip/);
        const main = src('js/main.js');
        expect(main).toContain('window.onboardingSetUnit = onboardingSetUnit');
        expect(main).toContain('window.completeOnboarding = completeOnboarding');
    });
});

describe('nothing asks for notifications at launch', () => {
    it('launch only refreshes a permission that was already given', () => {
        expect(src('js/core/utils/notification-helper.js')).not.toContain('requestPermission');
        expect(src('js/core/app-initialization.js')).toContain('initializeFCM({ ask: false })');
    });
});
