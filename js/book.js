// The cookbook's data: loads it, saves changes, and falls back to the copy bundled with the site.
import { deletePhoto, photoUrl, readRows, uploadPhoto, writeRows } from './supabase.js';

const BUNDLED_PATH = 'data/recipes.json';
const UPLOADED = 'upload-'; // photos added in the app; all others ship with the site in images/

let bookPromise; // the book is fetched once, then reused until something changes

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

async function fetchBook() {
    try {
        const [categories, recipes] = await Promise.all([
            readRows('categories?select=name&order=position,name'),
            readRows('recipes?select=*&order=title'),
        ]);
        return { live: true, categories: categories.map((row) => row.name), recipes: recipes.map(toRecipe) };
    } catch (error) {
        console.warn('Using the bundled cookbook:', error.message);
        const response = await fetch(BUNDLED_PATH);
        if (!response.ok) throw new Error(`Could not load the cookbook (HTTP ${response.status}).`);
        return { live: false, ...await response.json() };
    }
}

export function loadBook() {
    bookPromise ??= fetchBook();
    return bookPromise;
}

export function forgetBook() {
    bookPromise = undefined;
}

export const photoSource = (name) => (name.startsWith(UPLOADED) ? photoUrl(name) : `images/${name}`);

// Removing an old photo is tidying up. If it fails, the recipe change still stands.
async function discardPhoto(name) {
    if (name.startsWith(UPLOADED)) await deletePhoto(name).catch((error) => console.warn('Photo not removed:', error.message));
}

// Saves a new recipe, or the changed version of "original". newPhoto is an optional image to upload.
export async function saveRecipe(recipe, original, newPhoto) {
    const saved = { ...recipe };
    if (newPhoto) {
        saved.photo = `${UPLOADED}${crypto.randomUUID()}.jpg`;
        await uploadPhoto(saved.photo, newPhoto);
    }
    try {
        if (original) await writeRows(`recipes?id=eq.${encodeURIComponent(original.id)}`, 'PATCH', toRow(saved));
        else await writeRows('recipes', 'POST', toRow(saved));
    } catch (error) {
        if (newPhoto) await discardPhoto(saved.photo);
        if (error.code === '23505') throw new Error('There is already a recipe with that name.');
        throw error;
    }
    if (original && original.photo !== saved.photo) await discardPhoto(original.photo);
    forgetBook();
}

export async function deleteRecipe(recipe) {
    await writeRows(`recipes?id=eq.${encodeURIComponent(recipe.id)}`, 'DELETE');
    await discardPhoto(recipe.photo);
    forgetBook();
}

// Adds recipes, replacing any with the same id.
export async function importRecipes(recipes) {
    await writeRows('recipes', 'POST', recipes.map(toRow), 'return=representation,resolution=merge-duplicates');
    forgetBook();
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
