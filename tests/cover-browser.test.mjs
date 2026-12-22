// The cookbook cover on the first visit to the home page, in a real browser (Chrome). Skipped without Chrome.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chrome, runPage, SETUP } from './browser-harness.mjs';

const header = readFileSync(new URL('../index.html', import.meta.url), 'utf8').match(/<header class="top-bar">[\s\S]*?<\/header>/)[0];
const PAGE = (start) => `<!DOCTYPE html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/css/styles.css">
<body>${header}<main id="app" class="page"></main><script type="module">
${SETUP}
try {
    localStorage.removeItem('recipes-session');
    useFake(fakeSupabase({ recipes: Array.from({ length: 12 }, (_, i) => row('r' + i, { title: 'Recipe ' + i })) }));
    location.hash = '${start}';
    const result = {};
    await import('/js/app.js');
    await pause(600);
    result.cover = Boolean(document.querySelector('.cover'));
    if (result.cover) {
        result.closedBar = getComputedStyle(document.body).getPropertyValue('--bar');
        result.menuOnTop = Number(getComputedStyle(document.querySelector('.top-bar')).zIndex) > Number(getComputedStyle(document.querySelector('.cover-layer')).zIndex);
        window.scrollTo(0, document.querySelector('.cover-runway').offsetHeight + 10);
        // Wait for the page to catch up (slower when many tests run at once), up to 3 seconds.
        for (let i = 0; i < 30 && !document.querySelector('.cover-layer').classList.contains('opened'); i += 1) await pause(100);
        result.opened = document.querySelector('.cover-layer').classList.contains('opened');
        result.openBar = getComputedStyle(document.body).getPropertyValue('--bar');
        window.scrollTo(0, 0);
        await pause(200);
        document.querySelector('.cover-search').click();
        const search = document.querySelector('#app .search');
        for (let i = 0; i < 40 && document.activeElement !== search; i += 1) await pause(100);
        result.searchFocused = document.activeElement === document.querySelector('#app .search');
    }
    // Leaving and coming back home: straight to the recipes.
    location.hash = '#r1';
    await pause(400);
    result.coverOnRecipe = Boolean(document.querySelector('.cover'));
    location.hash = '';
    await pause(400);
    result.coverBack = Boolean(document.querySelector('.cover'));
    result.hasCoverClass = document.body.classList.contains('has-cover');
    report(result);
} catch (error) {
    report({ error: String(error && error.stack || error) });
}
</script></body>`;

test('The cover greets a visit that starts on the home page, opens as you scroll, and only once', { skip: !chrome && 'Chrome is not installed' }, async () => {
    const r = await runPage(PAGE(''), { width: 390 });
    assert.equal(r.error, undefined, r.error);
    assert.equal(r.cover, true);
    assert.equal(r.closedBar.trim(), '0.000');
    assert.equal(r.menuOnTop, true);
    assert.equal(r.opened, true);
    assert.equal(r.openBar.trim(), '1.000');
    assert.equal(r.searchFocused, true);
    assert.equal(r.coverOnRecipe, false);
    assert.equal(r.coverBack, false);
    assert.equal(r.hasCoverClass, false);
});

test('A visit that starts on a recipe never shows the cover', { skip: !chrome && 'Chrome is not installed' }, async () => {
    const r = await runPage(PAGE('#r1'), { width: 390 });
    assert.equal(r.error, undefined, r.error);
    assert.equal(r.cover, false);
    assert.equal(r.coverBack, false);
});
