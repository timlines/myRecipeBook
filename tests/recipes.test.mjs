import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { checkRecipe } from '../js/recipe-format.js';
import { findRecipes } from '../js/search.js';

const projectRoot = new URL('../', import.meta.url);
const readJson = (path) => JSON.parse(readFileSync(new URL(path, projectRoot), 'utf8'));
const book = readJson('data/recipes.json');
const example = readJson('docs/example-recipe.json');

test('Every recipe in the cookbook is valid, unique and has its photo', () => {
    assert.ok(book.recipes.length > 0);
    assert.equal(new Set(book.recipes.map((recipe) => recipe.id)).size, book.recipes.length, 'duplicate id');
    for (const recipe of book.recipes) {
        assert.deepEqual(checkRecipe(recipe, book.categories).errors, [], recipe.id);
        // Photos uploaded through the website live in Supabase storage (and in the recovery backups), not in images/.
        if (recipe.photo && !recipe.photo.startsWith('upload-')) {
            assert.ok(existsSync(new URL(`images/${recipe.photo}`, projectRoot)), `${recipe.id}: photo missing`);
        }
    }
});

test('Mistakes are caught before a recipe is published', () => {
    const errorsAfter = (change) => {
        const recipe = structuredClone(example);
        change(recipe);
        return checkRecipe(recipe, book.categories).errors.join('\n');
    };
    const firstItem = (recipe) => recipe.ingredientGroups[0].ingredients[0];
    assert.equal(errorsAfter(() => {}), '');
    assert.match(errorsAfter((r) => { r.needsReview.push('smudged'); }), /needs review: smudged/);
    assert.match(errorsAfter((r) => { r.category = 'Bread'; }), /not one of/);
    assert.match(errorsAfter((r) => { delete r.chef; }), /"chef" is missing/);
    assert.match(errorsAfter((r) => { r.cheff = ''; }), /unknown field/);
    assert.match(errorsAfter((r) => { r.sourceUrl = 'javascript:alert(1)'; }), /sourceUrl/);
    assert.match(errorsAfter((r) => { firstItem(r).amount = 2; }), /text in quotes/);
    assert.match(errorsAfter((r) => { firstItem(r).amount = '?'; }), /cannot read amount/);
    assert.match(errorsAfter((r) => { firstItem(r).amount = ''; }), /no amount/);
    assert.match(errorsAfter((r) => { r.ingredientGroups = [null]; r.instructions = [3]; }), /group 1[\s\S]*instruction 1/);
});

test('A recipe without directions is allowed, with a note', () => {
    const { errors, warnings } = checkRecipe({ ...example, instructions: [] }, book.categories);
    assert.deepEqual(errors, []);
    assert.match(warnings.join(), /no directions yet/);
});

test('Search matches titles and ingredients, within a category', () => {
    const titles = (filters) => findRecipes([example], filters).map((recipe) => recipe.title);
    assert.deepEqual(titles({}), ['Cloud Biscuits']);
    assert.deepEqual(titles({ text: 'CLOUD shortening' }), ['Cloud Biscuits']);
    assert.deepEqual(titles({ text: 'cloud chicken' }), []);
    assert.deepEqual(titles({ category: 'Desserts' }), []);
});
