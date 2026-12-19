import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { toRecipe, toRow } from '../js/book.js';
import { parseIngredient, parseSteps, slugify, toLine } from '../js/ingredient-text.js';
import { readImport } from '../js/manage.js';
import { formatIngredient } from '../js/measurements.js';

const book = JSON.parse(readFileSync(new URL('../data/recipes.json', import.meta.url), 'utf8'));
const example = JSON.parse(readFileSync(new URL('../docs/example-recipe.json', import.meta.url), 'utf8'));

test('Typed ingredients become amount, unit and name', () => {
    const expected = {
        '1 1/2 cups flour': ['1 1/2', 'cup', 'flour'],
        '2 T. butter': ['2', 'tbsp', 'butter'],
        '2 t. dill weed': ['2', 'tsp', 'dill weed'],
        '1 Tablespoon sugar': ['1', 'tbsp', 'sugar'],
        '2-3 cloves garlic, minced': ['2-3', 'clove', 'garlic, minced'],
        '1 1/2 - 2 cups milk': ['1 1/2 - 2', 'cup', 'milk'],
        '½ cup milk': ['½', 'cup', 'milk'],
        '8 fl oz cream': ['8', 'fl oz', 'cream'],
        '3 eggs': ['3', '', 'eggs'],
        '3 cloves': ['3', '', 'cloves'],
        '1 (14 oz) can tomatoes': ['1', '', '(14 oz) can tomatoes'],
        '2 boxes jello': ['2', 'box', 'jello'],
        'salt to taste': ['', '', 'salt to taste'],
        'about 2 cups flour': ['', '', 'about 2 cups flour'],
        '1-1/2 cups flour': ['', '', '1-1/2 cups flour'],
        '2-inch piece ginger': ['', '', '2-inch piece ginger'],
    };
    for (const [line, [amount, unit, name]] of Object.entries(expected)) {
        assert.deepEqual(parseIngredient(line), { amount, unit, name }, line);
    }
});

test('Opening and saving a recipe without changes leaves its ingredients alone', () => {
    const unusual = [{ amount: '2', unit: 'envelope', name: 'yeast' }, { amount: '1', unit: 'can', name: '(14 oz) tomatoes' }];
    for (const item of [...example.ingredientGroups[0].ingredients, ...unusual]) {
        assert.equal(formatIngredient(parseIngredient(toLine(item))), formatIngredient(item));
    }
});

test('Pasted steps lose their numbers but keep their measurements', () => {
    assert.deepEqual(parseSteps('1. Mix.\n\n2) Bake 10 minutes.\n350 degrees is fine.'), ['Mix.', 'Bake 10 minutes.', '350 degrees is fine.']);
});

test('Titles become safe ids', () => {
    assert.equal(slugify("Grandma's Crème Brûlée #2"), 'grandmas-creme-brulee-2');
    assert.equal(slugify('!!!'), 'recipe');
});

test('A recipe survives the trip to the database and back', () => {
    assert.deepEqual(toRecipe({ ...toRow(example), created_at: 'now' }), example);
});

test('Imports accept recipe files and exports, and report every problem', () => {
    const file = (content) => [{ name: 'a.json', text: typeof content === 'string' ? content : JSON.stringify(content) }];
    assert.equal(readImport(file(example), book.categories).recipes.length, 1);
    assert.equal(readImport(file(book), book.categories).recipes.length, book.recipes.length);
    assert.equal(readImport(file('nope'), book.categories).problems.length, 1);
    assert.match(readImport(file({ ...example, needsReview: ['smudged'] }), book.categories).problems[0], /smudged/);
    assert.match(readImport([...file(example), ...file(example)], book.categories).problems[0], /more than once/);
});
