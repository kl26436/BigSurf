// History: the calendar, the list of workouts and one workout's page - core/workout/workout-history.js
// What it says comes from features/history-view.js; finding an exercise is ui/history-search-ui.js.
import { showNotification, escapeHtml, escapeAttr, escapeJsArg } from '../ui/ui-helpers.js';
import { formatDateShort, formatDuration } from '../utils/date-helpers.js';
import { enterSection, navigateBack } from '../ui/navigation.js';
import { getExerciseName, formatStatus } from '../utils/workout-helpers.js';
import { debugLog } from '../utils/config.js';
import { confirmSheet } from '../ui/confirm-sheet.js';
import { exerciseGridHtml, exerciseTileHtml, holdHintHtml } from '../ui/exercise-grid.js';
import { workoutTypePicHtml } from '../ui/workout-type-picture.js';
import { guidesLoaded, loadGuideIndex } from '../features/exercise-guides.js';
import {
    bestLine, betterLine, effortLine, exercisesOf, logCheckTitle, newBests, setsLine, weeksOfHistory, workoutType,
} from '../features/history-view.js';
import { cardioFromHealth, healthApp, isInHealth, showPastHeart } from './health-link.js';
import { cardioDays, cardioLines, cardioMinutes } from '../features/cardio.js';
import { cardioRowHtml, openCardioSheet } from '../ui/cardio-ui.js';
import { setsIn } from '../features/home-day.js';
import { noteOf, placeOf } from '../features/past-workout.js';

const WEEKS = 4;
const CARDIO_BACK_MS = 90 * 24 * 60 * 60_000; // at first; an earlier month reads more
const idOf = (w) => w?.docId || w?.id || w?.date;
const pad = (n) => String(n).padStart(2, '0');
const localDay = (date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const plural = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
/** "Saturday, December 26", with the year when it isn't this one. */
const longDate = (day) => {
    const date = new Date(`${day}T12:00:00`);
    if (Number.isNaN(date.getTime())) return '';
    const year = date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric';
    return date.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year });
};

export function getWorkoutHistory(appState) {
    // Resolve a workout's display name. Older saves may contain a slugified
    // template id (e.g. "chest___push") in workoutType instead of the pretty
    // name. Prefer the matched template's name/day; fall back to trimmed
    // workoutType; last resort "Workout".
    function resolveWorkoutDisplayName(workout) {
        const raw = (workout?.workoutType || '').trim();
        if (workout?.renamed && raw) return raw; // named by hand
        const plans = appState?.workoutPlans || [];
        const byId = workout?.templateId ? plans.find((p) => p.id === workout.templateId) : null;
        if (byId) return byId.name || byId.day || raw || 'Workout';
        // All lowercase/digits/underscore, no space: a template id.
        const bySlug = /^[a-z0-9_]+$/.test(raw) ? plans.find((p) => p.id === raw) : null;
        return bySlug?.name || bySlug?.day || raw || 'Workout';
    }

    const unitNow = () => appState.globalUnit || 'lbs';
    const templateOf = (workout) => (appState?.workoutPlans || []).find((p) => p.id && p.id === workout?.templateId) || null;
    const typeOf = (workout) => workoutType(workout, { name: resolveWorkoutDisplayName(workout), template: templateOf(workout) });

    return {
        currentHistory: [],
        currentCalendarDate: new Date(),
        calendarWorkouts: {}, // 'YYYY-MM-DD' -> that day's workouts, for the month on screen
        weeksShown: WEEKS,
        cardio: [], // from Apple Health, since cardioFrom
        cardioFrom: 0,
        logTitle: '',
        resolveWorkoutDisplayName,

        initialize() {
            this.setupEventListeners();
        },

        setupEventListeners() {
            // Event delegation for workout history UI
            // Handles: workout picker items, action buttons, video buttons, recent workout items
            const actionHandler = (e) => {
                const el = e.target.closest('[data-action]');
                if (!el) return;
                const action = el.dataset.action;
                const docId = el.dataset.docId;

                switch (action) {
                    case 'selectFromPicker':
                        window.workoutHistory.selectWorkoutFromPicker(
                            el.dataset.date,
                            parseInt(el.dataset.index, 10)
                        );
                        break;
                    case 'editWorkout':
                        window.openPastDetails();
                        break;
                    case 'deleteWorkout':
                        window.deleteWorkoutById(docId);
                        break;
                    case 'repeatWorkout':
                        window.repeatWorkout(docId);
                        break;
                    case 'resumeWorkout':
                        window.resumeWorkoutById(docId);
                        break;
                    case 'saveAsTemplate': {
                        const workoutData = window.workoutHistory.currentHistory.find(
                            (w) => (w.docId || w.id) === docId
                        );
                        if (workoutData && workoutData.rawData) {
                            window.saveWorkoutAsTemplate(workoutData.rawData);
                        } else if (workoutData) {
                            window.saveWorkoutAsTemplate(workoutData);
                        }
                        break;
                    }
                    case 'openWorkout':
                        window.viewWorkout(docId);
                        break;
                }
            };

            // The ⋯ sheet (workout-history-ui.js#openWorkoutDetailMenu) runs its
            // rows through the same handler.
            this._actionHandler = actionHandler;

            // workout-detail-section shares the same action handler
            const detailModal = document.getElementById('workout-detail-section');
            if (detailModal) {
                detailModal.addEventListener('click', actionHandler);
            }

            // Recent workouts list (on the history section itself)
            const historySection = document.getElementById('workout-history-section');
            if (historySection) {
                historySection.addEventListener('click', actionHandler);
            }
        },

        /** What there is to go by: the loaded history, else what the app already has. */
        allWorkouts() {
            return this.currentHistory.length ? this.currentHistory : appState.workouts || [];
        },

        // Core data loading
        async loadHistory() {
            if (!appState.currentUser) return;
            try {
                const { FirebaseWorkoutManager } = await import('../data/firebase-workout-manager.js');
                const list = await new FirebaseWorkoutManager(appState).getUserWorkouts();
                // An empty answer while the app holds workouts is a failed read, not an empty log.
                if (list.length || !appState.workouts?.length) this.currentHistory = list;
                debugLog(`📊 loadHistory: Loaded ${list.length} workouts`);
            } catch (error) {
                console.error('❌ Error loading workout history:', error);
                showNotification("Couldn't load your history. Check your connection and try again.", 'error');
            }
        },

        async initializeCalendar() {
            this.weeksShown = WEEKS;
            // What the phone already has goes up at once; the read can take a while on gym signal.
            if (!this.currentHistory.length && appState.workouts?.length) this.currentHistory = [...appState.workouts];
            if (this.currentHistory.length) {
                await this.loadCalendarWorkouts();
                this.updateCalendarDisplay();
            }
            const pictures = guidesLoaded() ? null : loadGuideIndex().catch(() => false);
            await this.loadHistory();
            await pictures;
            await this.loadCalendarWorkouts();
            this.updateCalendarDisplay();
            this.checkLog();
            this.loadCardio({ again: true });
        },

        /** Cardio from Apple Health, as far back as the page shows. It joins the page when it's there. */
        async loadCardio({ again = false } = {}) {
            if (!healthApp()) return;
            const now = Date.now();
            const d = this.currentCalendarDate;
            const need = Math.min(now - CARDIO_BACK_MS, now - this.weeksShown * 7 * 24 * 60 * 60_000 - CARDIO_BACK_MS / 3, new Date(d.getFullYear(), d.getMonth(), 1).getTime(), again ? Infinity : this.cardioFrom || Infinity);
            if (!again && this.cardioFrom && need >= this.cardioFrom) return;
            const read = this._cardioRead = (this._cardioRead || 0) + 1;
            const found = await cardioFromHealth(need, now);
            if (read !== this._cardioRead) return; // a newer one is on its way
            this.cardio = found || [];
            this.cardioFrom = need;
            this.updateCalendarDisplay();
        },

        cardioLines() {
            return this.cardio.length ? cardioLines(this.cardio, this.currentHistory, { unit: unitNow() }) : [];
        },

        openCardioLine(key) {
            const line = this.cardioLines().find((l) => l.key === key);
            if (line) openCardioSheet([line], { unit: unitNow() });
        },

        /** The row that says something in the log looks off. After the page is up: it's extra. */
        async checkLog() {
            try {
                const { logProblems } = await import('../ui/log-check-ui.js');
                this.logTitle = logCheckTitle(await logProblems());
            } catch (e) {
                debugLog('History: log check skipped', e);
                this.logTitle = '';
            }
            this.renderLogCheck();
        },

        renderLogCheck() {
            const el = document.getElementById('history-log-check');
            if (!el) return;
            el.innerHTML = this.logTitle ? `
                <button type="button" class="row-card row-card--flat history-log-check" onclick="openLogCheck()">
                    <span class="row-card__content">
                        <span class="row-card__title">${escapeHtml(this.logTitle)}</span>
                        <span class="row-card__subtitle">Tap to check</span>
                    </span>
                    <i class="fas fa-chevron-right row-card__action" aria-hidden="true"></i>
                </button>` : '';
        },

        /** The month on screen, by day, the latest workout of a day first. */
        async loadCalendarWorkouts() {
            const month = localDay(this.currentCalendarDate).slice(0, 7);
            this.calendarWorkouts = {};
            for (const workout of this.currentHistory) {
                if (typeof workout.date !== 'string' || !workout.date.startsWith(month)) continue;
                (this.calendarWorkouts[workout.date] ||= []).push(this.formatWorkoutForCalendar(workout));
            }
            const startOf = (w) => (w.rawData?.startedAt ? new Date(w.rawData.startedAt).getTime() : 0);
            for (const list of Object.values(this.calendarWorkouts)) list.sort((a, b) => startOf(b) - startOf(a));
        },

        formatWorkoutForCalendar(workout) {
            const durationMs = this.getWorkoutDuration(workout);
            return {
                name: resolveWorkoutDisplayName(workout),
                status: this.getWorkoutStatus(workout),
                duration: durationMs > 0 ? formatDuration(durationMs / 1000) : '',
                date: workout.date,
                rawData: workout,
                docId: idOf(workout),
            };
        },

        previousMonth() {
            this.changeMonth(-1);
        },

        nextMonth() {
            this.changeMonth(1);
        },

        async changeMonth(step) {
            const d = this.currentCalendarDate;
            // From the 1st: a month on from January 31 is March.
            this.currentCalendarDate = new Date(d.getFullYear(), d.getMonth() + step, 1);
            this.weeksShown = WEEKS;
            await this.loadCalendarWorkouts();
            this.updateCalendarDisplay();
            this.loadCardio();
        },

        updateCalendarDisplay() {
            const title = document.getElementById('currentMonth');
            const n = Object.values(this.calendarWorkouts).flat().filter((w) => w.status === 'completed' || w.status === 'partial').length;
            const moved = cardioDays(this.cardioLines().filter((l) => l.date.startsWith(localDay(this.currentCalendarDate).slice(0, 7))));
            if (title) {
                title.innerHTML = `<span class="current-month__name">${this.currentCalendarDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}</span>
                    <span class="current-month__count">${n ? plural(n, 'workout') : 'No workouts'}${moved ? `, ${plural(moved, 'day')} with cardio` : ''}</span>`;
            }
            this.generateCalendarGrid();
        },

        generateCalendarGrid() {
            const grid = document.getElementById('calendar-grid');
            if (grid) {
                const year = this.currentCalendarDate.getFullYear();
                const month = this.currentCalendarDate.getMonth();
                const today = localDay(new Date());
                const cardio = this.cardioLines();
                const days = new Date(year, month + 1, 0).getDate();
                let html = '<span></span>'.repeat(new Date(year, month, 1).getDay());
                for (let day = 1; day <= days; day++) {
                    const date = `${year}-${pad(month + 1)}-${pad(day)}`;
                    const workouts = this.calendarWorkouts[date] || [];
                    const done = workouts.some((w) => w.status === 'completed' || w.status === 'partial');
                    const moved = cardio.filter((l) => l.date === date).map((l) => l.name);
                    const said = workouts.length || moved.length ? [...workouts.map((w) => w.name), ...moved].join(' and ') : date > today ? 'not here yet' : 'no workout, add one';
                    html += `<button type="button" class="cal-day${done ? ' is-done' : workouts.length ? ' is-open' : ''}${date === today ? ' is-today' : ''}"
                        onclick="openHistoryDay('${date}')" ${date > today && !workouts.length ? 'disabled' : ''} ${date === today ? 'aria-current="date"' : ''}
                        aria-label="${escapeAttr(`${longDate(date)}, ${said}`)}"><span>${day}${moved.length ? '<i class="cal-day__cardio"></i>' : ''}</span></button>`;
                }
                grid.innerHTML = html;
            }
            this.renderLogCheck();
            this.renderRecentWorkoutsList();
        },

        /** A day on the calendar: its workout, a choice when there were several, or adding one. */
        openDay(date) {
            const workouts = this.calendarWorkouts[date] || [];
            if (workouts.length > 1) this.showWorkoutPickerModal(date, workouts);
            else if (workouts.length) this.showFixedWorkoutModal(workouts[0].rawData);
            else if (this.cardioLines().some((l) => l.date === date)) openCardioSheet(this.cardioLines().filter((l) => l.date === date), { unit: unitNow(), add: true });
            else if (date <= localDay(new Date())) window.showAddManualWorkoutModal?.(date);
        },

        renderRecentWorkoutsList() {
            const container = document.getElementById('recent-workouts-list');
            if (!container) return;
            const { weeks, more } = weeksOfHistory([...this.currentHistory, ...this.cardioLines()], {
                month: localDay(this.currentCalendarDate).slice(0, 7), today: localDay(new Date()), weeks: this.weeksShown,
            });
            const bests = newBests(this.currentHistory, unitNow());
            const earlier = more ? '<button type="button" class="btn btn-secondary btn-block" onclick="showEarlierHistory()">Show earlier</button>' : '';
            container.innerHTML = weeks.length
                ? weeks.map((w) => `<h3 class="history-week">${escapeHtml(w.name)}${this.weekCardioHtml(w.workouts)}</h3>${w.workouts.map((x) => (x.parts ? cardioRowHtml(x, x.after ? resolveWorkoutDisplayName(x.after) : '') : this.workoutRowHtml(x, bests))).join('')}`).join('') + earlier
                : `<div class="empty-state-compact"><p>No workouts ${more ? 'lately' : 'this month'}</p>
                    <p class="empty-state-hint">Tap a day above to add one you did.</p></div>${earlier}`;
        },

        weekCardioHtml(list) {
            const minutes = cardioMinutes(list.filter((x) => x.parts));
            return minutes >= 1 ? ` <span class="history-week__cardio">${formatDuration(minutes * 60)} cardio</span>` : '';
        },

        showEarlier() {
            this.weeksShown += WEEKS;
            this.renderRecentWorkoutsList();
            this.loadCardio();
        },

        /** One workout in a list: the picture of its type, when it was, and a new best. */
        workoutRowHtml(workout, bests = new Map()) {
            const status = this.getWorkoutStatus(workout);
            const min = Math.round(this.getWorkoutDuration(workout) / 60000);
            const day = new Date(`${workout.date}T12:00:00`);
            const when = `${day.toLocaleDateString('en-US', { weekday: 'long' })} ${day.getDate()}`;
            const how = status === 'cancelled' ? 'Cancelled' : status === 'incomplete' ? 'Not finished' : min > 0 ? `${min} min` : '';
            const best = bestLine(bests.get(idOf(workout)), unitNow());
            return `
                <button type="button" class="row-card row-card--flat history-workout" data-action="openWorkout" data-doc-id="${escapeAttr(idOf(workout))}">
                    ${workoutTypePicHtml(typeOf(workout))}
                    <span class="row-card__content">
                        <span class="row-card__title">${escapeHtml(resolveWorkoutDisplayName(workout))}</span>
                        <span class="row-card__subtitle">${[when, how].filter(Boolean).join(', ')}</span>
                        ${best ? `<span class="history-best">${escapeHtml(best)}</span>` : ''}
                    </span>
                    <i class="fas fa-chevron-right row-card__action" aria-hidden="true"></i>
                </button>`;
        },

        /**
         * Leave the detail page — back to wherever it was opened from
         * (History, Home…). Flows that go somewhere else (Repeat, Resume)
         * don't call this: the next page's navigation hides it.
         */
        closeWorkoutDetailModal() {
            const section = document.getElementById('workout-detail-section');
            if (section && !section.classList.contains('hidden')) navigateBack();
        },

        /** A workout by id (or by date: that day's latest), wherever it was opened from. */
        getWorkoutDetails(workoutId) {
            const is = (w) => !!w && (w.docId === workoutId || w.id === workoutId);
            const shown = Object.values(this.calendarWorkouts).flat().find((w) => is(w) || is(w.rawData));
            if (shown) return shown;
            // Found by searching, or opened from Home: not in the month on screen.
            const raw = is(this._detailWorkout) ? this._detailWorkout : this.allWorkouts().find(is);
            return raw ? this.formatWorkoutForCalendar(raw) : this.calendarWorkouts[workoutId]?.[0] || null;
        },

        // Several workouts on one day: pick one.
        showWorkoutPickerModal(date, workouts) {
            const content = document.getElementById('workout-detail-content');
            if (!content) return;
            const bests = newBests(this.currentHistory, unitNow());
            content.innerHTML = workouts.map((w) => this.workoutRowHtml(w.rawData, bests)).join('');
            this.setDetailHeader(longDate(date), plural(workouts.length, 'workout'));
            document.getElementById('workout-detail-footer')?.classList.add('hidden');
            document.getElementById('workout-detail-more')?.classList.add('hidden');
            enterSection('workout-detail-section');
        },

        setDetailHeader(title, line) {
            const titleEl = document.getElementById('workout-detail-title');
            const subEl = document.getElementById('workout-detail-subtitle');
            if (titleEl) titleEl.textContent = title;
            if (subEl) subEl.textContent = line;
        },

        /**
         * UD-4 — one past workout, a routed page (navigation.js case
         * 'workout-detail'; back = navigateBack): its exercises two across with
         * the sets, and what went up. Do it again / Edit in the footer, Save as
         * workout / Delete behind ⋯.
         */
        showFixedWorkoutModal(workout, { replace = false } = {}) {
            const section = document.getElementById('workout-detail-section');
            const content = document.getElementById('workout-detail-content');
            if (!section || !content || !workout) return;

            const docId = idOf(workout);
            this._detailDocId = docId;
            this._detailWorkout = workout;
            this.setDetailHeader(resolveWorkoutDisplayName(workout), longDate(workout.date));
            this.paintDetail(content, workout);
            if (!guidesLoaded()) {
                loadGuideIndex().then((ok) => {
                    if (ok && this._detailWorkout === workout && content.querySelector('.ex-grid')) this.paintDetail(content, workout);
                }).catch(() => { /* the pictures are an extra */ });
            }

            // An unfinished session resumes instead of repeating.
            const id = escapeAttr(docId);
            const primary = this.getWorkoutStatus(workout) === 'incomplete'
                ? `<button class="btn btn-primary" data-action="resumeWorkout" data-doc-id="${id}">Finish it</button>`
                : `<button class="btn btn-primary" data-action="repeatWorkout" data-doc-id="${id}">Do it again</button>`;
            const footer = document.getElementById('workout-detail-footer');
            if (footer) {
                footer.innerHTML = `${primary}
                <button class="btn btn-secondary" data-action="editWorkout" data-doc-id="${id}">Edit</button>`;
                footer.classList.remove('hidden');
            }
            document.getElementById('workout-detail-more')?.classList.remove('hidden');

            content.scrollTop = 0;
            enterSection('workout-detail-section', { replace });
        },

        /** The workout changed: every list has it now, and its page when that's the one open. */
        showChanged(workout) {
            const id = idOf(workout);
            const swap = (list) => (list || []).map((w) => (idOf(w) === id ? { ...workout, id: w.id || id } : w));
            this.currentHistory = swap(this.currentHistory);
            if (this._detailDocId !== id) return;
            this._detailWorkout = workout;
            const content = document.getElementById('workout-detail-content');
            if (!content?.querySelector('.wd-add')) return;
            const top = content.scrollTop;
            this.setDetailHeader(resolveWorkoutDisplayName(workout), longDate(workout.date));
            this.paintDetail(content, workout);
            content.scrollTop = top;
        },

        paintDetail(content, workout) {
            const status = this.getWorkoutStatus(workout);
            const min = Math.round(this.getWorkoutDuration(workout) / 60000);
            const sets = setsIn(workout);
            const place = placeOf(workout);
            const about = [min > 0 ? `${min} min` : '', sets ? plural(sets, 'set') : '', place || ''].filter(Boolean).join(', ');
            const list = this.detailExercises(workout);
            const bests = new Set((newBests(this.allWorkouts(), unitNow()).get(idOf(workout)) || []).map((b) => b.name));
            content.innerHTML = `
                ${status === 'completed' || status === 'partial' ? '' : `<div class="wd-status wd-status--${escapeAttr(status)}">${status === 'incomplete' ? 'Not finished' : escapeHtml(formatStatus(status))}</div>`}
                ${about ? `<p class="wd-about">${escapeHtml(about)}</p>` : ''}
                <p class="wd-about hidden" data-heart></p>
                ${workout.sessionLabel ? `<p class="wd-about">${escapeHtml(workout.sessionLabel)}${workout.basedOn ? ', from your plan' : ''}</p>` : ''}
                ${noteOf(workout) ? `<p class="wd-note">${escapeHtml(noteOf(workout))}</p>` : ''}
                ${list.some((e) => e.ex) ? '<p class="wd-about">Tap an exercise to fix its sets.</p>' : ''}
                ${holdHintHtml(list.map((e) => e.name))}
                ${exerciseGridHtml(list.map((e) => this.detailTileHtml(workout, e, bests))) || '<p class="wd-about">No exercises were saved with this workout.</p>'}
                <button type="button" class="btn btn-secondary btn-block wd-add" onclick="addPastExercise()"><i class="fas fa-plus" aria-hidden="true"></i> Add exercise</button>`;
            showPastHeart(workout, content.querySelector('[data-heart]'));
        },

        /** What was logged, and what was planned but skipped. */
        detailExercises(workout) {
            const logged = exercisesOf(workout);
            const keys = new Set(logged.map((e) => e.key));
            const planned = (Array.isArray(workout.originalWorkout?.exercises) ? workout.originalWorkout.exercises : [])
                .map((e, i) => ({ key: `exercise_${i}`, name: workout.exerciseNames?.[`exercise_${i}`] || getExerciseName(e), ex: null }))
                .filter((e) => e.name && !keys.has(e.key));
            return [...logged, ...planned].sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }));
        },

        detailTileHtml(workout, { key, name, ex }, bests) {
            const better = bests.has(name) ? 'New best' : betterLine(workout, name, ex, this.allWorkouts(), unitNow());
            const effort = effortLine(ex);
            return exerciseTileHtml(name, {
                line: setsLine(ex, unitNow()) || 'Skipped',
                attrs: `onclick="openPastExercise('${escapeJsArg(key)}')"`,
                more: `${better ? `<span class="ex-tile__line ex-tile__line--best">${escapeHtml(better)}</span>` : ''}
                    ${effort ? `<span class="ex-tile__line">${escapeHtml(effort)}</span>` : ''}
                    ${ex?.notes ? `<span class="ex-tile__line ex-tile__line--note">${escapeHtml(ex.notes)}</span>` : ''}`,
            });
        },

        // Helper functions
        getWorkoutStatus(workout) {
            if (workout.cancelledAt) return 'cancelled';
            if (workout.completedAt) return 'completed';
            if (workout.progress && workout.progress.percentage < 100) return 'partial';
            return 'incomplete';
        },

        getWorkoutDuration(workout) {
            // Method 1: Use stored totalDuration (in seconds)
            if (workout.totalDuration && workout.totalDuration > 0) {
                return workout.totalDuration * 1000; // Convert to milliseconds
            }

            // Method 2: Calculate from timestamps (multiple field name variations)
            const startTime = workout.startedAt || workout.startTime;
            const endTime = workout.completedAt || workout.finishedAt;

            if (startTime && endTime) {
                return new Date(endTime) - new Date(startTime);
            }

            // Method 3: If workout is completed but no duration, estimate based on sets
            if (workout.completedAt && workout.exercises) {
                const totalSets = Object.values(workout.exercises).reduce((count, exercise) => {
                    return count + (exercise.sets ? exercise.sets.filter((set) => set.reps && set.weight).length : 0);
                }, 0);

                // Estimate 2 minutes per set (reasonable assumption)
                if (totalSets > 0) {
                    return totalSets * 2 * 60 * 1000; // Convert to milliseconds
                }
            }

            return 0;
        },
    };
}

// Delete workout by document ID
debugLog('🗑️ Registering deleteWorkoutById on window...');
window.deleteWorkoutById = async function (docId) {
    debugLog('🗑️ deleteWorkoutById called with:', docId);

    if (!window.workoutHistory) {
        console.error('❌ workoutHistory not initialized');
        return;
    }

    // Find the workout in history to get its date for display
    const workout = window.workoutHistory.currentHistory.find(
        (w) => w.docId === docId || w.id === docId || w.date === docId
    );

    const displayDate = workout?.date ? formatDateShort(workout.date) : 'this date';

    const confirmDelete = await confirmSheet({
        title: `Delete workout from ${displayDate}?`,
        message: `${isInHealth(workout) ? 'It goes from Apple Health too. ' : ''}This can't be undone.`,
        confirmLabel: 'Delete workout',
        cancelLabel: 'Keep workout',
        destructive: true,
    });
    if (confirmDelete) {
        try {
            debugLog(`🗑️ Deleting workout: ${docId}`);
            const { deleteDoc, doc, db } = await import('../data/firebase-config.js');
            const { AppState } = await import('../utils/app-state.js');

            if (!AppState.currentUser?.uid) {
                console.error('❌ No user logged in');
                showNotification('You must be logged in to delete workouts', 'error');
                return;
            }

            debugLog(`🗑️ Calling deleteDoc for users/${AppState.currentUser.uid}/workouts/${docId}`);
            const docRef = doc(db, 'users', AppState.currentUser.uid, 'workouts', docId);
            (await import('../data/workout-copies.js')).dropCopy(AppState.currentUser.uid, docId);
            await deleteDoc(docRef);
            debugLog('✅ Firebase delete successful');
            const { pastWorkoutsChanged } = await import('../data/data-manager.js');
            await pastWorkoutsChanged(AppState);

            // Verify the document is actually gone by trying to fetch it from server
            const { getDocs, collection, query, where } = await import('../data/firebase-config.js');

            // Force a fresh query from the server to verify deletion
            const workoutsRef = collection(db, 'users', AppState.currentUser.uid, 'workouts');
            const q = query(workoutsRef, where('__name__', '==', docId));
            const snapshot = await getDocs(q);

            if (!snapshot.empty) {
                console.error('❌ Document still exists after delete! Found', snapshot.size, 'docs');
                showNotification('Delete may not have saved — refresh to check', 'warning');
            } else {
                debugLog('✅ Verified: Document no longer exists on server');
            }

            // Close the modal first so user sees immediate feedback
            window.workoutHistory.closeWorkoutDetailModal();

            // Remove from local arrays immediately (Firestore cache may not refresh instantly)
            const beforeCount = window.workoutHistory.currentHistory.length;
            window.workoutHistory.currentHistory = window.workoutHistory.currentHistory.filter(
                (w) => w.id !== docId && w.docId !== docId
            );
            debugLog(
                `🗑️ Removed from local arrays: ${beforeCount} -> ${window.workoutHistory.currentHistory.length}`
            );

            // Refresh calendar display with updated local data
            debugLog('🔄 Refreshing calendar display...');
            await window.workoutHistory.loadCalendarWorkouts();
            window.workoutHistory.generateCalendarGrid();
            debugLog('✅ Calendar refreshed');
        } catch (error) {
            console.error('❌ Error deleting workout:', error);
            showNotification("Couldn't delete workout — try again", 'error');
        }
    }
};
