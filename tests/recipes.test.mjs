import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';

// Paths in the data files are relative to the project root, so resolve them from there.
const projectRoot = new URL('../', import.meta.url);
const readJson = (path) => JSON.parse(readFileSync(new URL(path, projectRoot), 'utf8'));
const fileExists = (path) => existsSync(new URL(path, projectRoot));

const catalog = readJson('data/recipes.json');

test('Recipe collection contains at least one recipe', () => {
    assert.ok(Array.isArray(catalog));
    assert.ok(catalog.length > 0);
});

test('Catalog entries are complete, unique, and point to existing files', () => {
    const ids = new Set();
    for (const entry of catalog) {
        for (const field of ['id', 'title', 'image', 'path']) {
            assert.equal(typeof entry[field], 'string', `${entry.id}: "${field}" must be text`);
            assert.ok(entry[field].trim(), `${entry.id}: "${field}" must not be empty`);
        }
        assert.ok(!ids.has(entry.id), `duplicate catalog id: ${entry.id}`);
        ids.add(entry.id);
        assert.ok(fileExists(entry.path), `${entry.id}: recipe file missing: ${entry.path}`);
        assert.ok(fileExists(entry.image), `${entry.id}: image missing: ${entry.image}`);
    }
});

test('Each recipe file is valid and matches its catalog entry', () => {
    for (const entry of catalog) {
        const recipe = readJson(entry.path);

        assert.equal(recipe.id, entry.id, `${entry.path}: id differs from catalog`);
        assert.equal(recipe.title, entry.title, `${entry.path}: title differs from catalog`);
        assert.equal(recipe.image, entry.image, `${entry.path}: image differs from catalog`);
        for (const field of ['chef', 'imageAlt']) {
            assert.equal(typeof recipe[field], 'string', `${entry.path}: "${field}" must be text`);
            assert.ok(recipe[field].trim(), `${entry.path}: "${field}" must not be empty`);
        }
        assert.ok(fileExists(recipe.image), `${entry.path}: image missing: ${recipe.image}`);

        assert.ok(recipe.ingredients.length > 0, `${entry.path}: needs ingredients`);
        for (const ingredient of recipe.ingredients) {
            assert.equal(typeof ingredient.name, 'string', `${entry.path}: ingredient needs a name`);
            assert.ok(ingredient.name.trim(), `${entry.path}: ingredient name is empty`);
            if ('quantity' in ingredient) {
                assert.ok(ingredient.quantity > 0, `${entry.path}: "${ingredient.name}" quantity must be positive`);
                assert.equal(typeof ingredient.unit, 'string', `${entry.path}: "${ingredient.name}" unit must be text`);
            }
        }

        assert.ok(recipe.instructions.length > 0, `${entry.path}: needs instructions`);
        for (const step of recipe.instructions) {
            assert.equal(typeof step, 'string', `${entry.path}: each instruction must be text`);
            assert.ok(step.trim(), `${entry.path}: instruction is empty`);
        }
    }
});
