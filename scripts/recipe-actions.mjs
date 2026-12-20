// Everything an agent may do to the live cookbook: read it, plan a batch, apply it, delete one recipe.
// recipes.mjs is the command line on top. Nothing here reads files or asks questions, so other tools can reuse it.
// Supabase is the only source. This never falls back to the copy bundled with the site.
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { addCategory, renameCategory, toRecipe, toRow } from '../js/book.js';
import { toLine } from '../js/ingredient-text.js';
import { checkRecipe } from '../js/recipe-format.js';
import { deletePhoto, photoUrl, readRows, uploadPhoto, writeRows } from '../js/supabase.js';

const UPLOADED = 'upload-'; // the app's prefix for photos kept in Supabase
const MAX_PHOTO_BYTES = 2097152; // the storage bucket refuses anything larger
const MAX_ROWS = 1000; // Supabase returns no more than this at once
const EDITABLE = ['title', 'chef', 'category', 'yield', 'sourceUrl', 'notes', 'ingredientGroups', 'instructions', 'photo'];
const BATCH_KEYS = ['add', 'recipes', 'edit', 'photos', 'categories'];
const CATEGORY_KEYS = ['add', 'rename', 'order'];

const COLUMNS = { sourceUrl: 'source_url', ingredientGroups: 'ingredient_groups' }; // the rest match their field names

// Ignores the order of keys, because the database returns ingredients with theirs rearranged.
const same = isDeepStrictEqual;
const byId = (id) => `recipes?id=eq.${encodeURIComponent(id)}`;
const atVersion = (id, updatedAt) => `${byId(id)}&updated_at=eq.${encodeURIComponent(updatedAt)}`;

// ---------- Reading ----------

function withVersion(row) {
    if (!row.updated_at) throw new Error('The database change that tracks edits has not been applied yet.');
    return { recipe: toRecipe(row), updatedAt: row.updated_at };
}

// Returns { categories, recipes, updatedAt }, where updatedAt holds each recipe's last change by id.
export async function readCookbook() {
    const [categories, rows] = await Promise.all([
        readRows('categories?select=name&order=position,name'),
        readRows('recipes?select=*&order=title,id'),
    ]);
    if (rows.length >= MAX_ROWS) throw new Error('The cookbook is too big to read in one go, so nothing was done.');
    const found = rows.map(withVersion);
    return {
        categories: categories.map((row) => row.name),
        recipes: found.map(({ recipe }) => recipe),
        updatedAt: Object.fromEntries(found.map(({ recipe, updatedAt }) => [recipe.id, updatedAt])),
    };
}

async function readOne(id) {
    const [row] = await readRows(`${byId(id)}&select=*`);
    return row && withVersion(row);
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
    const plan = { categories: [], add: [], edit: [], rename: [], order: null, done: [], skipped: [], notes: [], problems: [], nextPosition: book.categories.length + 1 };
    const { problems, skipped, done, notes } = plan;
    const live = new Map(book.recipes.map((recipe) => [recipe.id, recipe]));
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
        else {
            const twin = book.recipes.find(({ title }) => title.toLowerCase() === recipe.title.toLowerCase());
            if (twin) notes.push(`${recipe.title}: the cookbook already has a recipe with this name (${twin.id})`);
            plan.add.push(target);
        }
    }

    for (const { id, updatedAt, set = {}, ...extra } of edits) {
        once(id);
        const wrong = [...Object.keys(extra), ...Object.keys(set).filter((field) => !EDITABLE.includes(field))];
        if (wrong.length) { problems.push(`${id}: cannot change "${wrong.join('", "')}"`); continue; }
        if (!updatedAt) { problems.push(`${id}: needs the "updatedAt" it had when it was read`); continue; }
        if (set.photo) { problems.push(`${id}: list its picture under "photos". "photo" can only be emptied.`); continue; }
        const before = live.get(id);
        if (!before) { skipped.push(`${id}: no longer in the cookbook`); continue; }
        const after = { ...before, ...set, ...(photoFor(id) && { photo: photoFor(id) }) };
        const changed = EDITABLE.filter((field) => !same(before[field], after[field]));
        if (!changed.length) { done.push(before.title); continue; }
        if (book.updatedAt[id] !== updatedAt) {
            skipped.push(`${before.title}: someone changed it since it was last read`);
            continue;
        }
        if (check(after)) plan.edit.push({ id, title: before.title, updatedAt, before, after, changed });
    }
    for (const id of photos.keys()) if (!seen.has(id)) problems.push(`${id}: has a photo but no recipe in this batch`);

    // Renaming a category also changes its recipes, which would make every other edit look out of date.
    if (rename.length && (additions.length || edits.length)) problems.push('category renames need a batch of their own');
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
    plan.count = plan.categories.length + plan.add.length + plan.edit.length + plan.rename.length + (plan.order ? 1 : 0);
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
    section('CHANGED RECIPES', plan.edit.map(({ title, before, after, changed }) => [title, ...changed.flatMap((field) => {
        if (field === 'photo') return [`    photo: ${after.photo ? (before.photo ? 'replaced' : 'added') : 'removed from the recipe'}`];
        const [old, now] = [asLines(field, before[field]), asLines(field, after[field])];
        const [gone, added] = [old.filter((line) => !now.includes(line)), now.filter((line) => !old.includes(line))];
        const moved = !gone.length && !added.length ? ['      (same lines, new order or wording of amounts)'] : [];
        return [`    ${field}:`, ...gone.map((line) => `      - ${line}`), ...added.map((line) => `      + ${line}`), ...moved];
    })].join('\n  ')));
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

// Carries out a plan. Nothing here can delete: a replaced photo's file stays in storage.
// Returns [{ title, result: 'saved' | 'skipped' | 'failed', reason }]. Stops early if the connection is lost.
export async function applyPlan(plan, photos = new Map(), report = () => {}) {
    if (plan.problems.length) throw new Error('This batch has problems, so nothing was changed.');
    const results = [];
    const record = (title, result, reason = '') => { const entry = { title, result, reason }; results.push(entry); report(entry); };

    // Runs one change. If it fails, the live recipe decides what really happened.
    async function attempt(title, action, recheck) {
        try {
            await action();
            record(title, 'saved');
        } catch (error) {
            let connected = Boolean(error.status);
            let verdict;
            if (recheck) try { verdict = await recheck(); connected = true; } catch { /* still offline */ }
            record(title, ...(verdict ?? ['failed', error.message]));
            return connected;
        }
        return true;
    }
    const steps = [
        ...plan.categories.map((name, index) => () => attempt(`category ${name}`, () => addCategory(name, plan.nextPosition + index))),
        ...plan.add.map((recipe) => () => attempt(recipe.title, async () => {
            if (recipe.photo) await storePhoto(recipe.photo, photos.get(recipe.id));
            await writeRows('recipes', 'POST', toRow(recipe)); // adds only: an existing recipe is refused, never replaced
        }, async () => {
            const now = await readOne(recipe.id);
            if (!now) return undefined;
            return same(toRow(now.recipe), toRow(recipe)) ? ['saved'] : ['skipped', 'someone added it first'];
        })),
        ...plan.edit.map(({ id, title, updatedAt, after, changed }) => () => attempt(title, async () => {
            if (changed.includes('photo') && after.photo) {
                if ((await readOne(id))?.updatedAt !== updatedAt) throw new Error('someone changed it');
                await storePhoto(after.photo, photos.get(id));
            }
            const changes = Object.fromEntries(changed.map((field) => [COLUMNS[field] ?? field, after[field]]));
            // The database compares the version and writes in one step, so an edit cannot slip in between.
            await writeRows(atVersion(id, updatedAt), 'PATCH', changes);
        }, async () => {
            const now = await readOne(id);
            if (!now) return ['skipped', 'it was deleted'];
            if (now.updatedAt === updatedAt) return undefined;
            return same(toRow(now.recipe), toRow(after)) ? ['saved'] : ['skipped', 'someone changed it since it was last read'];
        })),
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

// ---------- Deleting, always one named recipe ----------

// Returns the uploaded photo that only this recipe uses, if there is one.
export function ownPhoto(recipe, book) {
    const shared = book.recipes.some((other) => other.id !== recipe.id && other.photo === recipe.photo);
    return recipe.photo.startsWith(UPLOADED) && !shared ? recipe.photo : '';
}

export async function fetchPhoto(name) {
    const response = await fetch(photoUrl(name), { signal: AbortSignal.timeout(60000) });
    if (!response.ok) throw new Error(`The photo could not be backed up (HTTP ${response.status}), so nothing was deleted.`);
    return new Uint8Array(await response.arrayBuffer());
}

// Deletes the recipe only if it is still the version that was shown. Returns false if its photo was left behind.
export async function deleteOne(id, updatedAt, photo) {
    await writeRows(atVersion(id, updatedAt), 'DELETE');
    return !photo || deletePhoto(photo).then(() => true, () => false);
}
