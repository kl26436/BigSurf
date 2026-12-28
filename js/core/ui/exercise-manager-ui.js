// Exercise Manager UI Module
// Handles the integrated exercise manager modal

import { AppState } from '../utils/app-state.js';
import { showNotification, escapeHtml, escapeAttr, openModal, closeModal, escapeJsArg } from './ui-helpers.js';
import { confirmSheet } from './confirm-sheet.js';
import { once } from './busy.js';
import { FirebaseWorkoutManager } from '../data/firebase-workout-manager.js';
import { countReassignmentImpact, reassignEquipment, loadAllWorkouts } from '../data/data-manager.js';
import { setBottomNavVisible, updateBottomNavActive, enterSection, forgetPage, isGoingBack, navigateBack, showExerciseDetail } from './navigation.js';
import { exerciseGridHtml, exerciseLine, exerciseTileHtml, holdHintHtml } from './exercise-grid.js';
import { addButtonHtml, doneAdding } from './add-to-workout.js';
import { openSheet, closeSheet } from './sheet.js';
import { confirmNewExercise } from './same-exercise-ui.js';
import { getExerciseName } from '../utils/workout-helpers.js';
import {
    BODY_PARTS as TAXONOMY_BODY_PARTS, BODY_PART_FOCUS, FOCUS_TAGS,
    canonicalBodyPart, findInLibrary, focusTagForBodyPart, labelsFor, movementChoices, movementLabel, normalizeBodyPart, nameMatches, namesDone, usualExercises, isLessCommon,
} from '../features/exercise-taxonomy.js';
import { inferPattern, PATTERNS } from '../features/movement-patterns.js';
import { guideNameMatches, loadGuideIndex } from '../features/exercise-guides.js';
import { groupOfMuscle, muscleKey, muscleName, MUSCLE_GROUPS } from '../features/muscle-map.js';
import { musclePicHtml } from './muscle-pictures.js';
import { usedOutsideLibrary, loggedExercises } from '../features/used-exercises.js';

let allExercises = [];
let filteredExercises = [];
let currentEditingExercise = null;
let workoutManager = null;
let selectedEquipmentId = null;
let selectedEquipmentData = null;
let editingEquipmentData = null; // For equipment editor modal
let editingEquipmentLocations = []; // Locations being edited
let currentBodyPartFilter = ''; // The body part that's on ('' = all)
let currentMuscleFilter = ''; // and one of its muscles
let openOn = null; // the muscle to open on, from another page
let currentEquipmentFilter = ''; // Current equipment filter
let exerciseGridDelegationSetup = false;

// Edit-section chip state (Phase F §1 rewrite — replaces <select> dropdowns)
let selectedBodyPart = 'Chest';
let selectedEquipmentType = 'Machine';
// LB-3/LB-4 — labels on the edit page. `selectedPattern` is the user's
// explicit Movement pick (null = use the suggestion inferred from the name);
// only an explicit pick is saved, so the equipment can still decide an
// unlabelled back extension.
let selectedTags = [];
let selectedPattern = null;
let showAllMovements = false;
let currentPatternFilter = ''; // Movement filter in the library list
let showLessCommon = false; // "Show more exercises" was tapped since the page opened
let lessCommonLeft = 0; // how many this filter leaves out
let movementOptions = []; // what the filter sheet offers
let equipmentChoices = [];

// LB-3 — the eight body parts from the one taxonomy. Calves / Abs are focus
// tags under Legs / Core now, not body parts of their own.
const BODY_PART_CHIP_CLASS = {
    Chest: 'cat-push', Back: 'cat-pull', Shoulders: 'cat-shoulders', Arms: 'cat-arms',
    Legs: 'cat-legs', Glutes: 'cat-legs', Core: 'cat-core', Cardio: 'cat-cardio',
};
const BODY_PARTS = TAXONOMY_BODY_PARTS.map((value) => ({ value, chipClass: BODY_PART_CHIP_CLASS[value] || '' }));

const EQUIPMENT_TYPES = ['Machine', 'Cable', 'Dumbbell', 'Barbell', 'Kettlebell', 'Band', 'Bodyweight'];

// Equipment type to icon mapping — the same glyphs the Equipment library
// uses, so a row reads the same in both libraries (Pocket Inventory).
const equipmentIcons = {
    Barbell: 'fa-grip-lines',
    Dumbbell: 'fa-dumbbell',
    Machine: 'fa-cogs',
    'Plate-Loaded': 'fa-cog',
    Selectorized: 'fa-th-list',
    Cable: 'fa-link',
    Kettlebell: 'fa-weight-hanging',
    Band: 'fa-ring',
    Bench: 'fa-couch',
    Rack: 'fa-archway',
    Cardio: 'fa-heart-pulse',
    Bodyweight: 'fa-person',
    default: 'fa-dumbbell',
};
// Get icon class for equipment type
function getEquipmentIcon(equipmentType) {
    return equipmentIcons[equipmentType] || equipmentIcons['default'];
}

// Open exercise manager section
export function openExerciseManager() {
    const section = document.getElementById('exercise-manager-section');
    if (section) {
        // SH-6 — one page system: the back stack remembers where we came from.
        enterSection('exercise-manager-section'); // also hides the logo bar

        // Keep bottom nav visible for consistency
        setBottomNavVisible(true);
        updateBottomNavActive('more');

        // Setup event delegation on the grid (once)
        if (!exerciseGridDelegationSetup) {
            const grid = document.getElementById('exercise-manager-grid');
            if (grid) {
                grid.addEventListener('click', (e) => {
                    // Check for edit button first (nested inside card)
                    const editEl = e.target.closest('[data-action="editExercise"]');
                    if (editEl) {
                        e.stopPropagation();
                        editExercise(editEl.dataset.exerciseId);
                        return;
                    }
                    const deleteEl = e.target.closest('[data-action="deleteExercise"]');
                    if (deleteEl) {
                        e.stopPropagation();
                        deleteExercise(deleteEl.dataset.exerciseId);
                        return;
                    }
                    const cardEl = e.target.closest('[data-action="exerciseCardClick"]');
                    if (cardEl) {
                        handleExerciseCardClick(cardEl.dataset.exerciseId);
                    }
                });
                exerciseGridDelegationSetup = true;
            }
        }

        // Back from an exercise: the search and the filters stay as they were.
        if (!isGoingBack()) {
            resetFilters();
            doneAdding();
            currentBodyPartFilter = groupOfMuscle(openOn) || '';
            currentMuscleFilter = openOn && MUSCLE_GROUPS[currentBodyPartFilter]?.length > 1 ? openOn : '';
            openOn = null;
        }
        renderMuscleRow();
        loadExercises();
    }
}

const listBody = () => document.getElementById('exercise-manager-grid')?.closest('.content-section-body');

function resetFilters() {
    currentBodyPartFilter = '';
    currentMuscleFilter = '';
    currentEquipmentFilter = '';
    currentPatternFilter = '';
    showLessCommon = false;
    const input = document.getElementById('exercise-search-input');
    if (input) input.value = '';
}

/**
 * The muscles as pictures. A body part opens into its own muscles: Back is
 * lats, upper back, traps and lower back. The first tile goes back to all.
 */
function renderMuscleRow() {
    const strip = document.getElementById('exercise-muscle-row');
    if (!strip) return;
    const pick = (value, label, on, handler, pic) => `
        <button type="button" class="muscle-pick${on ? ' active' : ''}" data-muscle="${value}" aria-pressed="${on}" onclick="${handler}('${value}')">${pic}${label}</button>`;
    const inside = MUSCLE_GROUPS[currentBodyPartFilter] || [];
    const opened = inside.length > 1;
    const wasAt = strip.dataset.opened === (opened ? currentBodyPartFilter : '') ? strip.scrollLeft : 0;
    strip.dataset.opened = opened ? currentBodyPartFilter : '';
    strip.innerHTML = opened
        ? pick('', 'All', false, 'selectBodyPartCategory', '<span class="muscle-pic"><i class="fas fa-chevron-left" aria-hidden="true"></i></span>')
            + pick(currentBodyPartFilter, currentBodyPartFilter, !currentMuscleFilter, 'selectBodyPartCategory', musclePicHtml(currentBodyPartFilter))
            + inside.filter(hasExercises).map(m => pick(m, muscleName(m), m === currentMuscleFilter, 'selectMuscle', musclePicHtml(m))).join('')
        : TAXONOMY_BODY_PARTS.map(g => pick(g, g, g === currentBodyPartFilter, 'selectBodyPartCategory', musclePicHtml(g))).join('');
    strip.scrollLeft = wasAt;
}

const hasExercises = (muscle) => browsable(allExercises).some(ex => ex._view.muscle === muscle && (showLessCommon || !ex.extra));

/** A body part tap ('' = all). One without muscles of its own turns off with a second tap. */
export function selectBodyPartCategory(bodyPart) {
    const again = bodyPart === currentBodyPartFilter && (MUSCLE_GROUPS[bodyPart] || []).length < 2;
    currentBodyPartFilter = again ? '' : bodyPart || '';
    currentMuscleFilter = '';
    renderMuscleRow();
    filterAndRenderExercises();
}

/** One muscle inside the body part; a second tap goes back to all of it. */
export function selectMuscle(muscle) {
    currentMuscleFilter = currentMuscleFilter === muscle ? '' : muscle;
    renderMuscleRow();
    filterAndRenderExercises();
}
window.selectMuscle = selectMuscle;

/** The library, showing one muscle. */
export function showMuscleExercises(muscle) {
    openOn = muscle;
    window.navigateTo('exercises');
}
window.showMuscleExercises = showMuscleExercises;

/** Filter by equipment type ('' = any). */
export function filterByEquipment(equipmentType) {
    currentEquipmentFilter = currentEquipmentFilter === equipmentType ? '' : (equipmentType || '');
    filterAndRenderExercises();
    renderFilterSheet();
}

// Filter and render exercises based on current filters
function filterAndRenderExercises({ keepPlace = false } = {}) {
    const searchTerm = document.getElementById('exercise-search-input')?.value.trim().toLowerCase() || '';
    const done = namesDone(AppState.workouts);
    // Browsing leaves the less common ones out until someone asks for them.
    const usual = (list) => (searchTerm || showLessCommon ? list : usualExercises(list, { done }));

    const inMuscle = filterLibraryExercises(searchTerm ? allExercises : browsable(allExercises), {
        search: searchTerm, bodyPart: currentBodyPartFilter, muscle: currentMuscleFilter, all: true,
    });
    // The filter sheet offers what this muscle and search have. A pick that's
    // no longer among them falls back to all.
    equipmentChoices = equipmentPresent(usual(inMuscle));
    if (currentEquipmentFilter && !equipmentChoices.includes(currentEquipmentFilter)) currentEquipmentFilter = '';
    const all = filterLibraryExercises(inMuscle, { equipmentType: currentEquipmentFilter, all: true });
    movementOptions = movementsPresent(usual(all));
    if (currentPatternFilter && !movementOptions.includes(currentPatternFilter)) currentPatternFilter = '';
    const matching = filterLibraryExercises(all, { pattern: currentPatternFilter, all: true });
    filteredExercises = usual(matching);
    lessCommonLeft = matching.length - filteredExercises.length;

    const filtersOn = !!(currentEquipmentFilter || currentPatternFilter);
    const button = document.getElementById('exercise-filter-btn');
    button?.classList.toggle('has-filter', filtersOn);
    button?.setAttribute('aria-label', filtersOn ? 'Filters, on' : 'Filters');
    renderExercises(searchTerm);
    // A changed filter/search is a new result set — jump back to the top so
    // the user isn't stranded mid-scroll over unrelated results.
    if (!keepPlace) listBody()?.scrollTo?.(0, 0);
}

/**
 * LB-3/LB-4 — the library list filter. Body part goes through the one
 * classifier (`canonicalBody`, set in loadExercises), never raw string
 * equality: a stored "Calves" shows under Legs, "Lower Back" under Back,
 * Glutes has its own chip. Search also matches the movement ("hinge").
 * @param {object[]} list - library rows as loadExercises maps them
 * @param {{search?:string, bodyPart?:string, muscle?:string, equipmentType?:string, pattern?:string}} f
 */
export function filterLibraryExercises(list, { search = '', bodyPart = '', muscle = '', equipmentType = '', pattern = '', done = null, all = false } = {}) {
    const term = String(search || '').toLowerCase();
    return usualExercises(list, { search, done, all }).filter((exercise) => {
        const view = exercise._view || {};
        const matchesSearch = !term
            || nameMatches(exercise, term)
            || guideNameMatches(exercise, term)
            || String(view.bodyPart || exercise.bodyPart || '').toLowerCase().includes(term)
            || String(view.movement || '').toLowerCase().includes(term)
            || String(exercise.equipmentType || '').toLowerCase().includes(term)
            || (exercise.tags || []).some((t) => String(t).toLowerCase() === term);
        // A face pull is filed under Back and trains the rear shoulders: it's in both.
        const matchesBodyPart = muscle ? view.muscle === muscle
            : !bodyPart || view.bodyPart === bodyPart || groupOfMuscle(view.muscle) === bodyPart;
        const matchesEquipment = !equipmentType || exercise.equipmentType === equipmentType;
        const matchesPattern = !pattern || view.pattern === pattern;
        return matchesSearch && matchesBodyPart && matchesEquipment && matchesPattern;
    });
}

/** The movement patterns present in a list, in vocabulary order. */
export function movementsPresent(list) {
    const present = new Set((list || []).map((ex) => ex._view?.pattern).filter(Boolean));
    return PATTERNS.filter((p) => present.has(p));
}

/** The equipment types present in a list, in the editor's order. */
function equipmentPresent(list) {
    const present = new Set(list.map(ex => ex.equipmentType).filter(Boolean));
    return [...EQUIPMENT_TYPES.filter(t => present.has(t)), ...[...present].filter(t => !EQUIPMENT_TYPES.includes(t)).sort()];
}

const FILTER_SHEET_ID = 'exercise-filter-sheet';
let filterSheet = null;

/** Movement and equipment, for when the muscle and a search aren't enough. */
export function openExerciseFilters() {
    filterSheet = openSheet({
        id: FILTER_SHEET_ID, title: 'Filters', bodyHTML: filterSheetBodyHTML(), footerHTML: filterSheetFooterHTML(),
        onClose: () => { filterSheet = null; },
    });
}

export function closeExerciseFilters() {
    closeSheet(FILTER_SHEET_ID);
}

export function clearExerciseFilters() {
    currentEquipmentFilter = '';
    currentPatternFilter = '';
    filterAndRenderExercises();
    renderFilterSheet();
}

function filterSheetBodyHTML() {
    const chip = (handler, on, value, label) => `
        <button type="button" class="chip chip--sm${on ? ' active' : ''}" aria-pressed="${on}"
                onclick="${handler}('${escapeJsArg(value)}')">${escapeHtml(label)}</button>`;
    const group = (title, handler, current, options) => `
        <div class="group-label">${title}</div>
        <div class="chips exercise-filter-chips">
            ${chip(handler, !current, '', 'Any')}${options.map(([v, label]) => chip(handler, current === v, v, label)).join('')}
        </div>`;
    return group('Movement', 'filterByMovement', currentPatternFilter, movementOptions.map(p => [p, movementLabel(p)]))
        + group('Equipment', 'filterByEquipment', currentEquipmentFilter, equipmentChoices.map(t => [t, t]));
}

function filterSheetFooterHTML() {
    const n = filteredExercises.length;
    const none = !currentEquipmentFilter && !currentPatternFilter;
    return `
        <button type="button" class="btn btn-secondary" onclick="clearExerciseFilters()" ${none ? 'disabled' : ''}>Clear</button>
        <button type="button" class="btn btn-primary exercise-filter-done" onclick="closeExerciseFilters()">Show ${n} exercise${n === 1 ? '' : 's'}</button>`;
}

/** After a pick, if the sheet is up. */
function renderFilterSheet() {
    filterSheet?.setBody(filterSheetBodyHTML());
    filterSheet?.setFooter(filterSheetFooterHTML());
}

/** "Show more exercises" at the end of the list. */
export function showLessCommonExercises() {
    showLessCommon = true;
    filterAndRenderExercises({ keepPlace: true });
}
window.showLessCommonExercises = showLessCommonExercises;

/** Movement filter tap ('' = any). */
export function filterByMovement(pattern) {
    currentPatternFilter = currentPatternFilter === pattern ? '' : (pattern || '');
    filterAndRenderExercises();
    renderFilterSheet();
}

/** Nothing matched inside the filters: look everywhere, with the same search. */
export function searchAllExercises() {
    currentBodyPartFilter = '';
    currentMuscleFilter = '';
    renderMuscleRow();
    clearExerciseFilters();
}

// Close exercise manager section. SH-6 — back goes where you came from (the
// live workout, the dashboard, the More menu's page…), not a fixed place.
export function closeExerciseManager() {
    window.editingFromActiveWorkout = false;
    navigateBack();
}

/**
 * One library exercise as the manager shows and edits it. LB-2: `tags` and
 * `pattern` ride along — dropping them here is what made every saved
 * override write `tags: []`. `_view` holds the computed labels (body part
 * through the one classifier, inferred movement); it's display-only and
 * never saved.
 */
export function toLibraryRow(exercise) {
    const row = {
        id: exercise.id || `ex_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`,
        name: getExerciseName(exercise),
        machine: exercise.machine || exercise.name,
        bodyPart: exercise.bodyPart || 'General',
        equipmentType: exercise.equipmentType || exercise.equipment || 'Machine',
        sets: exercise.sets || 3,
        reps: exercise.reps || 10,
        weight: exercise.weight ?? 50,
        ...(exercise.aka ? { aka: exercise.aka } : {}),
        ...(exercise.extra ? { extra: true, ...(exercise.like ? { like: exercise.like } : {}) } : {}),
        video: exercise.video || '',
        tags: Array.isArray(exercise.tags) ? [...exercise.tags] : [],
        pattern: PATTERNS.includes(exercise.pattern) ? exercise.pattern : null,
        equipment: exercise.equipment || null,
        equipmentLocation: exercise.equipmentLocation || null,
        isCustom: exercise.isCustom || false,
        isDefault: exercise.isDefault || false,
        isOverride: exercise.isOverride || false,
        ...(exercise.usedIn ? { usedIn: exercise.usedIn } : {}),
    };
    const labels = labelsFor(row);
    row._view = { bodyPart: labels.bodyPart, pattern: labels.pattern, movement: labels.movement, muscle: muscleKey(row.name, labels.bodyPart) };
    return row;
}

/** Browsing shows what's in a saved workout; a name that's only in the log comes up when searched for. */
const browsable = (rows) => rows.filter(r => r.usedIn !== 'log');

function libraryRows() {
    return [...AppState.exerciseDatabase, ...usedOutsideLibrary(AppState.exerciseDatabase, AppState.workoutPlans, AppState.workouts)].map(toLibraryRow);
}

// Load exercises from AppState
async function loadExercises() {
    // Initialize workout manager if needed
    if (!workoutManager) {
        workoutManager = new FirebaseWorkoutManager(AppState);
    }

    if (!AppState.exerciseDatabase || AppState.exerciseDatabase.length === 0) {
        allExercises = [];
        filteredExercises = [];
        renderExercises();
        return;
    }

    allExercises = libraryRows();
    renderMuscleRow();
    filterAndRenderExercises({ keepPlace: true });

    // The pictures, and the log if Home hasn't read it yet: how often
    // each one was done, and the exercises that are only in it.
    const hadPictures = !!document.querySelector('#exercise-manager-grid .ex-tile__pic img');
    const [pictures, workouts] = await Promise.all([
        hadPictures ? false : loadGuideIndex(),
        AppState.workouts?.length ? null : loadAllWorkouts(AppState),
    ]);
    if (workouts?.length) {
        AppState.workouts = workouts;
        allExercises = libraryRows();
    }
    if (pictures) renderMuscleRow();
    if (pictures || workouts?.length) filterAndRenderExercises({ keepPlace: true });
}

const isFavorite = (name) => (window.exerciseLibrary?.isFavorite?.(name) ? 1 : 0);

function exerciseTile(exercise, log) {
    return exerciseTileHtml(exercise.name, {
        line: exerciseLine(exercise, log),
        attrs: `data-action="exerciseCardClick" data-exercise-id="${escapeAttr(exercise.id)}"`,
        badge: isFavorite(exercise.name) ? '<i class="fas fa-star ex-tile__fav" role="img" aria-label="Favorite"></i>' : '',
        corner: addButtonHtml(exercise.name),
    });
}

// Render exercises to grid: the ones you do, most often first, then the rest A to Z.
function renderExercises(searchTerm = '') {
    const grid = document.getElementById('exercise-manager-grid');
    if (!grid) return;

    const more = lessCommonLeft > 0
        ? `<button type="button" class="btn btn-secondary btn-full" onclick="showLessCommonExercises()">Show more exercises (${lessCommonLeft})</button>`
        : '';
    if (filteredExercises.length === 0) {
        const narrowed = currentBodyPartFilter || currentEquipmentFilter || currentPatternFilter;
        grid.innerHTML = more || `
            <div class="exercise-empty-state">
                <i class="fas fa-dumbbell"></i>
                <p>No exercises found</p>
                ${narrowed ? '<button class="btn btn-secondary btn-sm" onclick="searchAllExercises()">Look in all exercises</button>' : ''}
                <button class="btn btn-secondary btn-sm" onclick="showAddExerciseModal()">
                    <i class="fas fa-plus"></i> Add exercise
                </button>
            </div>
        `;
        return;
    }

    const log = loggedExercises(AppState.exerciseDatabase, AppState.workouts);
    const timesOf = (ex) => log.get(ex.name.trim().toLowerCase())?.times || 0;
    const done = namesDone(AppState.workouts);
    const sorted = [...filteredExercises].sort((a, b) => isFavorite(b.name) - isFavorite(a.name)
        || timesOf(b) - timesOf(a)
        || Number(isLessCommon(a, done)) - Number(isLessCommon(b, done))
        || a.name.localeCompare(b.name));
    const group = (title, list) => (list.length
        ? `${title ? `<div class="group-label">${title}</div>` : ''}${exerciseGridHtml(list.map(ex => exerciseTile(ex, log)))}`
        : '');
    const yours = searchTerm ? [] : sorted.filter(timesOf);
    grid.innerHTML = holdHintHtml(sorted.map(ex => ex.name)) + (yours.length
        ? group('Ones you do', yours) + group('All the others', sorted.filter(ex => !timesOf(ex)))
        : group('', sorted)) + more;
}

/** A tap on a picture opens that exercise's page. Editing has its own button there. */
export function handleExerciseCardClick(exerciseId) {
    const exercise = allExercises.find(ex => ex.id === exerciseId);
    if (exercise) showExerciseDetail(exercise.name, 'how');
}

// Typing in the search box.
export function filterExerciseLibrary() {
    filterAndRenderExercises();
}

// Show add exercise section (full screen)
export function showAddExerciseModal() {
    currentEditingExercise = null;
    openEditExerciseSection(null);
}

// Open the edit exercise section (full screen, Phase F §1 spec-aligned)
export function openEditExerciseSection(exercise) {
    const section = document.getElementById('edit-exercise-section');
    if (!section) return;

    // Clear any previous selection state first
    selectedEquipmentId = null;
    selectedEquipmentData = null;

    // Resolve title + initial field values (null `exercise` = create mode)
    const isEdit = !!exercise;
    currentEditingExercise = isEdit ? exercise : null;

    let title = 'New exercise';
    if (isEdit) {
        if (exercise.isTemplateExercise) title = 'Edit workout exercise';
        else if (exercise.isOverride) title = 'Edit your version';
        else if (exercise.isDefault) title = 'Customize exercise';
        else title = 'Edit exercise';
    }

    // LB-3 — a legacy body part ("Calves", "Abs", "Lower Back") opens as one
    // of the eight plus its focus tag, and saves that way.
    const legacyFocus = focusTagForBodyPart(exercise?.bodyPart);
    selectedTags = [...new Set([...(Array.isArray(exercise?.tags) ? exercise.tags : []), ...(legacyFocus ? [legacyFocus] : [])])];
    selectedPattern = exercise && PATTERNS.includes(exercise.pattern) ? exercise.pattern : null;
    showAllMovements = false;

    const initial = {
        name: exercise?.name || '',
        bodyPart: (exercise && (normalizeBodyPart(exercise.bodyPart) || canonicalBodyPart(exercise))) || 'Chest',
        equipmentType: exercise?.equipmentType || 'Machine',
        sets: exercise?.sets ?? 3,
        reps: exercise?.reps ?? 10,
        weight: exercise?.weight ?? 50,
        notes: exercise?.notes || '',
        video: exercise?.video || '',
        equipmentVideo: exercise?.equipmentVideo || '',
    };
    selectedBodyPart = initial.bodyPart;
    selectedEquipmentType = initial.equipmentType;

    const showDelete = isEdit && !exercise.isTemplateExercise;

    section.innerHTML = renderEditExerciseMarkup(title, initial, showDelete);

    // Show the edit section. SH-6 — from the live workout the library is
    // only a pass-through, so the edit page replaces it in the back stack and
    // back returns straight to the workout.
    enterSection('edit-exercise-section', { replace: !!window.editingFromActiveWorkout });

    // Wire name-input validity listener
    const nameInput = document.getElementById('edit-exercise-name');
    if (nameInput) {
        nameInput.addEventListener('input', updateEditExerciseValidity);
        // The suggested Movement follows the name until the user picks one.
        nameInput.addEventListener('input', () => { if (!selectedPattern) renderMovementRow(); });
    }

    // Initial save-button state
    updateEditExerciseValidity();

    // Populate equipment list for THIS exercise (will pre-select if exercise has equipment)
    const exerciseName = isEdit && getExerciseName(exercise) ? getExerciseName(exercise) : null;
    populateEquipmentListForSection(exerciseName, exercise?.equipment, exercise?.equipmentLocation);

    // Focus name field for new-exercise flow
    if (!isEdit) nameInput?.focus();
}

function renderEditExerciseMarkup(title, v, showDelete) {
    const bpChips = BODY_PARTS.map(b => `
                    <div class="chip ${b.chipClass}${selectedBodyPart === b.value ? ' active' : ''}"
                         data-bp="${escapeAttr(b.value)}"
                         onclick="setExerciseBodyPart('${escapeJsArg(b.value)}')">${escapeHtml(b.value)}</div>`).join('');

    const eqChips = EQUIPMENT_TYPES.map(t => `
                    <div class="chip${selectedEquipmentType === t ? ' active' : ''}"
                         data-eqtype="${escapeAttr(t)}"
                         onclick="setExerciseEquipmentType('${escapeJsArg(t)}')"><i class="fas ${getEquipmentIcon(t)}"></i> ${escapeHtml(t)}</div>`).join('');

    return `
        <div class="page-header">
            <div class="page-header__left">
                <button class="page-header__back" aria-label="Go back" onclick="closeEditExerciseSection()">
                    <i class="fas fa-chevron-left"></i>
                </button>
                <div class="page-header__title">${escapeHtml(title)}</div>
            </div>
        </div>

        <div class="content-section-body edit-exercise-body">
            <div class="field">
                <div class="field-label">Name</div>
                <input id="edit-exercise-name" class="field-input" type="text" required
                       placeholder="Bench press" value="${escapeAttr(v.name)}">
            </div>

            <div class="field">
                <div class="field-label">Body part</div>
                <div class="chips" id="edit-ex-bp-row">${bpChips}
                </div>
            </div>

            <div class="field${focusChoices().length ? '' : ' hidden'}" id="edit-ex-focus-field">
                <div class="field-label">Focus <span class="field-label__hint">(optional)</span></div>
                <div class="chips" id="edit-ex-focus-row">${focusChipsHTML()}</div>
            </div>

            <div class="field">
                <div class="field-label">Movement <span class="field-label__hint">(optional)</span></div>
                <div class="chips" id="edit-ex-move-row">${movementChipsHTML(v.name)}</div>
                <div class="field-helper" id="edit-ex-move-hint">${escapeHtml(movementHint(v.name))}</div>
            </div>

            <div class="field">
                <div class="field-label">Equipment type</div>
                <div class="chips" id="edit-ex-eqtype-row">${eqChips}
                </div>
            </div>

            <div class="field">
                <div class="field-label">Default sets &amp; reps</div>
                <div class="stepper-card">
                    <div class="stepper-row">
                        <div class="stepper-label">Sets</div>
                        <div class="stepper" data-field="edit-exercise-sets">
                            <button type="button" onclick="adjustExerciseStepper('edit-exercise-sets', -1, 1, 10)">−</button>
                            <input id="edit-exercise-sets" type="number" inputmode="numeric" min="1" max="10" value="${v.sets}">
                            <button type="button" onclick="adjustExerciseStepper('edit-exercise-sets', 1, 1, 10)">+</button>
                        </div>
                    </div>
                    <div class="stepper-row">
                        <div class="stepper-label">Reps</div>
                        <div class="stepper" data-field="edit-exercise-reps">
                            <button type="button" onclick="adjustExerciseStepper('edit-exercise-reps', -1, 1, 50)">−</button>
                            <input id="edit-exercise-reps" type="number" inputmode="numeric" min="1" max="50" value="${v.reps}">
                            <button type="button" onclick="adjustExerciseStepper('edit-exercise-reps', 1, 1, 50)">+</button>
                        </div>
                    </div>
                </div>
            </div>

            <div class="field">
                <div class="field-label">Starting weight <span class="field-label__hint">(${AppState.globalUnit || 'lbs'})</span></div>
                <input id="edit-exercise-weight" class="field-input" type="number"
                       inputmode="decimal" min="0" max="1000" value="${v.weight}">
            </div>

            <div class="sec-head sec-head--toggle" onclick="toggleEditExerciseMore()" id="edit-ex-more-head">
                <h3>More details</h3>
                <i class="fas fa-chevron-down sec-head__chev"></i>
            </div>
            <div class="edit-ex-more hidden" id="edit-ex-more">
                <div class="field">
                    <div class="field-label">Notes</div>
                    <textarea id="edit-exercise-notes" class="field-input"
                              placeholder="Form cues, range of motion, etc.">${escapeHtml(v.notes)}</textarea>
                </div>
                <div class="field">
                    <div class="field-label">Form video URL <span class="field-label__hint">(optional)</span></div>
                    <input id="edit-exercise-video" class="field-input" type="url"
                           placeholder="Paste a video link" value="${escapeAttr(v.video)}">
                </div>
            </div>

            <div class="sec-head"><h3>Your equipment <span class="count">(optional)</span></h3></div>
            <div class="field-helper">Equipment you use for this specific exercise.</div>

            <div id="edit-selected-equipment" class="edit-selected-equipment hidden">
                <i class="fas fa-check-circle"></i>
                <span id="edit-selected-equipment-text"></span>
                <button type="button" class="exlib-clear-btn" onclick="clearSelectedEquipment()" aria-label="Clear selection">
                    <i class="fas fa-times"></i>
                </button>
            </div>

            <h4 class="edit-subsection-title">Saved for this exercise</h4>
            <div id="edit-equipment-list" class="edit-equipment-list">
                <div class="edit-equipment-empty">No equipment saved for this exercise</div>
            </div>

            <button type="button" class="exlib-add-btn" onclick="addEquipmentForExerciseFromCatalog()">
                <i class="fas fa-plus"></i> Add equipment
            </button>

            <div id="delete-exercise-container" class="danger-action-row ${showDelete ? '' : 'hidden'}">
                <button type="button" class="danger-action-btn" onclick="deleteExerciseFromSection()">
                    <i class="fas fa-trash"></i> Delete exercise
                </button>
            </div>
        </div>

        <div class="page-footer">
            <button type="button" id="edit-ex-save-footer" class="btn btn-primary" onclick="saveExerciseFromSection()" disabled>
                <i class="fas fa-check"></i> Save exercise
            </button>
        </div>
    `;
}

// Close the edit exercise section
export function closeEditExerciseSection() {
    // SH-6 — back to wherever the edit page was opened from (the library,
    // or straight to the live workout — see openEditExerciseSection).
    window.editingFromActiveWorkout = false;
    navigateBack();

    currentEditingExercise = null;
    selectedEquipmentId = null;
    selectedEquipmentData = null;
}

// --- Create/Edit Exercise form interactions (Phase F §1) -------------------

export function setExerciseBodyPart(value) {
    selectedBodyPart = value;
    const row = document.getElementById('edit-ex-bp-row');
    if (!row) return;
    row.querySelectorAll('.chip').forEach((chip) => {
        chip.classList.toggle('active', chip.dataset.bp === value);
    });
    renderFocusRow();
    renderMovementRow();
    updateEditExerciseValidity();
}

// --- LB-3 focus tags / LB-4 movement on the edit page ------------------------

function editFormName(fallback = '') {
    return document.getElementById('edit-exercise-name')?.value.trim() ?? fallback;
}

/** The movement the name (+ focus tags) suggests when nothing is picked. */
export function suggestedMovement(name, tags = []) {
    return inferPattern({ name, tags });
}

/** The movement the form will show as chosen: the explicit pick, else the suggestion. */
function effectiveMovement(name) {
    return selectedPattern || suggestedMovement(name, selectedTags);
}

/** Focus tags offered for the selected body part, plus any already on the exercise. */
function focusChoices() {
    const offered = BODY_PART_FOCUS[selectedBodyPart] || [];
    const held = selectedTags.filter((t) => FOCUS_TAGS.includes(t) && !offered.includes(t));
    return [...offered, ...held];
}

function focusChipsHTML() {
    return focusChoices().map((tag) => {
        const on = selectedTags.includes(tag);
        const label = tag.charAt(0).toUpperCase() + tag.slice(1);
        return `<button type="button" class="chip${on ? ' active' : ''}" data-focus="${escapeAttr(tag)}"
                        aria-pressed="${on}" onclick="toggleExerciseFocusTag('${escapeJsArg(tag)}')">${escapeHtml(label)}</button>`;
    }).join('');
}

function movementChipsHTML(name) {
    const current = effectiveMovement(name);
    const choices = movementChoices(selectedBodyPart, current, { all: showAllMovements });
    const chips = choices.map((p) => {
        const on = current === p;
        return `<button type="button" class="chip${on ? ' active' : ''}" data-move="${escapeAttr(p)}"
                        aria-pressed="${on}" onclick="setExerciseMovement('${escapeJsArg(p)}')">${escapeHtml(movementLabel(p))}</button>`;
    }).join('');
    const more = !showAllMovements && choices.length < PATTERNS.length
        ? '<button type="button" class="chip" onclick="showAllExerciseMovements()">More…</button>'
        : '';
    return chips + more;
}

function movementHint(name) {
    if (selectedPattern) return 'Tap it again to go back to the suggestion.';
    if (suggestedMovement(name, selectedTags)) return 'Suggested from the name — tap another to change it.';
    return 'Pick one so this exercise counts toward your movement balance.';
}

function renderFocusRow() {
    const field = document.getElementById('edit-ex-focus-field');
    const row = document.getElementById('edit-ex-focus-row');
    if (!field || !row) return;
    field.classList.toggle('hidden', focusChoices().length === 0);
    row.innerHTML = focusChipsHTML();
}

function renderMovementRow() {
    const row = document.getElementById('edit-ex-move-row');
    if (!row) return;
    const name = editFormName();
    row.innerHTML = movementChipsHTML(name);
    const hint = document.getElementById('edit-ex-move-hint');
    if (hint) hint.textContent = movementHint(name);
}

/** Focus tag chip — toggles the tag on the exercise (multi-select). */
export function toggleExerciseFocusTag(tag) {
    selectedTags = selectedTags.includes(tag)
        ? selectedTags.filter((t) => t !== tag)
        : [...selectedTags, tag];
    renderFocusRow();
    if (!selectedPattern) renderMovementRow();
}

/** Movement chip — an explicit pick; tapping the picked chip again clears it. */
export function setExerciseMovement(pattern) {
    if (!PATTERNS.includes(pattern)) return;
    selectedPattern = selectedPattern === pattern ? null : pattern;
    renderMovementRow();
}

export function showAllExerciseMovements() {
    showAllMovements = true;
    renderMovementRow();
}

/**
 * The label fields a save writes (LB-2/LB-3/LB-4): one of the eight body
 * parts, the tags (focus tags edited, every other tag kept), and the
 * Movement only when the user picked one — null means "infer it", so the
 * machine can still decide an unlabelled back extension.
 */
export function labelFieldsForSave({ bodyPart, tags, pattern }) {
    return {
        bodyPart: normalizeBodyPart(bodyPart) || 'Chest',
        tags: [...new Set((tags || []).map((t) => String(t).toLowerCase()))],
        pattern: PATTERNS.includes(pattern) ? pattern : null,
    };
}

export function setExerciseEquipmentType(value) {
    selectedEquipmentType = value;
    const row = document.getElementById('edit-ex-eqtype-row');
    if (!row) return;
    row.querySelectorAll('.chip').forEach((chip) => {
        chip.classList.toggle('active', chip.dataset.eqtype === value);
    });
    updateEditExerciseValidity();
}

export function adjustExerciseStepper(inputId, delta, min, max) {
    const input = document.getElementById(inputId);
    if (!input) return;
    const current = parseInt(input.value, 10);
    const base = Number.isNaN(current) ? min : current;
    const next = Math.max(min, Math.min(max, base + delta));
    input.value = String(next);
    input.dispatchEvent(new Event('change'));
}

export function toggleEditExerciseMore() {
    const body = document.getElementById('edit-ex-more');
    const head = document.getElementById('edit-ex-more-head');
    if (!body || !head) return;
    const isOpen = !body.classList.contains('hidden');
    body.classList.toggle('hidden');
    head.classList.toggle('sec-head--open', !isOpen);
}

function updateEditExerciseValidity() {
    const name = document.getElementById('edit-exercise-name')?.value.trim() || '';
    const valid = name.length > 0 && !!selectedBodyPart && !!selectedEquipmentType;
    // One save button (footer). The old header "Save" was a duplicate exit —
    // two identical actions, one of them dressed as page chrome.
    const footer = document.getElementById('edit-ex-save-footer');
    if (footer) footer.disabled = !valid;
}

// Populate location datalist with all saved gym locations
async function populateLocationDatalist() {
    const datalist = document.getElementById('edit-equipment-location-list');
    if (!datalist) return;

    // Ensure workoutManager is initialized
    if (!workoutManager) {
        workoutManager = new FirebaseWorkoutManager(AppState);
    }

    try {
        // Get all user locations from Firebase
        const locations = await workoutManager.getUserLocations();

        // Also get locations from all equipment
        const allEquipment = await workoutManager.getUserEquipment();
        const equipmentLocations = new Set();
        allEquipment.forEach((eq) => {
            if (eq.locations && Array.isArray(eq.locations)) {
                eq.locations.forEach((loc) => equipmentLocations.add(loc));
            }
        });

        // Combine gym locations and equipment locations
        const allLocations = new Set([...locations.map((loc) => loc.name), ...equipmentLocations]);

        // Populate datalist
        datalist.innerHTML = Array.from(allLocations)
            .sort()
            .map((name) => `<option value="${escapeAttr(name)}">`)
            .join('');
    } catch (error) {
        console.error('❌ Error loading locations for datalist:', error);
        datalist.innerHTML = '';
    }
}

// Populate equipment list for the full-screen edit section
// Only shows equipment that has been used with this specific exercise
async function populateEquipmentListForSection(
    exerciseName = null,
    preselectedEquipment = null,
    preselectedLocation = null
) {
    if (!workoutManager) {
        workoutManager = new FirebaseWorkoutManager(AppState);
    }

    const listEl = document.getElementById('edit-equipment-list');
    const selectedDisplay = document.getElementById('edit-selected-equipment');

    // Reset selection state
    selectedEquipmentId = null;
    selectedEquipmentData = null;
    if (selectedDisplay) selectedDisplay.classList.add('hidden');

    try {
        // Populate location datalist with all saved gym locations
        await populateLocationDatalist();

        // Only get equipment associated with THIS exercise
        let exerciseEquipment = [];
        if (exerciseName) {
            exerciseEquipment = await workoutManager.getEquipmentForExercise(exerciseName);
        }

        if (!listEl) return;

        if (exerciseEquipment.length === 0) {
            listEl.innerHTML = '<div class="edit-equipment-empty">No equipment saved for this exercise</div>';
            return;
        }

        listEl.innerHTML = exerciseEquipment
            .map((eq) => {
                const locationsList = Array.isArray(eq.locations) ? eq.locations : [];
                const locationDisplay = locationsList.length > 0 ? locationsList.join(', ') : '';

                return `
            <div class="row-card edit-equipment-item" data-equipment-id="${escapeAttr(eq.id)}" data-name="${escapeAttr(eq.name)}"
                 data-location="${escapeAttr(locationDisplay)}" data-equipment-json='${JSON.stringify(eq).replace(/'/g, '&#39;').replace(/</g, '&lt;')}'>
                <div class="edit-equipment-item-info">
                    <div class="edit-equipment-item-name">${escapeHtml(eq.name)}</div>
                    ${locationDisplay ? `<div class="edit-equipment-item-location">${escapeHtml(locationDisplay)}</div>` : ''}
                </div>
                <button type="button" class="edit-equipment-item-edit" data-equipment-id="${escapeAttr(eq.id)}" title="Edit equipment" aria-label="Edit equipment">
                    <i class="fas fa-pen"></i>
                </button>
            </div>
        `;
            })
            .join('');

        // Add click handlers for selection
        listEl.querySelectorAll('.edit-equipment-item').forEach((item) => {
            item.addEventListener('click', (e) => {
                if (e.target.closest('.edit-equipment-item-edit')) return;
                selectEquipmentItemForSection(item);
            });
        });

        // Add click handlers for edit buttons
        listEl.querySelectorAll('.edit-equipment-item-edit').forEach((btn) => {
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                const item = btn.closest('.edit-equipment-item');
                const equipmentJson = item.dataset.equipmentJson;
                try {
                    const equipment = JSON.parse(equipmentJson.replace(/&#39;/g, "'"));
                    // Route to the equipment library detail view so the user
                    // edits brand/line/function/equipmentType/baseWeight in
                    // one place. Falls back to the legacy editor if the library
                    // can't load (e.g., equipment without an id).
                    if (equipment?.id) {
                        editEquipmentInLibrary(equipment.id);
                    } else {
                        openEquipmentEditor(equipment);
                    }
                } catch (err) {
                    console.error('Error parsing equipment data:', err);
                }
            });
        });

        // Pre-select equipment if editing an exercise with equipment
        if (preselectedEquipment) {
            const matchingItem = listEl.querySelector(
                `.edit-equipment-item[data-name="${preselectedEquipment}"]${preselectedLocation ? `[data-location="${preselectedLocation}"]` : ''}`
            );
            if (matchingItem) {
                selectEquipmentItemForSection(matchingItem);
            }
        }
    } catch (error) {
        console.error('❌ Error populating equipment list:', error);
        if (listEl) {
            listEl.innerHTML = '<div class="edit-equipment-empty">Error loading equipment</div>';
        }
    }
}

// Select an equipment item (for section)
function selectEquipmentItemForSection(item) {
    const listEl = document.getElementById('edit-equipment-list');
    const selectedDisplay = document.getElementById('edit-selected-equipment');
    const selectedText = document.getElementById('edit-selected-equipment-text');

    // Clear previous selection
    listEl?.querySelectorAll('.edit-equipment-item').forEach((i) => i.classList.remove('selected'));

    // Mark as selected
    item.classList.add('selected');

    // Store selection data
    selectedEquipmentId = item.dataset.equipmentId;
    selectedEquipmentData = {
        name: item.dataset.name,
        location: item.dataset.location || null,
    };

    // Update display
    if (selectedDisplay && selectedText) {
        const displayText = selectedEquipmentData.location
            ? `${selectedEquipmentData.name} @ ${selectedEquipmentData.location}`
            : selectedEquipmentData.name;
        selectedText.textContent = displayText;
        selectedDisplay.classList.remove('hidden');
    }

    // Clear the "add new" inputs since we selected existing
    const nameInput = document.getElementById('edit-equipment-name');
    const locationInput = document.getElementById('edit-equipment-location');
    if (nameInput) nameInput.value = '';
    if (locationInput) locationInput.value = '';
}

// Clear selected equipment (works with full-screen edit section)
export function clearSelectedEquipment() {
    const listEl = document.getElementById('edit-equipment-list');
    const selectedDisplay = document.getElementById('edit-selected-equipment');

    // Clear selection state
    selectedEquipmentId = null;
    selectedEquipmentData = null;

    // Clear visual selection
    listEl?.querySelectorAll('.edit-equipment-item').forEach((i) => i.classList.remove('selected'));

    // Hide display
    if (selectedDisplay) selectedDisplay.classList.add('hidden');
}

/**
 * Open the catalog-aware Add Equipment flow from the exercise editor.
 * Routes to the equipment library section so the user picks brand → line →
 * function (with auto-fill from the catalog), then comes back to the exercise
 * editor with the new equipment auto-assigned to this exercise.
 */
export async function addEquipmentForExerciseFromCatalog() {
    const exerciseName =
        currentEditingExercise?.name ||
        currentEditingExercise?.machine ||
        document.getElementById('edit-exercise-name')?.value.trim() ||
        null;

    if (!exerciseName) {
        showNotification('Enter exercise name first', 'warning');
        document.getElementById('edit-exercise-name')?.focus();
        return;
    }

    if (!document.getElementById('equipment-library-section')) return;
    const { showAddEquipmentFlow } = await import('./equipment-library-ui.js');

    // SH-6 — the library is just the next page: its back / save returns here
    // via navigateBack, and the edit-exercise route refreshes the equipment
    // list (resumeEditExerciseSection) so the new piece shows up assigned.
    enterSection('equipment-library-section');
    showAddEquipmentFlow({ assignToExercise: exerciseName, fromElsewhere: true });
}

/**
 * Open the equipment library's detail/edit view for an existing piece of
 * equipment, with returnTo wired so the back/Done button comes back here.
 * Replaces the legacy openEquipmentEditor (which only edited name + locations
 * + videos and was missing brand/line/function/equipmentType/baseWeight).
 */
export async function editEquipmentInLibrary(equipmentId) {
    if (!equipmentId) return;
    if (!document.getElementById('equipment-library-section')) return;
    const { openEquipmentDetail } = await import('./equipment-library-ui.js');

    // SH-6 — see addEquipmentForExerciseFromCatalog: back returns here.
    enterSection('equipment-library-section');
    await openEquipmentDetail(equipmentId, { fromElsewhere: true });
}

/**
 * SH-6 — the edit page shown again by going back to it (from the equipment
 * library or editor): its equipment may have changed, so refresh the list.
 */
export async function resumeEditExerciseSection() {
    const name =
        currentEditingExercise?.name ||
        currentEditingExercise?.machine ||
        document.getElementById('edit-exercise-name')?.value.trim() ||
        null;
    if (name) await populateEquipmentListForSection(name);
}

// Add equipment to list instantly (from the Add Equipment button in full-screen section)
export function addEquipmentToList() {
    return once('exercise-add-equipment', addEquipmentToListNow);
}

async function addEquipmentToListNow() {
    const nameInput = document.getElementById('edit-equipment-name');
    const locationInput = document.getElementById('edit-equipment-location');
    const videoInput = document.getElementById('edit-equipment-video');

    const equipmentName = nameInput?.value.trim();
    let locationName = locationInput?.value.trim();
    const videoUrl = videoInput?.value.trim();

    if (!equipmentName) {
        showNotification('Enter an equipment name', 'warning');
        nameInput?.focus();
        return;
    }

    // Auto-fill location from active workout session if not provided
    if (!locationName && window.getSessionLocation) {
        const sessionLocation = window.getSessionLocation();
        if (sessionLocation) {
            locationName = sessionLocation;
        }
    }

    // Get the current exercise name
    const exerciseName =
        currentEditingExercise?.name ||
        currentEditingExercise?.machine ||
        document.getElementById('edit-exercise-name')?.value.trim() ||
        null;

    if (!exerciseName) {
        showNotification('Enter exercise name first', 'warning');
        document.getElementById('edit-exercise-name')?.focus();
        return;
    }

    try {
        if (!workoutManager) {
            workoutManager = new FirebaseWorkoutManager(AppState);
        }

        // Save the new equipment AND associate it with this exercise (including video)
        const equipment = await workoutManager.getOrCreateEquipment(
            equipmentName,
            locationName,
            exerciseName,
            videoUrl
        );

        // If we're in an active workout with a location, also add that location to the equipment
        if (equipment && equipment.id && window.getSessionLocation) {
            const sessionLocation = window.getSessionLocation();
            if (sessionLocation) {
                await workoutManager.addLocationToEquipment(equipment.id, sessionLocation);
            }
        }

        // Clear the input fields
        if (nameInput) nameInput.value = '';
        if (locationInput) locationInput.value = '';
        if (videoInput) videoInput.value = '';

        // Refresh the list and auto-select the new equipment
        await populateEquipmentListForSection(exerciseName, equipmentName, locationName);

        // Silent success - equipment appears in list immediately
    } catch (error) {
        console.error('❌ Error adding equipment:', error);
        showNotification('Error adding equipment', 'error');
    }
}

// Close add exercise modal
export function closeAddExerciseModal() {
    const modal = document.getElementById('add-exercise-modal');
    if (modal) closeModal(modal);
    currentEditingExercise = null;

    // If we were editing from active workout, close the entire exercise manager
    if (window.editingFromActiveWorkout) {
        closeExerciseManager();
    }
}

/** Edit, on an exercise's own page. That page can be open without the library having been. */
export function editExerciseNamed(name) {
    const inLibrary = findInLibrary(name, AppState.exerciseDatabase);
    if (!inLibrary) return;
    allExercises = libraryRows();
    const called = getExerciseName(inLibrary);
    openEditExerciseSection(allExercises.find(ex => ex.name === called && !ex.usedIn) || null);
}
window.editExerciseNamed = editExerciseNamed;

// Edit exercise - opens full-screen edit section
export function editExercise(exerciseId) {
    const exercise = allExercises.find((ex) => ex.id === exerciseId);
    if (!exercise) return;

    openEditExerciseSection(exercise);
}

// Save exercise
export function saveExercise(event) {
    event.preventDefault(); // on every tap, or the form reloads the page
    return once('exercise-save', saveExerciseNow);
}

async function saveExerciseNow() {
    // Get equipment from EITHER selected item OR new input fields
    let equipmentName = '';
    let locationName = '';

    if (selectedEquipmentData) {
        // Use selected equipment from list
        equipmentName = selectedEquipmentData.name;
        locationName = selectedEquipmentData.location || '';
    } else {
        // Check for new equipment entry
        equipmentName = document.getElementById('new-exercise-machine-name')?.value.trim() || '';
        locationName = document.getElementById('new-exercise-location')?.value.trim() || '';
    }

    const formData = {
        name: document.getElementById('new-exercise-name')?.value.trim() || '',
        bodyPart: document.getElementById('new-exercise-body-part')?.value || 'Chest',
        equipmentType: document.getElementById('new-exercise-equipment')?.value || 'Machine',
        sets: parseInt(document.getElementById('new-exercise-sets')?.value) || 3,
        reps: parseInt(document.getElementById('new-exercise-reps')?.value) || 10,
        weight: parseInt(document.getElementById('new-exercise-weight')?.value) || 0,
        video: document.getElementById('new-exercise-video')?.value.trim() || '',
        equipment: equipmentName || null,
        equipmentLocation: locationName || null,
    };

    if (!formData.name) {
        showNotification('Add an exercise name', 'warning');
        return;
    }

    if (!currentEditingExercise && !(await confirmNewExercise(formData.name))) return;

    try {
        // Save to Firebase using FirebaseWorkoutManager
        if (!workoutManager) {
            workoutManager = new FirebaseWorkoutManager(AppState);
        }

        const isEditing = !!currentEditingExercise;

        if (isEditing) {
            // Merge with existing exercise data
            const exerciseToSave = {
                ...currentEditingExercise,
                ...formData,
                id: currentEditingExercise.id,
            };
            delete exerciseToSave._view; // display-only labels, never stored
            await workoutManager.saveUniversalExercise(exerciseToSave, true);
        } else {
            // New exercise
            await workoutManager.saveCustomExercise(formData, false);
        }

        // If new equipment was entered (not selected from list), save it
        if (equipmentName && !selectedEquipmentData) {
            await workoutManager.getOrCreateEquipment(equipmentName, locationName, formData.name);
        }

        // Silent success - UI updates are self-evident
        closeAddExerciseModal();

        // Refresh AppState exercise database
        AppState.exerciseDatabase = await workoutManager.getExerciseLibrary();

        // Refresh exercise manager section if visible
        const managerSection = document.getElementById('exercise-manager-section');
        if (managerSection && !managerSection.classList.contains('hidden')) {
            await loadExercises();
        }

        // Also refresh the exercise-library-section if it's open (used in workout management)
        const libraryModal = document.getElementById('exercise-library-section');
        if (libraryModal && (libraryModal.open || !libraryModal.classList.contains('hidden'))) {
            // Dispatch custom event to trigger refresh in workout-management-ui
            window.dispatchEvent(new CustomEvent('exerciseLibraryUpdated'));
        }
    } catch (error) {
        console.error('❌ Error saving exercise:', error);
        showNotification("Couldn't save exercise — try again", 'error');
    }
}

/** Branch-specific confirm-sheet options for hide / revert / delete. */
function buildDeleteExerciseConfirm(exercise) {
    if (exercise.isDefault && !exercise.isOverride) {
        return {
            title: `Hide "${exercise.name}" from your library?`,
            message: 'You can unhide it later if needed.',
            confirmLabel: 'Hide exercise',
            cancelLabel: 'Keep exercise',
        };
    }
    if (exercise.isOverride) {
        return {
            title: `Revert "${exercise.name}" to the default version?`,
            message: 'Your custom changes will be removed.',
            confirmLabel: 'Revert exercise',
            cancelLabel: 'Keep changes',
            destructive: true,
        };
    }
    return {
        title: `Delete "${exercise.name}" from your library?`,
        message: "This can't be undone.",
        confirmLabel: 'Delete exercise',
        cancelLabel: 'Keep exercise',
        destructive: true,
    };
}

// Delete exercise
export async function deleteExercise(exerciseId) {
    const exercise = allExercises.find((ex) => ex.id === exerciseId);
    if (!exercise) return;

    const confirmed = await confirmSheet(buildDeleteExerciseConfirm(exercise));

    if (confirmed) {
        try {
            // Initialize workout manager if needed
            if (!workoutManager) {
                workoutManager = new FirebaseWorkoutManager(AppState);
            }

            // Delete from Firebase using universal delete method
            await workoutManager.deleteUniversalExercise(exerciseId, exercise);

            showNotification(
                exercise.isCustom
                    ? 'Exercise deleted'
                    : exercise.isOverride
                      ? 'Reverted to default'
                      : 'Exercise hidden',
                'success'
            );

            // Refresh AppState exercise database
            AppState.exerciseDatabase = await workoutManager.getExerciseLibrary();
            await loadExercises();
        } catch (error) {
            console.error('❌ Error deleting exercise:', error);
            showNotification("Couldn't update exercise — try again", 'error');
        }
    }
}

// Delete exercise from full-screen section
export async function deleteExerciseFromSection() {
    if (!currentEditingExercise) {
        showNotification('No exercise selected', 'error');
        return;
    }

    const exercise = currentEditingExercise;
    const confirmed = await confirmSheet(buildDeleteExerciseConfirm(exercise));

    if (confirmed) {
        try {
            // Initialize workout manager if needed
            if (!workoutManager) {
                workoutManager = new FirebaseWorkoutManager(AppState);
            }

            // Delete from Firebase using universal delete method
            await workoutManager.deleteUniversalExercise(exercise.id, exercise);

            showNotification(
                exercise.isCustom
                    ? 'Exercise deleted'
                    : exercise.isOverride
                      ? 'Reverted to default'
                      : 'Exercise hidden',
                'success'
            );

            // Refresh AppState exercise database
            AppState.exerciseDatabase = await workoutManager.getExerciseLibrary();
            await loadExercises();

            // Its page has nothing to show once it's hidden or deleted: go back past it.
            if (!exercise.isOverride) forgetPage('exercise-detail');
            closeEditExerciseSection();
        } catch (error) {
            console.error('❌ Error deleting exercise:', error);
            showNotification("Couldn't update exercise — try again", 'error');
        }
    }
}

// Save exercise from full-screen section
export function saveExerciseFromSection() {
    return once('exercise-save', saveExerciseFromSectionNow, { button: document.getElementById('edit-ex-save-footer'), label: 'Saving…' });
}

async function saveExerciseFromSectionNow() {
    // Get equipment from EITHER selected item OR new input fields
    let equipmentName = '';
    let locationName = '';

    if (selectedEquipmentData) {
        // Use selected equipment from list
        equipmentName = selectedEquipmentData.name;
        locationName = selectedEquipmentData.location || '';
    } else {
        // Check for new equipment entry (not yet added to list)
        const newEquipName = document.getElementById('edit-equipment-name')?.value.trim() || '';
        const newLocName = document.getElementById('edit-equipment-location')?.value.trim() || '';
        if (newEquipName) {
            equipmentName = newEquipName;
            locationName = newLocName;
        }
    }

    const formData = {
        name: document.getElementById('edit-exercise-name')?.value.trim() || '',
        // LB-3/LB-4 — one of the eight body parts, focus tags, and the
        // Movement only when picked (null = infer it).
        ...labelFieldsForSave({ bodyPart: selectedBodyPart, tags: selectedTags, pattern: selectedPattern }),
        equipmentType: selectedEquipmentType || 'Machine',
        sets: parseInt(document.getElementById('edit-exercise-sets')?.value) || 3,
        reps: parseInt(document.getElementById('edit-exercise-reps')?.value) || 10,
        weight: parseInt(document.getElementById('edit-exercise-weight')?.value) || 0,
        notes: document.getElementById('edit-exercise-notes')?.value.trim() || '',
        video: document.getElementById('edit-exercise-video')?.value.trim() || '',
        equipment: equipmentName || null,
        equipmentLocation: locationName || null,
        equipmentVideo: document.getElementById('edit-equipment-video')?.value.trim() || null,
    };

    if (!formData.name) {
        showNotification('Add an exercise name', 'warning');
        document.getElementById('edit-exercise-name')?.focus();
        return;
    }

    if (!currentEditingExercise && !(await confirmNewExercise(formData.name))) return;

    try {
        // Save to Firebase using FirebaseWorkoutManager
        if (!workoutManager) {
            workoutManager = new FirebaseWorkoutManager(AppState);
        }

        const isEditing = !!currentEditingExercise;

        if (isEditing) {
            // Merge with existing exercise data
            const exerciseToSave = {
                ...currentEditingExercise,
                ...formData,
                id: currentEditingExercise.id,
            };
            delete exerciseToSave._view; // display-only labels, never stored
            await workoutManager.saveUniversalExercise(exerciseToSave, true);
        } else {
            // New exercise
            await workoutManager.saveCustomExercise(formData, false);
        }

        // If new equipment was entered (not selected from list), save it
        if (equipmentName && !selectedEquipmentData) {
            await workoutManager.getOrCreateEquipment(equipmentName, locationName, formData.name);
        }

        // Silent success - UI updates are self-evident

        // Store old name before refresh to update active workout
        const oldName = currentEditingExercise?.name || currentEditingExercise?.machine;
        const newName = formData.name;

        // Back to its page (or the library), under the new name.
        if (isEditing && AppState.activeExercise === oldName) AppState.activeExercise = newName;
        closeEditExerciseSection();

        // Refresh AppState exercise database
        AppState.exerciseDatabase = await workoutManager.getExerciseLibrary();

        // Update active workout if exercise was renamed and we're editing from active workout
        if (isEditing && oldName && newName && oldName !== newName && AppState.currentWorkout) {
            // Find and update the exercise in current workout
            const exerciseIndex = AppState.currentWorkout.exercises.findIndex(
                (ex) => (ex.machine || ex.name) === oldName
            );
            if (exerciseIndex !== -1) {
                AppState.currentWorkout.exercises[exerciseIndex].machine = newName;
                AppState.currentWorkout.exercises[exerciseIndex].name = newName;
                // Also update video if provided
                if (formData.video) {
                    AppState.currentWorkout.exercises[exerciseIndex].video = formData.video;
                }
                // Dispatch event to refresh workout UI
                window.dispatchEvent(
                    new CustomEvent('exerciseRenamed', {
                        detail: { oldName, newName, exerciseIndex },
                    })
                );
            }
        }

        // Refresh exercise manager section
        await loadExercises();

        // Also refresh the exercise-library-section if it's open (used in workout management)
        const libraryModal = document.getElementById('exercise-library-section');
        if (libraryModal && (libraryModal.open || !libraryModal.classList.contains('hidden'))) {
            window.dispatchEvent(new CustomEvent('exerciseLibraryUpdated'));
        }
    } catch (error) {
        console.error('❌ Error saving exercise:', error);
        showNotification('Error saving exercise: ' + error.message, 'error');
    }
}

// ===================================================================
// EQUIPMENT EDITOR FUNCTIONS
// ===================================================================

/**
 * Open equipment editor section (full page)
 * @param {Object} equipment - Equipment data with id, name, location(s), video
 */
export async function openEquipmentEditor(equipment) {
    if (!equipment || !equipment.id) {
        console.error('❌ openEquipmentEditor: Invalid equipment data', equipment);
        showNotification("Can't edit this equipment", 'error');
        return;
    }

    editingEquipmentData = equipment;

    editingEquipmentLocations = Array.isArray(equipment.locations) ? [...equipment.locations] : [];

    // Populate form fields
    const nameInput = document.getElementById('equipment-editor-name');
    const videoInput = document.getElementById('equipment-editor-video');

    if (nameInput) nameInput.value = equipment.name || '';
    if (videoInput) videoInput.value = equipment.video || '';

    // Render locations list
    renderEquipmentEditorLocations();

    // Render per-exercise video list
    renderEquipmentExerciseVideos();

    // Populate location datalist with saved gym locations
    await populateEquipmentEditorLocationDatalist();

    // SH-6 — the editor is the next page; its back returns to the edit page.
    enterSection('equipment-editor-section');
}

/**
 * Populate location datalist in equipment editor with saved gym locations
 */
async function populateEquipmentEditorLocationDatalist() {
    const datalist = document.getElementById('equipment-editor-location-list');
    if (!datalist) return;

    try {
        // Get all user locations from Firebase
        const locations = await workoutManager.getUserLocations();

        // Also get locations from all equipment
        const allEquipment = await workoutManager.getUserEquipment();
        const equipmentLocations = new Set();
        allEquipment.forEach((eq) => {
            if (eq.locations && Array.isArray(eq.locations)) {
                eq.locations.forEach((loc) => equipmentLocations.add(loc));
            }
        });

        // Combine gym locations and equipment locations
        const allLocations = new Set([...locations.map((loc) => loc.name), ...equipmentLocations]);

        // Populate datalist
        datalist.innerHTML = Array.from(allLocations)
            .sort()
            .map((name) => `<option value="${escapeAttr(name)}">`)
            .join('');
    } catch (error) {
        console.error('❌ Error loading locations for equipment editor datalist:', error);
        datalist.innerHTML = '';
    }
}

/**
 * Render locations list in equipment editor
 */
function renderEquipmentEditorLocations() {
    const container = document.getElementById('equipment-editor-locations');
    if (!container) return;

    if (editingEquipmentLocations.length === 0) {
        container.innerHTML = '<div class="equipment-locations-empty">No gyms yet</div>';
        return;
    }

    container.innerHTML = editingEquipmentLocations
        .map(
            (loc, index) => `
        <div class="row-card row-card--static equipment-location-item">
            <span class="location-name">
                <i class="fas fa-map-marker-alt"></i>
                ${escapeHtml(loc)}
            </span>
            <button type="button" class="remove-location-btn" onclick="removeLocationFromEquipmentEditor(${index})" title="Remove gym" aria-label="Remove gym">
                <i class="fas fa-times"></i>
            </button>
        </div>
    `
        )
        .join('');
}

/**
 * Render per-exercise video list in equipment editor.
 * Shows each exercise this equipment is used with and an inline video URL input.
 */
function renderEquipmentExerciseVideos() {
    const container = document.getElementById('equipment-exercise-videos');
    if (!container || !editingEquipmentData) return;

    const exerciseTypes = editingEquipmentData.exerciseTypes || [];
    const exerciseVideos = editingEquipmentData.exerciseVideos || {};

    if (exerciseTypes.length === 0) {
        container.innerHTML = '<div class="equipment-locations-empty">No exercises linked yet</div>';
        return;
    }

    container.innerHTML = exerciseTypes.map(exName => {
        const videoUrl = exerciseVideos[exName] || '';
        const safeExName = escapeAttr(exName);
        const jsExName = escapeJsArg(exName); // handler arguments — escapeAttr's &#39; decodes back to '
        return `
            <div class="row-card row-card--static equipment-video-row">
                <div class="equipment-video-info">
                    <span class="equipment-video-exercise">${escapeHtml(exName)}</span>
                    <input type="url" class="field-input equipment-video-input"
                           id="equip-video-${safeExName}"
                           data-exercise="${safeExName}"
                           value="${escapeAttr(videoUrl)}"
                           placeholder="Paste a video link"
                           onchange="editEquipmentExerciseVideo('${jsExName}', this.value)">
                </div>
                ${videoUrl ? `<button type="button" class="btn-text" onclick="editEquipmentExerciseVideo('${jsExName}', ''); this.closest('.equipment-video-row').querySelector('input').value='';" title="Clear video" aria-label="Clear video">
                    <i class="fas fa-times"></i>
                </button>` : ''}
            </div>
        `;
    }).join('');
}

/**
 * Update the video URL for a specific exercise on this equipment (inline input).
 */
export function editEquipmentExerciseVideo(exerciseName, newUrl) {
    if (!editingEquipmentData) return;

    // Update local state
    if (!editingEquipmentData.exerciseVideos) {
        editingEquipmentData.exerciseVideos = {};
    }

    if (!newUrl || newUrl.trim() === '') {
        delete editingEquipmentData.exerciseVideos[exerciseName];
    } else {
        editingEquipmentData.exerciseVideos[exerciseName] = newUrl.trim();
    }

    // Re-render to update clear button visibility
    renderEquipmentExerciseVideos();
}

/**
 * Add location to equipment editor
 */
export function addLocationToEquipmentEditor() {
    const input = document.getElementById('equipment-editor-new-location');
    const locationName = input?.value.trim();

    if (!locationName) {
        showNotification('Add a gym name', 'warning');
        input?.focus();
        return;
    }

    // Check for duplicate
    if (editingEquipmentLocations.includes(locationName)) {
        showNotification("That gym's already here", 'warning');
        return;
    }

    editingEquipmentLocations.push(locationName);
    renderEquipmentEditorLocations();

    // Clear input
    if (input) input.value = '';
}

/**
 * Remove location from equipment editor
 */
export function removeLocationFromEquipmentEditor(index) {
    if (index >= 0 && index < editingEquipmentLocations.length) {
        editingEquipmentLocations.splice(index, 1);
        renderEquipmentEditorLocations();
    }
}

/**
 * Save equipment from editor
 */
export async function saveEquipmentFromEditor() {
    if (!editingEquipmentData || !editingEquipmentData.id) return;

    const nameInput = document.getElementById('equipment-editor-name');
    const videoInput = document.getElementById('equipment-editor-video');

    const name = nameInput?.value.trim();
    const video = videoInput?.value.trim();

    if (!name) {
        showNotification('Enter equipment name', 'warning');
        nameInput?.focus();
        return;
    }

    try {
        if (!workoutManager) {
            workoutManager = new FirebaseWorkoutManager(AppState);
        }

        // Update the equipment (include per-exercise videos)
        const exerciseVideos = editingEquipmentData.exerciseVideos || {};
        await workoutManager.updateEquipment(editingEquipmentData.id, {
            name: name,
            video: video || null,
            exerciseVideos: Object.keys(exerciseVideos).length > 0 ? exerciseVideos : null,
            locations: editingEquipmentLocations,
            location: null, // Clear old single location field
        });

        // Removed notification - action is self-evident
        closeEquipmentEditor();

        // Refresh the equipment list if we're in the exercise edit section
        if (currentEditingExercise) {
            const exerciseName = currentEditingExercise.name || currentEditingExercise.machine;
            await populateEquipmentListForSection(exerciseName);
        }
    } catch (error) {
        console.error('❌ Error saving equipment:', error);
        showNotification('Error saving equipment', 'error');
    }
}

/**
 * Delete equipment from editor
 */
export async function deleteEquipmentFromEditor() {
    if (!editingEquipmentData || !editingEquipmentData.id) {
        showNotification('No equipment selected to delete', 'warning');
        return;
    }

    // Store data before any async operations that might clear it
    const equipmentId = editingEquipmentData.id;
    const equipmentName = editingEquipmentData.name;

    const confirmed = await confirmSheet({
        title: `Delete "${equipmentName}"?`,
        message: "This can't be undone.",
        confirmLabel: 'Delete equipment',
        cancelLabel: 'Keep equipment',
        destructive: true,
    });
    if (!confirmed) return;

    try {
        if (!workoutManager) {
            workoutManager = new FirebaseWorkoutManager(AppState);
        }

        await workoutManager.deleteEquipment(equipmentId);

        // Clear selection if this was the selected equipment
        if (selectedEquipmentId === equipmentId) {
            selectedEquipmentId = null;
            selectedEquipmentData = null;
        }

        // Close the editor (this clears editingEquipmentData)
        closeEquipmentEditor();

        // Refresh the equipment list
        if (currentEditingExercise) {
            const exerciseName = currentEditingExercise.name || currentEditingExercise.machine;
            await populateEquipmentListForSection(exerciseName);
        }
    } catch (error) {
        console.error('❌ Error deleting equipment:', error);
        showNotification('Error deleting equipment', 'error');
    }
}

/**
 * Close equipment editor section
 */
export function closeEquipmentEditor() {
    navigateBack(); // SH-6 — the edit page's route refreshes its equipment list
    editingEquipmentData = null;
    editingEquipmentLocations = [];
}

// ===================================================================
// EQUIPMENT REASSIGNMENT
// ===================================================================

let reassignmentState = {
    equipmentId: null,
    equipmentName: null,
    oldExerciseName: null,
    newExerciseName: null,
    impactWorkouts: 0,
    impactTemplates: 0,
};

/**
 * Move a machine's logged workouts to another exercise. From the machine's
 * page, or from Check your log, which knows the exercise already, and with
 * `to` the right one too: then only the last question is left.
 */
export async function showReassignEquipment({ equipment = editingEquipmentData, exercise = null, to = null } = {}) {
    if (!equipment) {
        showNotification('No equipment selected', 'warning');
        return;
    }

    const equipmentId = equipment.id;
    const equipmentName = equipment.name;
    const exerciseTypes = exercise ? [exercise] : equipment.exerciseTypes || [];

    // We need to know which exercise this equipment is currently assigned to.
    // If multiple, show a picker for the source exercise too.
    // For simplicity, if there's only one exerciseType, use it directly.
    let oldExerciseName;
    if (exerciseTypes.length === 1) {
        oldExerciseName = exerciseTypes[0];
    } else if (exerciseTypes.length > 1) {
        // Show a picker for which exercise to reassign FROM
        oldExerciseName = await showSourceExercisePicker(exerciseTypes);
        if (!oldExerciseName) return; // Cancelled
    } else {
        showNotification('No exercises on this machine yet', 'warning');
        return;
    }

    reassignmentState = {
        equipmentId,
        equipmentName,
        oldExerciseName,
        newExerciseName: null,
        impactWorkouts: 0,
        impactTemplates: 0,
    };

    // Build exercise list for the target picker
    const exercises = AppState.exerciseDatabase || [];
    const exerciseList = exercises
        .filter(ex => {
            const name = ex.name || ex.machine;
            return name && name !== oldExerciseName;
        })
        .sort((a, b) => (a.name || a.machine || '').localeCompare(b.name || b.machine || ''));

    const modal = document.getElementById('reassign-equipment-modal');
    const content = modal?.querySelector('.reassign-exercise-list');
    const headerEl = modal?.querySelector('.reassign-header-info');

    if (!modal || !content) return;
    showReassignStep(modal, true);

    // Set header
    if (headerEl) {
        headerEl.innerHTML = `
            <div class="reassign-current">
                <span class="text-muted">Equipment:</span>
                <strong>${escapeHtml(equipmentName)}</strong>
            </div>
            <div class="reassign-current">
                <span class="text-muted">Currently on:</span>
                <strong>${escapeHtml(oldExerciseName)}</strong>
            </div>
        `;
    }

    // Build searchable exercise list
    content.innerHTML = exerciseList.map(ex => {
        const name = ex.name || ex.machine;
        const bodyPart = ex.bodyPart || ex.category || '';
        return `
            <div class="reassign-exercise-option" data-exercise="${escapeAttr(name)}" data-aka="${escapeAttr((ex.aka || []).join('|'))}" data-action="selectReassignTarget">
                <div class="reassign-exercise-name">${escapeHtml(name)}</div>
                <div class="reassign-exercise-meta">${escapeHtml(bodyPart)}</div>
            </div>
        `;
    }).join('');

    // Setup search filter
    const searchInput = modal.querySelector('#reassign-exercise-search');
    if (searchInput) {
        searchInput.value = '';
        searchInput.oninput = () => {
            const term = searchInput.value.toLowerCase();
            content.querySelectorAll('.reassign-exercise-option').forEach(el => {
                const named = nameMatches({ name: el.dataset.exercise, aka: el.dataset.aka.split('|').filter(Boolean) }, term);
                const meta = el.querySelector('.reassign-exercise-meta')?.textContent.toLowerCase() || '';
                el.style.display = (named || meta.includes(term)) ? '' : 'none';
            });
        };
    }

    // Setup delegation for exercise selection
    content.onclick = (e) => {
        const option = e.target.closest('.reassign-exercise-option');
        if (!option) return;
        // Toggle selection
        content.querySelectorAll('.reassign-exercise-option.selected').forEach(el => el.classList.remove('selected'));
        option.classList.add('selected');
        reassignmentState.newExerciseName = option.dataset.exercise;
    };

    // A top-layer <dialog> over the editor — the page stays where it is, so
    // any way the dialog closes (button, Escape, system back) lands on it.
    openModal(modal);
    if (to) {
        reassignmentState.newExerciseName = to;
        await confirmReassignmentTarget();
    }
}

/** The search and Next belong to picking an exercise, not to the step after or before it. */
function showReassignStep(modal, picking) {
    modal.querySelector('.reassign-search')?.classList.toggle('hidden', !picking);
    modal.querySelector('.reassign-actions')?.classList.toggle('hidden', !picking);
}

/**
 * Prompt user to pick which exercise to reassign FROM (when equipment has multiple exerciseTypes).
 */
function showSourceExercisePicker(exerciseTypes) {
    return new Promise((resolve) => {
        const choices = exerciseTypes.map(name =>
            `<button class="btn btn-secondary btn-full reassign-source-btn" data-exercise="${escapeAttr(name)}">${escapeHtml(name)}</button>`
        ).join('');

        const modal = document.getElementById('reassign-equipment-modal');
        if (!modal) { resolve(null); return; }

        showReassignStep(modal, false);
        const content = modal.querySelector('.reassign-exercise-list');
        const headerEl = modal.querySelector('.reassign-header-info');
        if (headerEl) {
            headerEl.innerHTML = `<div class="reassign-current"><strong>Which exercise did you log by mistake?</strong></div>`;
        }
        if (content) {
            content.innerHTML = choices;
            content.onclick = (e) => {
                const btn = e.target.closest('[data-exercise]');
                if (btn) {
                    closeModal(modal);
                    resolve(btn.dataset.exercise);
                }
            };
        }

        // Show cancel button to close
        const cancelBtn = modal.querySelector('[data-action="closeReassignModal"]');
        if (cancelBtn) {
            cancelBtn.onclick = () => { closeModal(modal); resolve(null); };
        }

        openModal(modal);
    });
}

/**
 * User confirmed target exercise — now show impact preview before committing.
 */
export async function confirmReassignmentTarget() {
    if (!reassignmentState.newExerciseName) {
        showNotification('Select an exercise first', 'warning');
        return;
    }

    const modal = document.getElementById('reassign-equipment-modal');
    const content = modal?.querySelector('.reassign-exercise-list');
    const headerEl = modal?.querySelector('.reassign-header-info');
    if (!content || !headerEl) return;

    showReassignStep(modal, false);
    // Show loading
    content.innerHTML = `<div class="reassign-loading"><i class="fas fa-spinner fa-spin"></i> Scanning workouts…</div>`;

    // Count impact
    const impact = await countReassignmentImpact(reassignmentState.equipmentName, reassignmentState.oldExerciseName);
    reassignmentState.impactWorkouts = impact.workouts;
    reassignmentState.impactTemplates = impact.templates;

    // Show confirmation preview
    headerEl.innerHTML = `
        <h3 class="reassign-preview__title">Move these workouts?</h3>
        <div class="reassign-preview">
            <div class="reassign-from">
                <span class="text-muted">From:</span>
                <strong>${escapeHtml(reassignmentState.oldExerciseName)}</strong>
            </div>
            <i class="fas fa-arrow-right reassign-preview__arrow"></i>
            <div class="reassign-to">
                <span class="text-muted">To:</span>
                <strong>${escapeHtml(reassignmentState.newExerciseName)}</strong>
            </div>
        </div>
    `;

    content.innerHTML = `
        <div class="reassign-impact">
            <p>
                <i class="fas fa-database"></i>
                This changes <strong>${impact.workouts}</strong> logged workout${impact.workouts !== 1 ? 's' : ''}
                and <strong>${impact.templates}</strong> saved workout${impact.templates !== 1 ? 's' : ''}.
            </p>
            <p class="text-muted reassign-impact__hint">
                They stay on ${escapeHtml(reassignmentState.equipmentName)}, with the same sets and weights.
            </p>
        </div>
        <div id="reassign-progress" class="reassign-progress hidden">
            <div class="reassign-progress-bar"></div>
            <span class="reassign-progress-text">Updating…</span>
        </div>
        <div class="reassign-confirm-actions">
            <button class="btn btn-secondary" onclick="closeReassignModal()">Keep as logged</button>
            <button class="btn btn-primary" id="reassign-commit-btn" onclick="commitReassignment()">
                <i class="fas fa-check"></i> Move
            </button>
        </div>
    `;
}

/**
 * Execute the equipment reassignment.
 */
export async function commitReassignment() {
    const { equipmentId, equipmentName, oldExerciseName, newExerciseName } = reassignmentState;
    if (!equipmentId || !oldExerciseName || !newExerciseName) return;

    const commitBtn = document.getElementById('reassign-commit-btn');
    const progressEl = document.getElementById('reassign-progress');
    const progressBar = progressEl?.querySelector('.reassign-progress-bar');
    const progressText = progressEl?.querySelector('.reassign-progress-text');

    // Disable button and show progress
    if (commitBtn) commitBtn.disabled = true;
    if (progressEl) progressEl.classList.remove('hidden');

    try {
        const result = await reassignEquipment(
            equipmentId,
            equipmentName,
            oldExerciseName,
            newExerciseName,
            (done, total) => {
                const pct = total > 0 ? Math.round((done / total) * 100) : 0;
                if (progressBar) progressBar.style.setProperty('--progress', `${pct}%`);
                if (progressText) progressText.textContent = `Updating ${done} of ${total} sessions…`;
            }
        );

        const extras = [];
        if (result.prsMigrated) {
            extras.push(result.prMergeConflicts
                ? `PRs moved (${result.prMergeConflicts} merged)`
                : 'PRs moved');
        }
        if (result.videoMigrated) extras.push('form video moved');
        const tail = extras.length ? ` · ${extras.join(' · ')}` : '';

        showNotification(
            `Moved ${result.workouts} workout${result.workouts !== 1 ? 's' : ''} to ${newExerciseName}${tail}`,
            'success',
            3500
        );

        closeReassignModal();

        // Refresh exercise library if open
        if (AppState.exerciseDatabase) {
            if (!workoutManager) workoutManager = new FirebaseWorkoutManager(AppState);
            AppState.exerciseDatabase = await workoutManager.getExerciseLibrary();
        }
    } catch (error) {
        console.error('❌ Equipment reassignment failed:', error);
        showNotification("Couldn't move them. Try again", 'error');
        if (commitBtn) commitBtn.disabled = false;
    }
}

/**
 * Close the reassignment modal and return to equipment editor.
 */
export function closeReassignModal() {
    const modal = document.getElementById('reassign-equipment-modal');
    if (modal) closeModal(modal);


    reassignmentState = {
        equipmentId: null, equipmentName: null,
        oldExerciseName: null, newExerciseName: null,
        impactWorkouts: 0, impactTemplates: 0,
    };
}

// LB-3/LB-4 — handlers rendered only by this module's own templates (the
// edit page's Focus / Movement chips, the library's Movement strip).
window.filterByMovement = filterByMovement;
window.openExerciseFilters = openExerciseFilters;
window.closeExerciseFilters = closeExerciseFilters;
window.clearExerciseFilters = clearExerciseFilters;
window.searchAllExercises = searchAllExercises;
window.toggleExerciseFocusTag = toggleExerciseFocusTag;
window.setExerciseMovement = setExerciseMovement;
window.showAllExerciseMovements = showAllExerciseMovements;
