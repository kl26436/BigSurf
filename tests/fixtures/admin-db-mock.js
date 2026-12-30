// Admin-SDK-shaped in-memory Firestore for server code (functions/*.js) —
// collection/doc/get/set(merge)/add, where(== != >= <= > < in, 'a.b' too)/orderBy/limit, snapshot
// .ref/.size/.empty, db.doc(path), db.recursiveDelete(ref). Docs are keyed by full
// path ('users/u1/workouts/w1').
// Every write is recorded in `writes` so a test can assert "this turn wrote
// nothing" independently of which tools were called (AP-20d).

import { written } from './merge-like-firestore.js';

const OPS = {
    '==': (a, b) => a === b,
    '!=': (a, b) => a !== b,
    '>=': (a, b) => a != null && a >= b,
    '<=': (a, b) => a != null && a <= b,
    '>': (a, b) => a != null && a > b,
    '<': (a, b) => a != null && a < b,
    in: (a, b) => Array.isArray(b) && b.includes(a),
};

export function fakeAdminDb(seed = {}) {
    const docs = new Map(Object.entries(seed).map(([k, v]) => [k, structuredClone(v)]));
    const writes = [];
    let autoId = 0;

    const snapOf = (path) => ({
        id: path.split('/').pop(),
        exists: docs.has(path),
        data: () => (docs.has(path) ? structuredClone(docs.get(path)) : undefined),
        ref: docRef(path),
    });

    function collectionRef(path, { order = null, max = Infinity, filters = [] } = {}) {
        return {
            id: path.split('/').pop(),
            path,
            doc: (id) => docRef(`${path}/${id ?? `auto_${++autoId}`}`),
            where: (field, op, value) => {
                if (!OPS[op]) throw new Error(`fakeAdminDb: where op ${op} not supported`);
                return collectionRef(path, { order, max, filters: [...filters, { field, op, value }] });
            },
            orderBy: (field, dir = 'asc') => collectionRef(path, { order: { field, dir }, max, filters }),
            limit: (n) => collectionRef(path, { order, max: n, filters }),
            select: () => collectionRef(path, { order, max, filters }),
            add: async (data) => {
                const id = `auto_${++autoId}`;
                docs.set(`${path}/${id}`, structuredClone(data));
                writes.push({ op: 'add', path: `${path}/${id}`, data });
                return docRef(`${path}/${id}`);
            },
            get: async () => {
                let list = [...docs.keys()]
                    .filter(k => k.startsWith(`${path}/`) && !k.slice(path.length + 1).includes('/'))
                    .map(snapOf)
                    .filter(s => filters.every(f => OPS[f.op](f.field.split('.').reduce((v, k) => v?.[k], s.data()), f.value)));
                if (order) {
                    list.sort((a, b) => String(a.data()[order.field] ?? '').localeCompare(String(b.data()[order.field] ?? '')));
                    if (order.dir === 'desc') list.reverse();
                }
                list = list.slice(0, max);
                return { docs: list, empty: list.length === 0, size: list.length, forEach: (fn) => list.forEach(fn) };
            },
        };
    }

    function docRef(path) {
        return {
            id: path.split('/').pop(),
            path,
            collection: (name) => collectionRef(`${path}/${name}`),
            get: async () => snapOf(path),
            set: async (data, opts = {}) => {
                docs.set(path, written(docs.get(path), structuredClone(data), opts));
                writes.push({ op: opts.merge || opts.mergeFields ? 'merge' : 'set', path, data });
            },
            update: async (data) => {
                if (!docs.has(path)) throw new Error(`fakeAdminDb: update on missing doc ${path}`);
                docs.set(path, { ...docs.get(path), ...structuredClone(data) });
                writes.push({ op: 'update', path, data });
            },
            delete: async () => {
                docs.delete(path);
                writes.push({ op: 'delete', path });
            },
        };
    }

    // Admin SDK recursiveDelete: the doc (or collection) and everything nested
    // under it. Resolves fine when nothing is there.
    const recursiveDelete = async (ref) => {
        for (const key of [...docs.keys()]) {
            if (key === ref.path || key.startsWith(`${ref.path}/`)) {
                docs.delete(key);
                writes.push({ op: 'delete', path: key });
            }
        }
    };

    const batch = () => {
        const ops = [];
        return {
            set: (ref, data, opts) => { ops.push(() => ref.set(data, opts)); },
            commit: async () => { for (const op of ops) await op(); },
        };
    };

    // One at a time, reads before writes, writes at the end: as the real one insists.
    let last = Promise.resolve();
    const runTransaction = (fn) => {
        const run = last.then(async () => {
            const ops = [];
            const out = await fn({
                get: (ref) => { if (ops.length) throw new Error('fakeAdminDb: transaction read after a write'); return ref.get(); },
                set: (ref, data, opts) => { ops.push(() => ref.set(data, opts)); },
                delete: (ref) => { ops.push(() => ref.delete()); },
            });
            for (const op of ops) await op();
            return out;
        });
        last = run.catch(() => {});
        return run;
    };

    return { collection: (name) => collectionRef(name), doc: (path) => docRef(path), batch, runTransaction, recursiveDelete, _docs: docs, writes };
}
