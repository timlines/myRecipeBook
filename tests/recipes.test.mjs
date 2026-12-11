import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('Recipe collection contains at least one recipe', () => {
    const file = new URL('../data/recipes.json', import.meta.url);
    const recipes = JSON.parse(readFileSync(file, 'utf8'));

    assert.ok(Array.isArray(recipes));
    assert.ok(recipes.length > 0);
});