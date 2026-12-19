// Checks a folder of recipe files and adds them to the cookbook.
//   node scripts/import-recipes.mjs <folder> --check   report problems only, change nothing
//   node scripts/import-recipes.mjs <folder>           add or update recipes in data/recipes.json
// A recipe with the same id is replaced. If any file has a problem, nothing is written.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkRecipe } from '../js/recipe-format.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const bookPath = join(root, 'data/recipes.json');
const checkOnly = process.argv.includes('--check');
const folder = process.argv.slice(2).find((argument) => !argument.startsWith('--'));

if (!folder || !existsSync(folder)) {
    console.error('Usage: node scripts/import-recipes.mjs <folder> [--check]');
    process.exit(1);
}
const files = readdirSync(folder).filter((file) => file.endsWith('.json')).sort();
if (!files.length) {
    console.error(`No .json files found in ${folder}`);
    process.exit(1);
}

const book = JSON.parse(readFileSync(bookPath, 'utf8'));
const recipes = new Map(book.recipes.map((recipe) => [recipe.id, recipe]));
let failed = 0;

for (const file of files) {
    let recipe;
    let result;
    try {
        recipe = JSON.parse(readFileSync(join(folder, file), 'utf8'));
        result = checkRecipe(recipe, book.categories);
        if (recipe?.id !== basename(file, '.json')) result.errors.push(`file name must match id "${recipe?.id}"`);
        if (recipe?.photo && !existsSync(join(root, 'images', recipe.photo))) {
            result.warnings.push(`images/${recipe.photo} is not there yet; a placeholder will show`);
        }
    } catch (error) {
        result = { errors: [`not valid JSON (${error.message})`], warnings: [] };
    }
    console.log(`${result.errors.length ? 'FIX' : 'OK '}  ${file}`);
    result.errors.forEach((message) => console.log(`       ${message}`));
    result.warnings.forEach((message) => console.log(`       note: ${message}`));
    if (result.errors.length) failed += 1;
    else recipes.set(recipe.id, recipe);
}

console.log(`\n${files.length - failed} ready, ${failed} to fix.`);
if (failed) process.exitCode = 1;
if (failed || checkOnly) {
    console.log('Nothing was changed.');
} else {
    book.recipes = [...recipes.values()].sort((a, b) => a.title.localeCompare(b.title));
    writeFileSync(bookPath, `${JSON.stringify(book, null, 2)}\n`);
    console.log(`Saved. The cookbook now has ${book.recipes.length} recipe(s).`);
}
