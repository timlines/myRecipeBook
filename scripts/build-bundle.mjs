// Rebuilds data/recipes.json, the copy of the book the site shows when Supabase cannot be reached.
//   node scripts/build-bundle.mjs
// It reads exactly what a visitor sees (the public key, never a sign-in), so archived recipes can
// never end up in the bundle. It refuses to write if anything looks wrong.
// The bundle is a dated snapshot: a recipe archived after it was built stays in it until the next build.
// So rebuild it whenever recipes are archived (the rollout and the archive checklist both say so).
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { toRecipe } from '../js/book.js';
import { SUPABASE_KEY, SUPABASE_URL } from '../js/config.js';
import { checkRecipe } from '../js/recipe-format.js';

export async function buildBundle(fetchImpl = fetch) {
    const read = async (query) => {
        // The public key only: no Authorization header, so this is a visitor's view.
        const response = await fetchImpl(`${SUPABASE_URL}/rest/v1/${query}`, { headers: { apikey: SUPABASE_KEY } });
        if (!response.ok) {
            const body = await response.json().catch(() => ({}));
            throw Object.assign(new Error(`Could not read ${query.split('?')[0]} (HTTP ${response.status}).`), { code: body?.code });
        }
        return response.json();
    };
    const columns = 'id,title,chef,category,yield,photo,source_url,notes,ingredient_groups,instructions,archived_at';
    const [categoryRows, rows] = await Promise.all([
        read('categories?select=name&order=position,name'),
        // "Added by" names too, once family editing is there. Only a missing column (before the migration) means
        // building without them; any other failure stops the build (Codex review 3).
        read(`recipes?select=${columns},added_by&archived_at=is.null&order=title`).catch((error) => {
            if (error.code !== '42703') throw error;
            return read(`recipes?select=${columns}&archived_at=is.null&order=title`);
        }),
    ]);
    if (rows.some((row) => row.archived_at)) throw new Error('An archived recipe came back. Nothing was written.');
    const categories = categoryRows.map((row) => row.name);
    const recipes = rows.map(toRecipe);
    const problems = recipes.flatMap((recipe) => checkRecipe(recipe, categories).errors.map((error) => `${recipe.id}: ${error}`));
    if (!recipes.length || problems.length) throw new Error(`Nothing was written. ${problems.join('; ') || 'No recipes came back.'}`);
    // builtAt lets the site say how old this copy is when it has to show it. addedBy keeps "Added by" names
    // (kept apart from the recipes, which stay in the recipe format).
    const addedBy = Object.fromEntries(rows.filter((row) => row.added_by).map((row) => [row.id, row.added_by]));
    return { builtAt: new Date().toISOString(), categories, recipes, ...(Object.keys(addedBy).length ? { addedBy } : {}) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const book = await buildBundle();
    writeFileSync(new URL('../data/recipes.json', import.meta.url), `${JSON.stringify(book, null, 2)}\n`);
    console.log(`Wrote ${book.recipes.length} recipes to data/recipes.json`);
}
