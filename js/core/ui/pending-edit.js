// One debounced edit per TARGET, so a quick change to a second field never
// drops the first (Dec 2026: Reps + then Sets + within half a second saved
// the sets and lost the reps — the editor held only one waiting edit and a
// new one replaced it). Pure apart from timers; `run(edit)` does the save.
//
// A target is { kind, templateId, index, field }. Edits to the same target
// coalesce (rapid taps on one stepper → one save); an edit to a different
// target first saves whatever was waiting.

const sameTarget = (a, b) => !!a && !!b
    && a.kind === b.kind
    && a.templateId === b.templateId
    && (a.index ?? null) === (b.index ?? null)
    && (a.field ?? null) === (b.field ?? null);

const logFailure = (e) => console.error('❌ Saving an edit failed:', e);

const all = new Set();
// Leaving the app: the phone may close it before the delay is over.
if (typeof document !== 'undefined') {
    const saveAll = () => all.forEach((flush) => { flush().catch(logFailure); });
    document.addEventListener?.('visibilitychange', () => { if (document.hidden) saveAll(); });
    globalThis.window?.addEventListener?.('pagehide', saveAll);
}

export function createPendingEdit(run, delayMs) {
    let waiting = null;
    let timer = null;

    const take = () => {
        if (timer) clearTimeout(timer);
        timer = null;
        const edit = waiting;
        waiting = null;
        return edit;
    };

    /** Save whatever is waiting, now. */
    const flush = async () => {
        const edit = take();
        if (edit) await run(edit);
    };

    all.add(flush);
    return {
        /** Debounce `edit`; a different target that was waiting saves first. */
        schedule(edit) {
            if (waiting && !sameTarget(waiting, edit)) {
                const previous = take();
                Promise.resolve(run(previous)).catch(logFailure);
            }
            if (timer) clearTimeout(timer);
            waiting = edit;
            timer = setTimeout(() => { flush().catch(logFailure); }, delayMs);
        },
        /**
         * An explicit commit (the `change` event) is about to save `edit`:
         * drop a waiting edit for the same target, save any other first.
         */
        async supersede(edit) {
            if (!waiting) return;
            if (sameTarget(waiting, edit)) { take(); return; }
            await flush();
        },
        flush,
        /** Exposed for tests. */
        get waiting() { return waiting; },
    };
}
