// What load-exercise-guides.mjs would write. Pure: no Firebase, no disk.

/** "Bent-Over Dumbbell Row" → "bent-over-dumbbell-row", the exerciseGuides doc id. */
export const guideId = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** Names live today (exerciseGuides/_index) that this load would leave out. */
export function guidesLost(liveIndex, docs) {
    const next = new Set(docs.map(d => d.name.trim().toLowerCase()));
    return (liveIndex?.guides || []).map(g => g.name).filter(n => n && !next.has(n.trim().toLowerCase()));
}

/**
 * @param {Object<string, {slug: string|null, steps: string[], mistakes: string[], works: string[], also: string[], searchNames?: string[], clipNote?: string}>} guides - guides.json, keyed by our exercise name
 * @param {string[]} libraryNames - names in the live `exercises` collection
 * @param {(kind: 'clip'|'still'|'thumb', slug: string) => string|null} fileFor - storage path for a file, null when it isn't on disk
 * @returns {{docs: Array<{id: string, name: string, clip: string|null, still: string|null, thumb: string|null, data: object, names: string[]}>, notInLibrary: string[], noGuide: string[], missingFiles: string[]}}
 */
export function planGuideLoad(guides, libraryNames, fileFor) {
    const live = new Map(libraryNames.map(n => [n.trim().toLowerCase(), n]));
    const docs = [], notInLibrary = [], missingFiles = [], ids = new Map();
    for (const [name, g] of Object.entries(guides)) {
        if (!live.has(name.toLowerCase())) { notInLibrary.push(name); continue; }
        const id = guideId(name);
        if (!id || ids.has(id)) throw new Error(`"${name}" and "${ids.get(id)}" would share the id "${id}"`);
        ids.set(id, name);
        const clip = g.slug ? fileFor('clip', g.slug) : null;
        const still = g.slug ? fileFor('still', g.slug) : null;
        const thumb = g.slug ? fileFor('thumb', g.slug) : null; // optional: the app falls back to the still
        if (g.slug && !clip) missingFiles.push(`${g.slug} (clip, for ${name})`);
        if (g.slug && !still) missingFiles.push(`${g.slug} (picture, for ${name})`);
        docs.push({
            id, name: live.get(name.toLowerCase()), clip, still, thumb, names: g.searchNames || [],
            data: {
                name: live.get(name.toLowerCase()), steps: g.steps, mistakes: g.mistakes, works: g.works, also: g.also || [],
                ...(g.clipNote ? { clipNote: g.clipNote } : {}),
            },
        });
    }
    const covered = new Set(docs.map(d => d.name));
    return { docs, notInLibrary, missingFiles, noGuide: libraryNames.filter(n => !covered.has(n)) };
}
