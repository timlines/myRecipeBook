// Everything an agent may do to the live cookbook: read it, plan a batch, and apply it.
// It changes recipes only through the database's functions, the same ones the website uses, and it
// cannot delete: nothing can. Recipes are archived instead, and every photo is kept.
// recipes.mjs is the command line on top. Nothing here reads files or asks questions, so other tools can reuse it.
// Supabase is the only source. This never falls back to the copy bundled with the site.
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { addCategory, renameCategory, toRecipe, toRow } from '../js/book.js';
import { toLine } from '../js/ingredient-text.js';
import { checkRecipe } from '../js/recipe-format.js';
import { callFunction, isSignedIn, publishSuggestedPhoto, readRows, signIn, signOut, uploadPhoto, uploadSuggestedPhoto, userId, writeRows } from '../js/supabase.js';

const UPLOADED = 'upload-'; // the app's prefix for photos kept in Supabase
const MAX_PHOTO_BYTES = 2097152; // the storage bucket refuses anything larger
const MAX_ROWS = 1000; // Supabase returns no more than this at once
const EDITABLE = ['title', 'chef', 'category', 'yield', 'sourceUrl', 'notes', 'ingredientGroups', 'instructions', 'photo'];
const BATCH_KEYS = ['add', 'recipes', 'edit', 'archive', 'restore', 'photos', 'categories', 'suggest', 'accept', 'decline', 'withdraw'];
const COLUMNS = 'id,title,chef,category,yield,photo,source_url,notes,ingredient_groups,instructions,revision,archived_at';
const CATEGORY_KEYS = ['add', 'rename', 'order'];

// Ignores the order of keys, because the database returns ingredients with theirs rearranged.
const same = isDeepStrictEqual;
const byId = (id) => `recipes?select=${COLUMNS}&id=eq.${encodeURIComponent(id)}`;

// ---------- Signing in ----------

// Accepts only the agent's own login: marked as the agent, and not an owner.
// Its changes are then recorded as the agent's by the database itself.
export async function signInAgent(email, password) {
    await signIn(email, password);
    const [editor] = await readRows('editors?select=*').catch(() => []); // its own row, signed in
    if (editor?.is_agent === true && editor.is_owner !== true && editor.can_delete !== true) return;
    await signOut();
    throw new Error('This is not the agent\'s own login, or that could not be checked. Use the agent\'s own login.');
}

// Checks the agent's login without changing anything, and works on both sides of the history migration.
//   before it: the login works, the account is an editor, and it is not an owner (it cannot delete).
//              The agent mark does not exist yet, so { stage: 'before-history' } means "check again after M1".
//   after it:  the account is marked as the agent and is not an owner ({ stage: 'with-history' }).
// A wrong email or password, an account that is not an editor, or an owner's login all throw.
export async function checkAgentLogin(email, password) {
    await signIn(email, password);
    try {
        const [editor] = await readRows('editors?select=*');
        if (!editor) throw new Error('That login works, but the account is not an editor of the cookbook.');
        if ('is_agent' in editor) {
            if (editor.is_agent === true && editor.is_owner !== true && editor.can_delete !== true) return { stage: 'with-history' };
            throw new Error('That login works, but the account is not marked as the agent, or it is an owner.');
        }
        if (editor.can_delete === false) return { stage: 'before-history' };
        throw new Error('That login works, but it is an owner\'s account (it can delete). The agent must not be an owner.');
    } finally {
        await signOut();
    }
}

// ---------- Reading ----------

function withRevision(row) {
    if (!row.revision) throw new Error('The database change that tracks revisions has not been applied yet.');
    return { recipe: toRecipe(row), revision: row.revision, archived: Boolean(row.archived_at) };
}

// Returns { categories, recipes, archived, revisions, suggestions }.
//   recipes   the recipes in the book; archived: the archived ones (seen only when signed in)
//   revisions each recipe's revision by id, which every edit, archive or restore must name
//   suggestions  open suggestions, oldest first (signed in only; visitors never see them)
export async function readCookbook() {
    const [categories, rows, suggestions] = await Promise.all([
        readRows('categories?select=name&order=position,name'),
        readRows(`recipes?select=${COLUMNS}&order=title,id`),
        isSignedIn() ? readRows('suggestions?select=*&status=eq.open&order=created_at') : [],
    ]);
    if (rows.length >= MAX_ROWS) throw new Error('The cookbook is too big to read in one go, so nothing was done.');
    const found = rows.map(withRevision);
    return {
        categories: categories.map((row) => row.name),
        recipes: found.filter(({ archived }) => !archived).map(({ recipe }) => recipe),
        archived: found.filter(({ archived }) => archived).map(({ recipe }) => recipe),
        revisions: Object.fromEntries(found.map(({ recipe, revision }) => [recipe.id, revision])),
        suggestions,
    };
}

// What a suggestion changes, by field, compared with the recipe as it is now.
export function suggestionChanges(suggestion, recipe) {
    const proposed = toRecipe({ id: suggestion.recipe_id, ...suggestion.proposed });
    return { proposed, changed: recipe ? EDITABLE.filter((field) => !same(proposed[field], recipe[field])) : [] };
}

async function readOne(id) {
    const [row] = await readRows(byId(id));
    return row && withRevision(row);
}

// ---------- Photos ----------

// Returns a problem, or nothing if the photo is ready to publish.
export function checkPhoto(bytes) {
    if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return 'is not a JPEG';
    if (bytes.length > MAX_PHOTO_BYTES) return 'is over 2 MB';
    // Walk the header. Blocks E1 to EF (except color data, E2) can hold where and when a photo was taken.
    for (let at = 2; at + 4 <= bytes.length && bytes[at] === 0xff && bytes[at + 1] !== 0xda;) {
        const marker = bytes[at + 1];
        if ((marker > 0xe0 && marker <= 0xef && marker !== 0xe2 && marker !== 0xee) || marker === 0xfe) {
            return 'still has hidden details in it, such as where it was taken';
        }
        at += 2 + bytes[at + 2] * 256 + bytes[at + 3];
    }
}

// The same photo for the same recipe always gets the same name, so running a batch twice is harmless.
const photoName = (id, bytes) => `${UPLOADED}${createHash('sha256').update(id).update(bytes).digest('hex').slice(0, 32)}.jpg`;

// ---------- Planning ----------

const asLines = (field, value) => {
    if (field === 'instructions') return value;
    if (field !== 'ingredientGroups') return value ? [value] : [];
    return value.flatMap((group) => [...(group.name ? [`[${group.name}]`] : []), ...group.ingredients.map(toLine)]);
};

// Works out what a batch would do, without changing anything.
// photos is a Map of recipe id to the JPEG's bytes.
// problems stop the whole batch. skipped items are left alone while the rest go ahead.
export function planBatch(batch, book, photos = new Map()) {
    const plan = { categories: [], add: [], edit: [], archive: [], restore: [], rename: [], order: null, suggest: [], accept: [], decline: [], withdraw: [],
        done: [], skipped: [], notes: [], problems: [], nextPosition: book.categories.length + 1 };
    const { problems, skipped, done, notes } = plan;
    const live = new Map(book.recipes.map((recipe) => [recipe.id, recipe]));
    const archived = new Map((book.archived ?? []).map((recipe) => [recipe.id, recipe]));
    const { add: newCategories = [], rename = [], order } = batch.categories ?? {};
    const additions = [...(batch.recipes ?? []), ...(batch.add ?? [])]; // "recipes" is the app's own export format
    const edits = batch.edit ?? [];

    for (const key of Object.keys(batch)) if (!BATCH_KEYS.includes(key)) problems.push(`unknown part "${key}"`);
    for (const key of Object.keys(batch.categories ?? {})) if (!CATEGORY_KEYS.includes(key)) problems.push(`unknown category action "${key}"`);

    for (const name of newCategories) {
        if (typeof name !== 'string' || !name.trim() || name !== name.trim()) problems.push(`category "${name}" is not a usable name`);
        else if (book.categories.includes(name)) done.push(`category ${name}`);
        else plan.categories.push(name);
    }
    const categories = [...book.categories, ...plan.categories];

    const seen = new Set();
    const once = (id) => {
        if (seen.has(id)) problems.push(`${id}: included more than once`);
        seen.add(id);
    };
    const check = (recipe) => {
        const { errors, warnings } = checkRecipe(recipe, categories);
        const photo = photos.get(recipe?.id);
        const photoProblem = photo && checkPhoto(photo);
        if (photoProblem) errors.push(`the photo ${photoProblem}`);
        if (errors.length) problems.push(`${recipe?.title || recipe?.id}: ${errors.join('; ')}`);
        warnings.forEach((warning) => notes.push(`${recipe.title}: ${warning}`));
        return !errors.length;
    };
    const photoFor = (id) => photos.has(id) && photoName(id, photos.get(id));

    for (const recipe of additions) {
        once(recipe?.id);
        if (!check(recipe)) continue;
        if (recipe.photo) { problems.push(`${recipe.title}: list its picture under "photos" and leave "photo" empty`); continue; }
        const target = { ...recipe, photo: photoFor(recipe.id) || '' };
        const existing = live.get(recipe.id);
        if (existing && same(toRow(existing), toRow(target))) done.push(recipe.title);
        else if (existing) skipped.push(`${recipe.title}: already in the cookbook, and different. Use an edit to change it.`);
        else if (archived.has(recipe.id)) skipped.push(`${recipe.title}: an archived recipe has this id. Restore it instead.`);
        else {
            const twin = book.recipes.find(({ title }) => title.toLowerCase() === recipe.title.toLowerCase());
            if (twin) notes.push(`${recipe.title}: the cookbook already has a recipe with this name (${twin.id})`);
            plan.add.push(target);
        }
    }

    for (const { id, revision, set = {}, ...extra } of edits) {
        once(id);
        const wrong = [...Object.keys(extra), ...Object.keys(set).filter((field) => !EDITABLE.includes(field))];
        if (wrong.length) { problems.push(`${id}: cannot change "${wrong.join('", "')}"`); continue; }
        if (!revision) { problems.push(`${id}: needs the "revision" it had when it was read`); continue; }
        if (set.photo) { problems.push(`${id}: list its picture under "photos". "photo" can only be emptied.`); continue; }
        const before = live.get(id);
        if (!before) { skipped.push(`${id}: ${archived.has(id) ? 'archived' : 'no longer in the cookbook'}`); continue; }
        const after = { ...before, ...set, ...(photoFor(id) && { photo: photoFor(id) }) };
        const changed = EDITABLE.filter((field) => !same(before[field], after[field]));
        if (!changed.length) { done.push(before.title); continue; }
        if (book.revisions[id] !== revision) {
            skipped.push(`${before.title}: someone changed it since it was last read`);
            continue;
        }
        if (check(after)) plan.edit.push({ id, title: before.title, revision, before, after, changed });
    }

    // Archiving hides a recipe from the book; restoring brings it back. Both name the revision that was read.
    for (const [kind, from, to] of [['archive', live, archived], ['restore', archived, live]]) {
        for (const { id, revision, ...extra } of batch[kind] ?? []) {
            once(id);
            if (Object.keys(extra).length) { problems.push(`${id}: ${kind} takes only "id" and "revision"`); continue; }
            if (!revision) { problems.push(`${id}: needs the "revision" it had when it was read`); continue; }
            const recipe = from.get(id);
            if (!recipe) { (to.has(id) ? done : skipped).push(`${id}: ${to.has(id) ? `already ${kind}d` : 'not in the cookbook'}`); continue; }
            if (book.revisions[id] !== revision) { skipped.push(`${recipe.title}: someone changed it since it was last read`); continue; }
            plan[kind].push({ id, title: recipe.title, revision });
        }
    }
    // Suggestions. suggest: { id, revision, set, note } proposes a change for the recipe's steward to decide.
    // A picture listed under "photos" for that recipe is suggested with it, kept private until accepted.
    // accept: { suggestion, revision, overNewerChanges? }, decline: { suggestion, note? }, withdraw: { suggestion }.
    for (const { id, revision, set = {}, note = '', ...extra } of batch.suggest ?? []) {
        once(id);
        const wrong = [...Object.keys(extra), ...Object.keys(set).filter((field) => !EDITABLE.includes(field) || field === 'photo')];
        if (wrong.length) { problems.push(`${id}: a suggestion cannot change "${wrong.join('", "')}"`); continue; }
        if (!revision) { problems.push(`${id}: needs the "revision" it had when it was read`); continue; }
        const before = live.get(id);
        if (!before) { skipped.push(`${id}: ${archived.has(id) ? 'archived' : 'no longer in the cookbook'}`); continue; }
        const after = { ...before, ...set };
        const changed = EDITABLE.filter((field) => !same(before[field], after[field]));
        const photo = photos.has(id);
        if (!changed.length && !photo) { problems.push(`${before.title}: the suggestion changes nothing`); continue; }
        if (book.revisions[id] !== revision) { skipped.push(`${before.title}: someone changed it since it was last read`); continue; }
        if (check(after)) plan.suggest.push({ id, title: before.title, revision, before, after, changed, note, photo });
    }
    const openById = new Map((book.suggestions ?? []).map((item) => [item.id, item]));
    const decided = new Set();
    const findOpen = (kind, suggestion) => {
        if (!Number.isInteger(suggestion)) { problems.push(`${kind}: "suggestion" must be a suggestion's number`); return null; }
        if (decided.has(suggestion)) { problems.push(`suggestion ${suggestion}: included more than once`); return null; }
        decided.add(suggestion);
        const found = openById.get(suggestion);
        if (!found) skipped.push(`suggestion ${suggestion}: not open (already decided, withdrawn, or not found)`);
        return found;
    };
    const recipeOf = (item) => live.get(item.recipe_id) ?? archived.get(item.recipe_id);
    for (const { suggestion, revision, overNewerChanges = false, ...extra } of batch.accept ?? []) {
        if (Object.keys(extra).length) { problems.push(`suggestion ${suggestion}: accept takes "suggestion", "revision" and "overNewerChanges"`); continue; }
        const item = findOpen('accept', suggestion);
        if (!item) continue;
        const recipe = live.get(item.recipe_id);
        if (!recipe) { skipped.push(`suggestion ${suggestion}: its recipe is archived or gone`); continue; }
        if (!revision) { problems.push(`suggestion ${suggestion}: needs the recipe's "revision" as it was read`); continue; }
        if (book.revisions[recipe.id] !== revision) { skipped.push(`${recipe.title}: someone changed it since it was last read`); continue; }
        if (item.base_revision !== revision && overNewerChanges !== true) {
            skipped.push(`${recipe.title}: suggestion ${suggestion} is older than the recipe; accepting would replace newer changes. Add "overNewerChanges": true only if that is wanted.`);
            continue;
        }
        if (item.base_revision !== revision) notes.push(`${recipe.title}: accepting suggestion ${suggestion} replaces changes made after it`);
        const { proposed, changed } = suggestionChanges(item, recipe);
        plan.accept.push({ suggestion, revision, overNewerChanges: item.base_revision !== revision, title: recipe.title, author: item.author_name,
            before: recipe, after: proposed, changed: changed.filter((field) => field !== 'photo'), photo: Boolean(item.photo) });
    }
    for (const { suggestion, note = '', ...extra } of batch.decline ?? []) {
        if (Object.keys(extra).length) { problems.push(`suggestion ${suggestion}: decline takes "suggestion" and "note"`); continue; }
        const item = findOpen('decline', suggestion);
        if (item) plan.decline.push({ suggestion, note, title: recipeOf(item)?.title ?? item.recipe_id, author: item.author_name });
    }
    for (const { suggestion, ...extra } of batch.withdraw ?? []) {
        if (Object.keys(extra).length) { problems.push(`suggestion ${suggestion}: withdraw takes only "suggestion"`); continue; }
        const item = findOpen('withdraw', suggestion);
        if (item) plan.withdraw.push({ suggestion, title: recipeOf(item)?.title ?? item.recipe_id });
    }
    for (const { id } of plan.accept.map(({ before }) => before)) {
        if (seen.has(id)) problems.push(`${id}: accept a suggestion in a batch of its own, not with other changes to the same recipe`);
    }

    for (const id of photos.keys()) if (!seen.has(id)) problems.push(`${id}: has a photo but no recipe in this batch`);

    // Renaming a category also changes its recipes, which would make every other edit look out of date.
    if (rename.length && (additions.length || edits.length || batch.archive?.length || batch.restore?.length)) {
        problems.push('category renames need a batch of their own');
    }
    for (const { from, to } of rename) {
        if (!to?.trim() || to !== to.trim()) problems.push(`category "${to}" is not a usable name`);
        else if (!categories.includes(from)) (categories.includes(to) ? done : skipped).push(`category ${from}: not in the cookbook`);
        else if (categories.includes(to)) problems.push(`category "${to}" already exists`);
        else plan.rename.push({ from, to });
    }
    if (order) {
        const final = categories.map((name) => plan.rename.find(({ from }) => from === name)?.to ?? name);
        if (!same([...order].sort(), [...final].sort())) problems.push(`category order must list exactly: ${final.join(', ')}`);
        else if (!same(order, final)) plan.order = order;
    }
    plan.count = plan.categories.length + plan.add.length + plan.edit.length + plan.archive.length + plan.restore.length
        + plan.rename.length + (plan.order ? 1 : 0) + plan.suggest.length + plan.accept.length + plan.decline.length + plan.withdraw.length;
    // Identifies this exact plan. An approval for one plan cannot be used for another.
    plan.code = createHash('sha256').update(JSON.stringify(plan)).digest('hex').slice(0, 8);
    return plan;
}

// The plan in plain words: one line per new recipe, and before and after for every edit.
export function describePlan(plan) {
    const lines = [];
    const section = (title, items) => { if (items.length) lines.push('', `${title} (${items.length})`, ...items.map((item) => `  ${item}`)); };
    section('PROBLEMS', plan.problems);
    section('NEW CATEGORIES', plan.categories);
    section('NEW RECIPES', plan.add.map((recipe) => {
        const ingredients = recipe.ingredientGroups.reduce((total, group) => total + group.ingredients.length, 0);
        return `${recipe.title} | ${recipe.category} | ${ingredients} ingredients, ${recipe.instructions.length} steps${recipe.photo ? ', photo' : ''}`;
    }));
    const changes = ({ before, after, changed }) => changed.flatMap((field) => {
        if (field === 'photo') return [`    photo: ${after.photo ? (before.photo ? 'replaced' : 'added') : 'removed from the recipe'}`];
        const [old, now] = [asLines(field, before[field]), asLines(field, after[field])];
        const [gone, added] = [old.filter((line) => !now.includes(line)), now.filter((line) => !old.includes(line))];
        const moved = !gone.length && !added.length ? ['      (same lines, new order or wording of amounts)'] : [];
        return [`    ${field}:`, ...gone.map((line) => `      - ${line}`), ...added.map((line) => `      + ${line}`), ...moved];
    });
    section('CHANGED RECIPES', plan.edit.map((item) => [item.title, ...changes(item)].join('\n  ')));
    section('SUGGESTIONS TO SEND (nothing changes until the steward accepts)', plan.suggest.map((item) => [item.title, ...changes(item),
        ...(item.photo ? ['    photo: a new photo, kept private until accepted'] : []), ...(item.note ? [`    note: ${item.note}`] : [])].join('\n  ')));
    section('ACCEPT SUGGESTIONS (the recipe changes)', plan.accept.map((item) => [`#${item.suggestion} ${item.title}, from ${item.author}${item.overNewerChanges ? ' (replaces newer changes)' : ''}`,
        ...changes(item), ...(item.photo ? ['    photo: the suggested photo is published (look at it in the app first)'] : [])].join('\n  ')));
    section('DECLINE SUGGESTIONS', plan.decline.map(({ suggestion, title, author, note }) => `#${suggestion} ${title}, from ${author}${note ? `: ${note}` : ''}`));
    section('WITHDRAW SUGGESTIONS', plan.withdraw.map(({ suggestion, title }) => `#${suggestion} ${title}`));
    section('ARCHIVED (hidden from the book, can be restored)', plan.archive.map(({ title }) => title));
    section('RESTORED', plan.restore.map(({ title }) => title));
    section('RENAMED CATEGORIES', plan.rename.map(({ from, to }) => `${from} -> ${to}`));
    if (plan.order) section('CATEGORY ORDER', [plan.order.join(', ')]);
    section('SKIPPED, left as they are', plan.skipped);
    section('ALREADY DONE', plan.done);
    section('NOTES', plan.notes);
    return lines.join('\n').trim();
}

// ---------- Applying ----------


async function storePhoto(name, bytes) {
    try {
        await uploadPhoto(name, new Blob([bytes], { type: 'image/jpeg' }));
    } catch (error) {
        if (!/already exists/i.test(error.message)) throw error; // an earlier run of this batch uploaded it
    }
}

// Carries out a plan. A replaced photo's old file stays in storage.
// A photo is uploaded only after checking that its recipe can still be saved. If someone gets in between,
// the unused file is named in the results, because the agent may not delete it.
// Returns [{ title, result: 'saved' | 'skipped' | 'failed', reason }]. Stops early if the connection is lost.
export async function applyPlan(plan, photos = new Map(), report = () => {}) {
    if (plan.problems.length) throw new Error('This batch has problems, so nothing was changed.');
    const results = [];
    const record = (title, result, reason = '') => { const entry = { title, result, reason }; results.push(entry); report(entry); };

    let uploaded; // the photo stored for the change in progress
    async function addPhoto(name, bytes, stillGood) {
        if (!await stillGood()) throw new Error('The recipe changed just now.');
        await storePhoto(name, bytes);
        uploaded = name;
    }
    // Runs one change. If it fails, the live recipe decides what really happened.
    async function attempt(title, action, recheck) {
        uploaded = '';
        try {
            await action();
            record(title, 'saved');
        } catch (error) {
            let connected = Boolean(error.status);
            let verdict;
            if (recheck) try { verdict = await recheck(); connected = true; } catch { /* still offline */ }
            const [result, reason = ''] = verdict ?? ['failed', error.message];
            const unused = uploaded && result === 'skipped' ? `; its photo ${uploaded} was stored but is not used` : '';
            record(title, result, reason + unused);
            return connected;
        }
        return true;
    }
    const steps = [
        ...plan.categories.map((name, index) => () => attempt(`category ${name}`, () => addCategory(name, plan.nextPosition + index))),
        ...plan.add.map((recipe) => () => attempt(recipe.title, async () => {
            if (recipe.photo) await addPhoto(recipe.photo, photos.get(recipe.id), async () => !await readOne(recipe.id));
            await callFunction('create_recipe', { recipe: toRow(recipe) }); // adds only: an existing id is refused
        }, async () => {
            const now = await readOne(recipe.id);
            if (!now) return undefined;
            return same(toRow(now.recipe), toRow(recipe)) ? ['saved'] : ['skipped', 'someone added it first'];
        })),
        ...plan.edit.map(({ id, title, revision, after, changed }) => () => attempt(title, async () => {
            if (changed.includes('photo') && after.photo) {
                await addPhoto(after.photo, photos.get(id), async () => (await readOne(id))?.revision === revision);
            }
            // The database checks the revision and saves in one step, so an edit cannot slip in between.
            await callFunction('save_recipe', { id, expected_revision: revision, recipe: toRow(after) });
        }, async () => {
            const now = await readOne(id);
            if (!now) return ['skipped', 'it is no longer in the cookbook'];
            if (now.revision === revision) return undefined;
            return same(toRow(now.recipe), toRow(after)) ? ['saved'] : ['skipped', 'someone changed it since it was last read'];
        })),
        ...[...plan.archive.map((item) => ({ ...item, kind: 'archive' })), ...plan.restore.map((item) => ({ ...item, kind: 'restore' }))]
            .map(({ id, title, revision, kind }) => () => attempt(`${kind} ${title}`,
                () => callFunction(`${kind}_recipe`, { id, expected_revision: revision }),
                async () => {
                    const now = await readOne(id);
                    if (!now) return ['skipped', 'it is no longer in the cookbook'];
                    if (now.revision === revision) return undefined;
                    return now.archived === (kind === 'archive') ? ['saved'] : ['skipped', 'someone changed it since it was last read'];
                })),
        ...plan.suggest.map(({ id, title, revision, after, note, photo }) => () => attempt(`suggest ${title}`, async () => {
            const recipe = { ...after };
            if (photo) {
                recipe.photo = `${userId()}/${randomUUID()}.jpg`;
                await uploadSuggestedPhoto(recipe.photo, new Blob([photos.get(id)], { type: 'image/jpeg' })); // checked: a JPEG with no hidden details
            }
            return callFunction('suggest_change', { id, expected_revision: revision, recipe: toRow(recipe), note });
        })),
        // With a photo, the same three steps as the app: name the public copy, copy it, accept (which checks the copy).
        ...plan.accept.map(({ suggestion, title, revision, overNewerChanges, photo }) => () => attempt(`accept #${suggestion} ${title}`, async () => {
            if (photo) {
                const { from, to } = await callFunction('begin_photo_publish', { suggestion_id: suggestion, expected_revision: revision });
                await publishSuggestedPhoto(from, to);
            }
            return callFunction('accept_suggestion', { suggestion_id: suggestion, expected_revision: revision, over_newer_changes: overNewerChanges });
        })),
        ...plan.decline.map(({ suggestion, title, note }) => () => attempt(`decline #${suggestion} ${title}`,
            () => callFunction('decline_suggestion', { suggestion_id: suggestion, note }))),
        ...plan.withdraw.map(({ suggestion, title }) => () => attempt(`withdraw #${suggestion} ${title}`,
            () => callFunction('withdraw_suggestion', { suggestion_id: suggestion }))),
        ...plan.rename.map(({ from, to }) => () => attempt(`category ${from} -> ${to}`, () => renameCategory(from, to))),
        ...(plan.order ?? []).map((name, index) => () => attempt(`category order: ${name}`,
            () => writeRows(`categories?name=eq.${encodeURIComponent(name)}`, 'PATCH', { position: index + 1 }))),
    ];
    for (const [index, step] of steps.entries()) {
        if (!await step()) {
            const left = steps.length - index - 1;
            if (left) record(`${left} more change(s)`, 'failed', 'not tried, because the connection was lost. Run the same batch again.');
            break;
        }
    }
    return results;
}
