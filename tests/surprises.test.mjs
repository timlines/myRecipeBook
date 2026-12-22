// Family surprises: the splash pick, the secret-word match, and the file itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { chooseSplash, findSecret } from '../js/surprises.js';
import { parseAmount } from '../js/measurements.js';

const surprises = JSON.parse(readFileSync(new URL('../data/surprises.json', import.meta.url), 'utf8'));

test('A splash line is picked by weight, and never the same as last visit', () => {
    const store = new Map();
    globalThis.localStorage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
    try {
        const lines = [{ text: 'A' }, { text: 'B', weight: 0.5 }, { text: 'C' }];
        assert.equal(chooseSplash(lines, () => 0), 'A');
        assert.equal(chooseSplash(lines, () => 0), 'B', 'A was last, so it is skipped');
        assert.equal(chooseSplash(lines, () => 0.99), 'C');
        let previous = chooseSplash(lines);
        for (let i = 0; i < 50; i += 1) {
            const next = chooseSplash(lines);
            assert.notEqual(next, previous);
            previous = next;
        }
        assert.equal(chooseSplash([{ text: 'Only' }]), 'Only', 'one line still shows');
        assert.equal(chooseSplash([]), '');
    } finally {
        delete globalThis.localStorage;
    }
});

test('Secret recipes match their exact word only', () => {
    const secrets = surprises.secrets;
    for (const text of ['Spaco', 'spaco', '  SPACOS ', 'spaghetti   tacos']) assert.equal(findSecret(secrets, text)?.id, 'spacos', text);
    for (const text of ['PB&J', 'pb & j', 'PB and J', 'pbj']) assert.equal(findSecret(secrets, text)?.id, 'pbj', text);
    for (const text of ['', 'spa', 'spac', 'tacos', 'spaco recipe', 'pb']) assert.equal(findSecret(secrets, text), null, text);
});

test('The surprises file is well formed: secret recipes read like recipes, ids and words unique', () => {
    assert.ok(surprises.splash.every((line) => typeof line.text === 'string' && line.text.trim() && (line.weight ?? 1) > 0));
    const ids = surprises.secrets.map((secret) => secret.id);
    assert.equal(new Set(ids).size, ids.length);
    const words = surprises.secrets.flatMap((secret) => secret.words.map((word) => word.toLowerCase()));
    assert.equal(new Set(words).size, words.length);
    for (const secret of surprises.secrets) {
        assert.match(secret.id, /^[a-z0-9-]+$/);
        assert.ok(secret.title && secret.instructions.length, secret.id);
        if (secret.photo) assert.ok(existsSync(new URL(`../images/${secret.photo}`, import.meta.url)), secret.photo);
        for (const item of secret.ingredientGroups.flatMap((group) => group.ingredients)) {
            assert.ok(item.name, secret.id);
            if (item.amount) assert.ok(parseAmount(item.amount), `${secret.id}: ${item.amount}`);
        }
    }
});

test('The splash shows on only some page loads (splashChance in the file, under half)', () => {
    assert.ok(surprises.splashChance > 0 && surprises.splashChance < 0.5, String(surprises.splashChance));
});

test('The sign-in page has "Forgot your password?", which emails Tim', async () => {
    const { readFileSync: read } = await import('node:fs');
    const source = read(new URL('../js/editor.js', import.meta.url), 'utf8');
    assert.match(source, /'Forgot your password\?', 'mailto:timlines89@gmail\.com'/);
});
