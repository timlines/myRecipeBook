// Batch size: amounts scale to what a kitchen can measure, tidied into the easiest unit. View only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseIngredients } from '../js/ingredient-text.js';
import { formatIngredient } from '../js/measurements.js';
import { scaledIngredient, scaledYield } from '../js/scale.js';

const at = (line, factor) => scaledIngredient(parseIngredients(line)[0], factor);

test('Amounts scale to measuring cups and spoons, tidied the way Kaylee does', () => {
    assert.equal(at('1/2 cup sugar', 0.5), '¼ cup sugar');
    assert.equal(at('1/3 cup oil', 2), '⅔ cup oil');
    assert.equal(at('1 tsp salt', 3), '1 tbsp salt');
    assert.equal(at('1 tbsp butter', 16), '1 cup butter');
    assert.equal(at('1/4 cup butter', 0.5), '2 tbsp butter');
    assert.equal(at('1 tbsp lemon juice', 0.5), '1½ tsp lemon juice');
    assert.equal(at('3/4 cup milk', 3), '2¼ cups milk');
    assert.equal(at('1 cup flour', 1.5), '1½ cups flour');
    assert.equal(at('1/2 cup flour', 2.25), '1 cup + 2 tbsp flour');
    assert.equal(at('1/8 tsp nutmeg', 0.5), '1 pinch nutmeg');
});

test('Weights, counts, ranges and approximate amounts', () => {
    assert.equal(at('8 oz cream cheese', 2), '1 lb cream cheese');
    assert.equal(at('12 oz chips', 3), '2¼ lb chips');
    assert.equal(at('10 oz spinach', 2), '1¼ lb spinach');
    assert.equal(at('10 oz spinach', 1.7), '1 lb 1 oz spinach');
    assert.equal(at('1 quart broth', 2), '2 quarts broth');
    assert.equal(at('2 eggs', 0.5), '1 egg');
    assert.equal(at('1 egg', 3), '3 eggs');
    assert.equal(at('3 eggs', 0.5), '1½ eggs');
    assert.equal(at('2 cloves garlic', 3), '6 cloves garlic');
    assert.equal(at('1-2 tsp vanilla', 2), '2–4 tsp vanilla');
    assert.equal(at('~1 tsp salt', 2), '~2 tsp salt');
    assert.equal(at('~1 tsp salt', 1), '~1 tsp salt');
});

test('1× and lines without an amount stay exactly as written', () => {
    assert.equal(at('salt to taste', 2), 'salt to taste');
    assert.equal(at('3 tsp baking powder', 1), '3 tsp baking powder'); // never tidied at 1×
});

test('Yields scale; sizes do not', () => {
    assert.equal(scaledYield('about 24 biscuits', 2), 'about 48 biscuits');
    assert.equal(scaledYield('1 loaf', 2), '2 loaves');
    assert.equal(scaledYield('1 loaf', 0.5), '½ loaf');
    assert.equal(scaledYield('2 pies', 0.5), '1 pie');
    assert.equal(scaledYield('2 8-inch cake pans or 3 dozen cupcakes', 2), '4 8-inch cake pans or 6 dozen cupcakes');
    assert.equal(scaledYield('4–6 servings, about 28 balls', 0.5), '2–3 servings, about 14 balls');
    assert.equal(scaledYield('9x13 pan', 2), '9x13 pan');
    assert.equal(scaledYield('6 servings', 1), '6 servings');
});

test('Every ingredient in the book scales without losing anything', () => {
    const book = JSON.parse(readFileSync(new URL('../data/recipes.json', import.meta.url), 'utf8'));
    for (const recipe of book.recipes) {
        for (const ingredient of recipe.ingredientGroups.flatMap((group) => group.ingredients)) {
            assert.equal(scaledIngredient(ingredient, 1), formatIngredient(ingredient));
            for (const factor of [0.5, 1.5, 2, 3]) {
                const text = scaledIngredient(ingredient, factor);
                // The name is kept (its first word may change between singular and plural: loaf, loaves).
                assert.ok(text.endsWith(ingredient.name.split(' ').slice(1).join(' ')), `${recipe.id}: ${text}`);
                assert.doesNotMatch(text, /NaN|undefined|\b0 (cup|tsp|tbsp|oz|lb)/, `${recipe.id}: ${text}`);
            }
        }
    }
});
