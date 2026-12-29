// First-Use Tips Module - core/features/first-use-tips.js
// Contextual tooltips that appear once on key screens for new users

import { AppState } from '../utils/app-state.js';
import { updateSetting } from '../ui/settings-ui.js';
import { escapeHtml } from '../ui/ui-helpers.js';

/** Matches the width in styles/components/first-use-tip.css. */
const TIP_WIDTH = 280;

const TIPS = {
    // B16 — targeted a v1 class (.workout-option) that no longer exists, so it never showed.
    'workout-selector': {
        target: '.workout-ready',
        text: 'Pick a body part and how hard. Tap a workout to see what is in it.',
        position: 'below',
    },
    'more-menu': {
        target: '[data-tab="more"]',
        text: 'Your plan, goals, equipment, gyms and settings are here',
        position: 'above',
    },
    // UD-2 — the one-time hint for swipe-to-remove (there's no Remove button).
    'exercise-sets': {
        target: '.aw-add-set', // under the sets: over them it hid the ✓ it talks about
        text: 'Tap ✓ after each set. Swipe a set left to remove it.',
        position: 'over',
    },
    'coach-programs': {
        target: '.coach-hero__icon',
        text: 'The coach can build a multi-week plan — splits, how each week differs, lighter weeks. Just ask.',
        position: 'below',
    },
};

/** Beside its target. */
function place(tooltip, target, position) {
    const rect = target.getBoundingClientRect();
    const scrollY = window.scrollY || window.pageYOffset;

    // `left` is the card's center (the CSS shifts it back by half), so keep
    // half a card away from both edges.
    const half = Math.min(TIP_WIDTH, window.innerWidth - 32) / 2;
    const center = rect.left + rect.width / 2;
    tooltip.style.left = `${Math.max(16 + half, Math.min(center, window.innerWidth - 16 - half))}px`;
    if (position === 'over') {
        tooltip.style.top = `${rect.top + scrollY}px`;
    } else if (position === 'below') {
        tooltip.style.top = `${rect.bottom + scrollY + 8}px`;
    } else {
        tooltip.style.bottom = `${window.innerHeight - rect.top - scrollY + 8}px`;
    }
}

/**
 * Show a first-use tooltip if the user hasn't dismissed it yet.
 * @param {string} key - One of the TIPS keys
 */
export function showFirstUseTip(key) {
    const seenTips = AppState.settings?.seenTips || [];
    if (seenTips.includes(key)) return;

    const tip = TIPS[key];
    if (!tip) return;

    // Setup covers the page: a tip under it would be used up unseen.
    if (document.getElementById('onboarding-overlay')) return;

    // Small delay so the target element is rendered
    requestAnimationFrame(() => {
        const target = document.querySelector(tip.target);
        if (!target) return;

        // Don't stack multiple tooltips. The same one follows its target when the page moved under it.
        const open = document.querySelector('.first-use-tip');
        if (open) {
            if (open.dataset.tip === key) place(open, target, tip.position);
            return;
        }

        const tooltip = document.createElement('div');
        tooltip.className = `first-use-tip first-use-tip--${tip.position}`;
        tooltip.dataset.tip = key;
        tooltip.innerHTML = `
            <p class="first-use-tip__text">${escapeHtml(tip.text)}</p>
            <button class="first-use-tip__btn" onclick="dismissFirstUseTip('${key}')">Got it</button>
        `;

        place(tooltip, target, tip.position);
        document.body.appendChild(tooltip);

        // The card can cover the next set's ✓ or a menu, so any tap clears it.
        document.addEventListener('pointerdown', (e) => {
            if (tooltip.isConnected && !tooltip.contains(e.target)) dismissFirstUseTip(key);
        }, { capture: true, once: true });

        // Auto-dismiss after 8 seconds
        setTimeout(() => {
            if (tooltip.parentNode) {
                dismissFirstUseTip(key);
            }
        }, 8000);
    });
}

/**
 * Dismiss a tip and persist to settings.
 */
export function dismissFirstUseTip(key) {
    // Remove tooltip from DOM
    const tooltip = document.querySelector('.first-use-tip');
    if (tooltip) {
        tooltip.classList.add('first-use-tip--exiting');
        setTimeout(() => tooltip.remove(), 200);
    }

    // Persist
    const seenTips = AppState.settings?.seenTips || [];
    if (!seenTips.includes(key)) {
        seenTips.push(key);
        updateSetting('seenTips', seenTips);
    }
}
