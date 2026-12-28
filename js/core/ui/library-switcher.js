// The library's three pages — core/ui/library-switcher.js
//
// Exercises, Progress and Equipment are one place with three tabs. Picking
// another REPLACES the page in the back stack, so Back leaves the library.
// index.html holds the same markup for each page's header.

const PAGES = [
    { view: 'exercises', label: 'Exercises' },
    { view: 'progress', label: 'Progress' },
    { view: 'equipment', label: 'Equipment' },
];

export const libraryTabsHTML = (current) => PAGES.map(({ view, label }) => `
    <button type="button" class="lib-tabs__tab${view === current ? ' is-active' : ''}" ${view === current ? 'aria-current="page"' : ''}
            onclick="pickLibrary('${view}', '${current}')">${label}</button>`).join('');

export function pickLibrary(view, current) {
    if (view !== current) window.navigateTo?.(view, { replace: true });
}
window.pickLibrary = pickLibrary;

for (const nav of document.querySelectorAll('[data-library]')) nav.innerHTML = libraryTabsHTML(nav.dataset.library);
