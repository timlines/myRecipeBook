// The cookbook's data: loads it, saves changes, and falls back to the copy bundled with the site.
// Recipes change only through the database's own functions (create_recipe, save_recipe, archive_recipe,
// restore_recipe, import_recipes). Each change names the revision it expects, so nobody's edit is ever
// silently replaced. Recipes are never deleted, only archived, and photos are never deleted.
import { callFunction, isSignedIn, photoUrl, readRows, uploadPhoto, userId, writeRows } from './supabase.js';

const BUNDLED_PATH = 'data/recipes.json';
const UPLOADED = 'upload-'; // photos added in the app; all others ship with the site in images/
const COLUMNS = 'id,title,chef,category,yield,photo,source_url,notes,ingredient_groups,instructions,revision,archived_at';

let bookPromise; // the book is fetched once, then reused until something changes
let bookViewer;  // who the cached book was read for: a visitor and each editor see different things

// The database uses snake_case names and has no needsReview column.
export function toRecipe({ source_url, ingredient_groups, instructions, ...row }) {
    const { id, title, chef, category, yield: amount, photo, notes } = row;
    return {
        id, title, chef, category, yield: amount, photo, sourceUrl: source_url, notes,
        ingredientGroups: ingredient_groups, instructions, needsReview: [],
    };
}

export function toRow({ id, title, chef, category, yield: amount, photo, sourceUrl, notes, ingredientGroups, instructions }) {
    return {
        id, title, chef, category, yield: amount, photo, source_url: sourceUrl, notes,
        ingredient_groups: ingredientGroups, instructions,
    };
}

// The book: { live, categories, recipes, archived, revisions, takenIds }.
//   recipes   the recipes in the book (archived ones left out)
//   archived  archived recipes, only for signed-in editors: [{ recipe, archivedAt }]
//   revisions each recipe's revision by id, as it was when the book was loaded
//   takenIds  every id in use, archived ones included, so a new recipe never reuses one
async function fetchBook() {
    try {
        const [categories, rows] = await Promise.all([
            readRows('categories?select=name&order=position,name'),
            readRows(`recipes?select=${COLUMNS}&order=title`),
        ]);
        const live = rows.filter((row) => !row.archived_at);
        return {
            live: true,
            categories: categories.map((row) => row.name),
            recipes: live.map(toRecipe),
            archived: rows.filter((row) => row.archived_at).map((row) => ({ recipe: toRecipe(row), archivedAt: row.archived_at })),
            revisions: new Map(rows.map((row) => [row.id, row.revision])),
            takenIds: new Set(rows.map((row) => row.id)),
        };
    } catch (error) {
        console.warn('Using the bundled cookbook:', error.message);
        const response = await fetch(BUNDLED_PATH);
        if (!response.ok) throw new Error(`Could not load the cookbook (HTTP ${response.status}).`);
        const bundled = await response.json(); // { builtAt, categories, recipes }
        return { live: false, archived: [], revisions: new Map(), takenIds: new Set(bundled.recipes.map((r) => r.id)), ...bundled };
    }
}

// Signing in, signing out, or switching accounts (in this tab or another) reads the book again,
// so an editor never sees a visitor's copy, and a visitor never keeps an editor's.
export function loadBook() {
    const viewer = isSignedIn() ? `editor:${userId()}` : 'visitor';
    if (viewer !== bookViewer) bookPromise = undefined;
    bookViewer = viewer;
    bookPromise ??= fetchBook();
    return bookPromise;
}

export function forgetBook() {
    bookPromise = undefined;
}

// Reads one recipe as it is right now, archived or not. Returns { recipe, revision, archived } or nothing.
export async function readRecipe(id) {
    const [row] = await readRows(`recipes?select=${COLUMNS}&id=eq.${encodeURIComponent(id)}`);
    return row && { recipe: toRecipe(row), revision: row.revision, archived: Boolean(row.archived_at) };
}

export const photoSource = (name) => (name.startsWith(UPLOADED) ? photoUrl(name) : `images/${name}`);

// What went wrong, in words a family member can act on. Every error keeps its original details.
export const CONFLICT = 'Someone else changed this recipe while you were editing, so your changes were not saved. '
    + 'They are still here below.';
function explain(error) {
    const said = {
        revision_conflict: CONFLICT,
        recipe_missing: 'This recipe is no longer in the cookbook.',
        recipe_archived: 'This recipe is archived. Restore it from the Archive page to edit it.',
        not_editor: 'This account cannot edit the cookbook.',
        id_taken: error.details?.archived
            ? 'An archived recipe already has that name. Restore it from the Archive page, or choose another name.'
            : 'There is already a recipe with that name.',
        invalid_recipe: `This recipe could not be saved. ${error.message}`,
    }[error.hint];
    if (error.uncertain) {
        return Object.assign(new Error('We could not confirm whether that was saved. Check the recipe before trying again.'),
            { uncertain: true, cause: error });
    }
    if (!said) return error;
    return Object.assign(new Error(said), { hint: error.hint, status: error.status, details: error.details, cause: error });
}
async function run(name, args) {
    try {
        return await callFunction(name, args);
    } catch (error) {
        throw explain(error);
    }
}


// The same recipe, whatever order the database returns its keys in.
const sorted = (value) => (Array.isArray(value) ? value.map(sorted)
    : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, sorted(value[key])]))
        : value);
const sameRecipe = (a, b) => JSON.stringify(sorted(toRow(a))) === JSON.stringify(sorted(toRow(b)));

// Saves a recipe. For a change, baseRevision is the revision the edit started from; the database refuses
// the save if the recipe has moved on since. newPhoto is an optional image to upload first.
// A photo is never deleted, even when the save fails. Returns the recipe's new revision.
export async function saveRecipe(recipe, { isNew, baseRevision, newPhoto, note } = {}) {
    const saved = { ...recipe };
    if (newPhoto) {
        saved.photo = `${UPLOADED}${crypto.randomUUID()}.jpg`;
        await uploadPhoto(saved.photo, newPhoto);
    }
    try {
        const row = isNew
            ? await callFunction('create_recipe', { recipe: toRow(saved), note })
            : await callFunction('save_recipe', { id: recipe.id, expected_revision: baseRevision ?? null, recipe: toRow(saved), note });
        return row.revision;
    } catch (error) {
        // The answer was lost: look at what is really saved before saying anything.
        if (error.uncertain) {
            const now = await readRecipe(recipe.id).catch(() => undefined);
            if (now && (isNew || now.revision !== baseRevision) && sameRecipe(now.recipe, saved)) return now.revision;
        }
        throw explain(error);
    } finally {
        forgetBook();
    }
}

export async function archiveRecipe(recipe, revision, note) {
    await run('archive_recipe', { id: recipe.id, expected_revision: revision, note });
    forgetBook();
}

export async function restoreRecipe(recipe, revision, note) {
    await run('restore_recipe', { id: recipe.id, expected_revision: revision, note });
    forgetBook();
}

// Adds new recipes only. Returns { added: [ids], skipped: [{ id, title, archived }] }.
export async function importRecipes(recipes) {
    try {
        return await run('import_recipes', { recipes: recipes.map(toRow) });
    } finally {
        forgetBook();
    }
}

export async function addCategory(name, position) {
    await writeRows('categories', 'POST', { name, position });
    forgetBook();
}

export async function renameCategory(name, newName) {
    await writeRows(`categories?name=eq.${encodeURIComponent(name)}`, 'PATCH', { name: newName });
    forgetBook();
}

export async function deleteCategory(name) {
    await writeRows(`categories?name=eq.${encodeURIComponent(name)}`, 'DELETE');
    forgetBook();
}

export async function orderCategories(names) {
    await writeRows('categories', 'POST', names.map((name, index) => ({ name, position: index + 1 })),
        'return=representation,resolution=merge-duplicates');
    forgetBook();
}
