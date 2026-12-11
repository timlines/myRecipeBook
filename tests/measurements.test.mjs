import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatIngredient, formatQuantity } from '../js/measurements.js';

test('Quantities show as practical fractions', () => {
    assert.equal(formatQuantity(2), '2');
    assert.equal(formatQuantity(0.5), '½');
    assert.equal(formatQuantity(0.6666666666666666), '⅔');
    assert.equal(formatQuantity(1 / 3), '⅓');
    assert.equal(formatQuantity(1.5), '1½');
    assert.equal(formatQuantity(0.125), '⅛');
    assert.equal(formatQuantity(0.2), '0.2'); // no practical fraction: short decimal
});

test('Ingredients read naturally', () => {
    assert.equal(formatIngredient({ quantity: 2, unit: 'cup', name: 'flour' }), '2 cups flour');
    assert.equal(formatIngredient({ quantity: 0.6666666666666666, unit: 'cup', name: 'milk' }), '⅔ cup milk');
    assert.equal(formatIngredient({ quantity: 4, unit: 'tsp', name: 'baking powder' }), '4 tsp baking powder');
    assert.equal(formatIngredient({ quantity: 1, unit: '', name: 'beaten egg' }), '1 beaten egg');
    assert.equal(formatIngredient({ name: 'salt to taste' }), 'salt to taste');
});
