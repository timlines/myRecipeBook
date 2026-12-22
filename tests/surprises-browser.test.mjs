// Family surprises in a real browser (Chrome), against the stand-in Supabase: the splash line under the
// search, and a secret recipe that only its exact word finds. Skipped when Chrome is not installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chrome, runPage, SETUP } from './browser-harness.mjs';

const surprises = JSON.parse(readFileSync(new URL('../data/surprises.json', import.meta.url), 'utf8'));
const header = readFileSync(new URL('../index.html', import.meta.url), 'utf8').match(/<header class="top-bar">[\s\S]*?<\/header>/)[0];

const PAGE = `<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/css/styles.css">
${header}<main id="app" class="page"></main><script type="module">
${SETUP}
try {
    useFake(fakeSupabase({ recipes: [row('rolls', { title: 'Hot Rolls' }), row('pie', { title: 'Apple Pie', category: 'Desserts' })] }));
    const texts = (selector) => [...document.querySelectorAll(selector)].map((node) => node.textContent.trim());
    const search = (text) => { const box = document.querySelector('.search'); box.value = text; box.dispatchEvent(new Event('input')); };
    const result = {};
    location.hash = '#rolls'; // start on a recipe, so the cover stays out of the way
    await import('/js/app.js');
    await pause(500);
    location.hash = '#';
    await pause(600);

    // The splash sits right under the search box, and stays the same while browsing.
    const splash = document.querySelector('.splash');
    result.splash = splash?.textContent;
    result.underSearch = splash?.previousElementSibling?.classList.contains('search-box');
    location.hash = '#pie'; await pause(500); location.hash = '#'; await pause(500);
    result.splashAgain = document.querySelector('.splash')?.textContent;
    result.counts = texts('.section-heading .section-count');

    // Part of the word finds nothing secret; the exact word finds the secret card, uncounted.
    search('spac'); await pause();
    result.partial = [texts('.secret-card').length, texts('.status')[0]];
    search('Spaco'); await pause();
    result.found = [texts('.secret-found')[0], texts('.secret-card .card-title')[0], texts('.status')[0], texts('.section-heading .section-count')];

    // Its page: the recipe, no … menu, and not added to Recent.
    document.querySelector('.secret-card').click();
    await pause(700);
    result.page = [location.hash, texts('.recipe h1')[0], texts('.recipe .secret-found')[0], texts('.steps li').length,
        document.querySelectorAll('#page-actions > *').length, localStorage.getItem('recipes-recent') ?? ''];
    location.hash = '#/secret/nope'; await pause(500);
    result.unknown = texts('.error p')[0];
    report(result);
} catch (error) {
    report({ error: String(error && error.stack || error) });
}
</script>`;

test('The splash line shows under the search; a secret recipe appears only for its exact word', { skip: !chrome && 'Chrome is not installed' }, async () => {
    // Always show a line here (the real file shows one on about 1 in 5 page loads).
    const always = JSON.stringify({ ...surprises, splashChance: 1 });
    const r = await runPage(PAGE, { width: 390, files: { '/data/surprises.json': always } });
    assert.equal(r.error, undefined, r.error);
    assert.ok(surprises.splash.some((line) => line.text === r.splash), r.splash);
    assert.equal(r.underSearch, true);
    assert.equal(r.splashAgain, r.splash, 'stable while browsing');
    assert.deepEqual(r.counts, ['1 recipe', '1 recipe'], 'secrets are never counted');
    assert.deepEqual(r.partial, [0, 'No recipes found.']);
    assert.deepEqual(r.found, ['You found a secret recipe!', 'Spacos (Spaghetti Tacos)', '', []]);
    assert.equal(r.page[0], '#/secret/spacos');
    assert.equal(r.page[1], 'Spacos (Spaghetti Tacos)');
    assert.equal(r.page[2], 'A secret recipe. Shh.');
    assert.equal(r.page[3], 6);
    assert.equal(r.page[4], 1, 'only the keep-awake sun, no … menu');
    assert.doesNotMatch(r.page[5], /spacos/);
    assert.equal(r.unknown, 'Sorry, something could not be loaded.');
});
