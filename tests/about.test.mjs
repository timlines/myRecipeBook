// About This Cookbook: in the menu for everyone, with both notebook photos and the dedication.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

const about = readFileSync(new URL('../js/about.js', import.meta.url), 'utf8');

test('The About page has the notebook photos, the family rule and the dedication, signed by Tim', () => {
    for (const photo of about.match(/images\/about\/[a-z-]+\.jpg/g)) assert.ok(existsSync(new URL(`../${photo}`, import.meta.url)), photo);
    for (const text of ['About This Cookbook', 'Grandma and Grandpa Ostler in 2008', 'Till it’s done.', 'To Kaylee,', 'Charity never faileth', 'still cooking together until it’s done.', 'Christmas 2026']) assert.ok(about.includes(text), text);
});

test('The menu links to the About page and the app routes it', () => {
    assert.match(readFileSync(new URL('../js/nav.js', import.meta.url), 'utf8'), /'About This Cookbook', '#\/about'/);
    assert.match(readFileSync(new URL('../js/app.js', import.meta.url), 'utf8'), /route === '\/about'/);
});
