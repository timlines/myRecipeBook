import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatAmount, formatIngredient, parseAmount } from '../js/measurements.js';

test('Amounts show as kitchen fractions', () => {
    const expected = {
        '2': '2', '1/2': '½', '3/8': '⅜', '7/8': '⅞', '1 1/2': '1½', '1½': '1½', '½': '½',
        '2-3': '2–3', '1 1/2 - 2': '1½–2', '1/2-3/4': '½–¾', '1.5': '1.5', '1/16': '1/16', '1 1/16': '1 1/16', '11/2': '11/2',
    };
    for (const [amount, shown] of Object.entries(expected)) assert.equal(formatAmount(amount), shown);
});

test('Unreadable amounts are rejected, never guessed', () => {
    for (const amount of ['', '0', '1/0', '?', 'some', '1/', '3-2', '1-2-3', '1 cup', 'about 2']) {
        assert.equal(parseAmount(amount), null, `"${amount}" should be rejected`);
    }
});

test('Ingredients read naturally', () => {
    const show = (amount, unit, name) => formatIngredient({ amount, unit, name });
    assert.equal(show('2', 'cup', 'flour'), '2 cups flour');
    assert.equal(show('2/3', 'cup', 'milk'), '⅔ cup milk');
    assert.equal(show('1-2', 'clove', 'garlic'), '1–2 cloves garlic');
    assert.equal(show('4', 'tsp', 'baking powder'), '4 tsp baking powder');
    assert.equal(show('1', '', 'beaten egg'), '1 beaten egg');
    assert.equal(show('', '', 'salt to taste'), 'salt to taste');
});
