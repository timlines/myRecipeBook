// The Percival Ghost: counting found secrets, remembering them, and unlocking only for the whole set.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { christmasTime, ghostUnlocked, recordSecret } from '../js/ghost.js';

const ALL = ['throw-up-stew', 'pbj', 'spacos', 'hot-cocos-hot-cocoa'];
let store;
beforeEach(() => {
    store = new Map();
    globalThis.localStorage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, String(value)) };
});

test('Unlocks only once all four different secrets are found, on the visit that completes the set', () => {
    assert.equal(recordSecret('pbj', ALL), false);
    assert.equal(recordSecret('spacos', ALL), false);
    assert.equal(recordSecret('throw-up-stew', ALL), false);
    assert.equal(ghostUnlocked(), false);
    assert.equal(recordSecret('hot-cocos-hot-cocoa', ALL), true);
    assert.equal(ghostUnlocked(), true);
    assert.equal(recordSecret('pbj', ALL), false, 'never announced twice');
});

test('Opening the same secret again (by any of its words) counts once', () => {
    for (let i = 0; i < 10; i += 1) assert.equal(recordSecret('spacos', ALL), false);
    recordSecret('pbj', ALL);
    recordSecret('pbj', ALL);
    recordSecret('throw-up-stew', ALL);
    assert.equal(ghostUnlocked(), false, 'three distinct secrets, opened many times, are still three');
    assert.deepEqual(JSON.parse(store.get('cookbook-secrets-found')), ['pbj', 'spacos', 'throw-up-stew']);
});

test('Found secrets and the unlock are remembered across visits', () => {
    recordSecret('pbj', ALL);
    recordSecret('spacos', ALL);
    // A later visit: the module starts fresh, the device's storage is the same.
    const later = new Map(store);
    globalThis.localStorage = { getItem: (key) => later.get(key) ?? null, setItem: (key, value) => later.set(key, String(value)) };
    recordSecret('throw-up-stew', ALL);
    assert.equal(recordSecret('hot-cocos-hot-cocoa', ALL), true);
    assert.equal(ghostUnlocked(), true);
});

test('Without storage (private browsing) nothing breaks and nothing unlocks', () => {
    globalThis.localStorage = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
    for (const id of ALL) assert.equal(recordSecret(id, ALL), false);
    assert.equal(ghostUnlocked(), false);
});

test('Christmas time is December 1 to January 6', () => {
    assert.equal(christmasTime(new Date(2026, 11, 25)), true);
    assert.equal(christmasTime(new Date(2027, 0, 6)), true);
    assert.equal(christmasTime(new Date(2027, 0, 7)), false);
    assert.equal(christmasTime(new Date(2027, 6, 4)), false);
});
