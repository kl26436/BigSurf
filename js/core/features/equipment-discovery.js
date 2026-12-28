// Equipment discovery (CP-7): machines with no name or no exercise linked, which
// no picker and no plan can offer. Pure, no I/O.

/**
 * @param {Array} equipment - equipment docs
 * @returns {Array<{id:string, name:string, reason:'no name'|'no exercises'}>}
 */
export function unmappedEquipment(equipment = []) {
    const out = [];
    for (const eq of equipment || []) {
        if (!eq) continue;
        const name = (eq.name || '').trim();
        if (!name) { out.push({ id: eq.id || '', name: '', reason: 'no name' }); continue; }
        if (!Array.isArray(eq.exerciseTypes) || eq.exerciseTypes.length === 0) {
            out.push({ id: eq.id || '', name, reason: 'no exercises' });
        }
    }
    return out.sort((a, b) => (a.reason === 'no name' ? 0 : 1) - (b.reason === 'no name' ? 0 : 1) || a.name.localeCompare(b.name));
}
