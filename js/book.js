// The cookbook's data: loads it, saves changes, and falls back to the copy bundled with the site.
// Recipes change only through the database's own functions (create_recipe, save_recipe, archive_recipe,
// restore_recipe, import_recipes). Each change names the revision it expects, so nobody's edit is ever
// silently replaced. Recipes are never deleted, only archived. Photos are removed only in a removal an owner
// approved (docs/photo-removal.md); recipes and history keep the name, and show "Photo removed".
import { callFunction, isSignedIn, photoUrl, publishSuggestedPhoto, readRows, removePhotos, uploadPhoto, uploadSuggestedPhoto, userId, writeRows } from './supabase.js';

const BUNDLED_PATH = 'data/recipes.json';
const UPLOADED = 'upload-'; // photos added in the app; all others ship with the site in images/
// Visitors cannot read steward_id (an account id), so it is asked for only when signed in.
const COLUMNS = 'id,title,chef,category,yield,photo,source_url,notes,ingredient_groups,instructions,revision,archived_at,added_by';

let bookPromise; // the book is fetched once, then reused until something changes
let bookViewer;  // who the cached book was read for: a visitor and each editor see different things

// The database uses snake_case names and has no needsReview column.
export function toRecipe({ source_url, ingredient_groups, instructions, ...row }) {
    const { id, title, chef, category, yield: amount, photo, notes } = row;
    const recipe = {
        id, title, chef, category, yield: amount, photo, sourceUrl: source_url, notes,
        ingredientGroups: ingredient_groups, instructions, needsReview: [],
    };
    // Who looks after it, and the name of who added it. Not recipe fields: never sent back when saving.
    if (row.steward_id !== undefined) Object.defineProperty(recipe, 'stewardId', { value: row.steward_id });
    if (row.added_by) Object.defineProperty(recipe, 'addedBy', { value: row.added_by });
    return recipe;
}

export function toRow({ id, title, chef, category, yield: amount, photo, sourceUrl, notes, ingredientGroups, instructions }) {
    return {
        id, title, chef, category, yield: amount, photo, source_url: sourceUrl, notes,
        ingredient_groups: ingredientGroups, instructions,
    };
}

// The book: { live, categories, recipes, archived, revisions, takenIds, rights, suggestions }.
//   recipes   the recipes in the book (archived ones left out)
//   archived  archived recipes, only for signed-in editors: [{ recipe, archivedAt }]
//   revisions each recipe's revision by id, as it was when the book was loaded
//   takenIds  every id in use, archived ones included, so a new recipe never reuses one
//   rights    for signed-in people: { editor, person, owner, agent, name } (see canManage)
//   suggestions  for signed-in editors: every suggestion, newest first (visitors never get them)
async function fetchBook() {
    try {
        const signedIn = isSignedIn();
        const [categories, rows, rights, suggestions, removed] = await Promise.all([
            readRows('categories?select=name&order=position,name'),
            readRows(`recipes?select=${COLUMNS}${signedIn ? ',steward_id' : ''}&order=title`),
            signedIn ? callFunction('my_rights', {}) : null,
            signedIn ? readRows('suggestions?select=*&order=created_at.desc') : [],
            // Before the photo-removal migration this list does not exist; the book works without it.
            readRows('removed_photos?select=bucket_id,name').catch(() => []),
        ]);
        const live = rows.filter((row) => !row.archived_at);
        return {
            live: true,
            categories: categories.map((row) => row.name),
            recipes: live.map(toRecipe),
            archived: rows.filter((row) => row.archived_at).map((row) => ({ recipe: toRecipe(row), archivedAt: row.archived_at })),
            revisions: new Map(rows.map((row) => [row.id, row.revision])),
            takenIds: new Set(rows.map((row) => row.id)),
            rights: rights ?? { editor: false },
            suggestions,
            removedPhotos: new Set(removed.map((row) => row.name)),
        };
    } catch (error) {
        console.warn('Using the bundled cookbook:', error.message);
        const response = await fetch(BUNDLED_PATH);
        if (!response.ok) throw new Error(`Could not load the cookbook (HTTP ${response.status}).`);
        const bundled = await response.json(); // { builtAt, categories, recipes }
        return { live: false, archived: [], revisions: new Map(), takenIds: new Set(bundled.recipes.map((r) => r.id)),
            rights: { editor: false }, suggestions: [], removedPhotos: new Set(), ...bundled };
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

// Owners can change any recipe; a family member, the recipes they added. Everyone else suggests changes.
export function canManage(book, recipe) {
    const rights = book.rights ?? {};
    return Boolean(book.live && rights.editor && (rights.owner || (recipe.stewardId && recipe.stewardId === rights.person)));
}
export const isOwner = (book) => Boolean(book.live && book.rights?.owner);
export const isEditor = (book) => Boolean(book.live && book.rights?.editor);
export const openSuggestions = (book, recipeId) => book.suggestions
    .filter((item) => item.status === 'open' && (!recipeId || item.recipe_id === recipeId));
// Open suggestions this person decides on: on the recipes they can change.
export function waitingForMe(book) {
    const byId = new Map([...book.recipes, ...book.archived.map((item) => item.recipe)].map((recipe) => [recipe.id, recipe]));
    return openSuggestions(book).filter((item) => byId.has(item.recipe_id) && canManage(book, byId.get(item.recipe_id)));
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
        not_steward: 'Only the person who added this recipe, or Kaylee or Tim, can change it. You can suggest a change instead.',
        not_owner: 'Only Kaylee or Tim can do that.',
        not_author: 'Only the person who made a suggestion can withdraw it.',
        suggestion_closed: 'This suggestion was already decided.',
        suggestion_missing: 'This suggestion was not found.',
        suggestion_outdated: 'The recipe changed after this suggestion was made.',
        suggestion_photo: 'That photo could not be used for this suggestion. Choose it again and resend.',
        suggestion_photo_used: 'That photo is already part of another suggestion.',
        photo_not_published: 'The photo could not be published yet. Nothing was changed. Try accepting again.',
        no_photo: 'This suggestion has no photo.',
        // Photo removal: the database's own message names the photos, so it is kept.
        photo_in_use: error.message,
        photo_being_removed: error.message,
        owner_must_approve: 'Only Kaylee or Tim, signed in, can approve removing photos.',
        removal_changed: `${error.message} Nothing was removed.`,
        removal_reason: 'Say why these photos are being removed. A privacy removal needs a full sentence.',
        removal_not_prepared: 'This removal was already approved, finished or cancelled.',
        removal_not_open: 'This removal is already finished or cancelled.',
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

// ---------- Suggestions ----------

// Sends a suggested version of a recipe. baseRevision is the revision the suggestion started from.
// A suggested photo goes to the private bucket first. It is published only when the suggestion is accepted.
export async function suggestChange(recipe, { baseRevision, note, newPhoto } = {}) {
    const proposed = { ...recipe };
    if (newPhoto) {
        proposed.photo = `${userId()}/${crypto.randomUUID()}.jpg`;
        await uploadSuggestedPhoto(proposed.photo, newPhoto);
    }
    try {
        return await run('suggest_change', { id: recipe.id, expected_revision: baseRevision ?? null, recipe: toRow(proposed), note });
    } finally {
        forgetBook();
    }
}

// revision: the recipe's revision as the steward saw it. overNewerChanges: they looked again and still accept.
// With a photo it is three steps, because copying a file and changing the database cannot be one transaction:
// the database names the public copy, the photo is copied, then accepting checks the copy is the reviewed file.
// Every step can be repeated safely, so a failure part way is fixed by trying again.
export async function acceptSuggestion(suggestion, revision, { note, overNewerChanges = false } = {}) {
    try {
        if (suggestion.photo) {
            const { from, to } = await run('begin_photo_publish', { suggestion_id: suggestion.id, expected_revision: revision });
            await publishSuggestedPhoto(from, to);
        }
        return await run('accept_suggestion', { suggestion_id: suggestion.id, expected_revision: revision, note, over_newer_changes: overNewerChanges });
    } finally {
        forgetBook();
    }
}

// ---------- Removing photos (owners) ----------

export const isRemovedPhoto = (book, name) => Boolean(name && book?.removedPhotos?.has(name));

// Every photo in storage, with what uses it and labels such as "unused" (owners, and an agent acting for one).
export const photoInventory = () => callFunction('photo_inventory', {});

// The latest removals, newest first, with their files: who prepared and approved them, when and why.
export const readRemovals = () => readRows('photo_removals?select=*,photo_removal_items(bucket_id,name,status,note,uses)&order=id.desc&limit=30');

// photos: [{ bucket_id, name }]. kind: 'cleanup' (refuses photos in use) or 'privacy' (needs a real reason).
export const prepareRemoval = (photos, kind, reason) => run('prepare_photo_removal', { photos, kind, reason });
export const cancelRemoval = (id) => run('cancel_photo_removal', { removal_id: id });

// One approval, then the removal itself, then a report. Safe to repeat: an approved removal that was
// interrupted carries on (pass approved: true), and files already gone are reported as removed.
// Returns { removed: [names], waiting: [names], not_removed: [{ name, why }], status }.
export async function carryOutRemoval(removal, { approved = false } = {}) {
    try {
        const files = approved ? removal.photos : (await run('approve_photo_removal', { removal_id: removal.id, photo_count: removal.photos.length })).photos;
        const byBucket = new Map();
        for (const file of files) byBucket.set(file.bucket_id, [...(byBucket.get(file.bucket_id) ?? []), file]);
        const problems = [];
        for (const [bucket, list] of byBucket) {
            try { await removePhotos(bucket, list.map((file) => file.name)); } catch (error) { problems.push(error.message); }
        }
        const report = await run('finish_photo_removal', { removal_id: removal.id });
        if (problems.length) report.problem = problems.join(' ');
        return report;
    } finally {
        forgetBook();
    }
}

export async function declineSuggestion(suggestion, note) {
    try {
        return await run('decline_suggestion', { suggestion_id: suggestion.id, note });
    } finally {
        forgetBook();
    }
}

export async function withdrawSuggestion(suggestion) {
    try {
        return await run('withdraw_suggestion', { suggestion_id: suggestion.id });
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
