// Links to the terms, the privacy policy, the health data notice and support.
// Nothing until the pages are out; on the dev site a tap says so.

import { legalIsOn, PAGES, START_DATE } from '../features/legal.js';
import { phoneApp, WEBSITE } from '../utils/phone-app.js';
import { showNotification } from './ui-helpers.js';

/** The pages are on the website; the iPhone app opens them there. */
const address = (page) => `${phoneApp() ? WEBSITE : ''}${PAGES[page]}`;

/** @param {'terms'|'privacy'|'health'|'support'} page */
export function legalLink(page, label) {
    if (!legalIsOn()) return '';
    return START_DATE
        ? `<a class="legal-link" href="${address(page)}" target="_blank" rel="noopener">${label}</a>`
        : `<button type="button" class="legal-link" onclick="openLegalPage('${page}')">${label}</button>`;
}

export function openLegalPage(page) {
    if (START_DATE) window.open(address(page), '_blank', 'noopener');
    else showNotification('This page isn’t out yet', 'info');
}

/** Under the sign-in button. */
export function showSignInLinks() {
    const el = document.getElementById('signin-legal');
    if (el) el.innerHTML = [['terms', 'Terms'], ['privacy', 'Privacy'], ['health', 'Health data'], ['support', 'Support']].map(([p, l]) => legalLink(p, l)).join(' ');
}

if (typeof window !== 'undefined') window.openLegalPage = openLegalPage;
