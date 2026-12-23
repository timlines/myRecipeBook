// From the Recipe Box in a real browser (Chrome): shown at the bottom of a recipe with an original picture,
// with the cook's name when there is one, opening full size on tap; absent everywhere else. Skipped without Chrome.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chrome, runPage, SETUP } from './browser-harness.mjs';
import { originalFor } from '../js/recipe-box.js';

const header = readFileSync(new URL('../index.html', import.meta.url), 'utf8').match(/<header class="top-bar">[\s\S]*?<\/header>/)[0];

const PAGE = `<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/css/styles.css">
${header}<main id="app" class="page"></main><script type="module">
${SETUP}
try {
    useFake(fakeSupabase({ recipes: [
        row('lemon-pie', { title: 'Lemon Pie', chef: 'Grandma Percival', notes: 'Tart.' }),
        row('pie-crust', { title: 'Pie Crust', chef: '' }),
        row('rolls', { title: 'Hot Rolls' }),
    ] }));
    const result = {};
    const look = () => {
        const box = document.querySelector('.recipe-box');
        return box && {
            heading: box.querySelector('h2')?.textContent,
            last: box === document.querySelector('article.recipe').lastElementChild,
            by: box.querySelector('.recipe-box-by')?.textContent ?? null,
            hint: box.querySelector('.recipe-box-hint')?.textContent,
            src: box.querySelector('img')?.getAttribute('src'),
            loaded: box.querySelector('img')?.naturalWidth > 0,
            fits: box.getBoundingClientRect().right <= document.documentElement.clientWidth,
        };
    };
    location.hash = '#lemon-pie';
    await import('/js/app.js');
    await pause(900);
    result.lemon = look();
    document.querySelector('.recipe-box-card').click();
    await pause(300);
    const dialog = document.querySelector('dialog.recipe-box-viewer');
    result.opened = [Boolean(dialog?.open), dialog?.querySelector('img')?.getAttribute('src')];
    dialog.querySelector('.recipe-box-close').click();
    await pause(200);
    result.closed = document.querySelectorAll('dialog.recipe-box-viewer').length;
    location.hash = '#pie-crust';
    await pause(700);
    result.crust = look();
    location.hash = '#rolls';
    await pause(700);
    result.rolls = look();
    report(result);
} catch (error) {
    report({ error: String(error && error.stack || error) });
}
</script>`;

test('From the Recipe Box: at the bottom, by the cook if known, tap to enlarge, hidden without a picture', { skip: !chrome && 'Chrome is not installed' }, async () => {
    const r = await runPage(PAGE, { width: 390 });
    assert.equal(r.error, undefined, r.error);
    assert.deepEqual(r.lemon, { heading: 'From the Recipe Box', last: true, by: 'By Grandma Percival', hint: 'Tap to enlarge',
        src: 'images/originals/lemon-pie.jpg', loaded: true, fits: true });
    assert.deepEqual(r.opened, [true, 'images/originals/lemon-pie.jpg']);
    assert.equal(r.closed, 0);
    assert.equal(r.crust.by, null); // no cook: no attribution
    assert.equal(r.rolls, null); // no picture: no section
});

test('Only plain pictures in images/originals are used', () => {
    const list = { a: 'originals/a.jpg', b: '../secret.jpg', c: 'https://example.com/x.jpg', d: 42 };
    assert.equal(originalFor(list, 'a'), 'images/originals/a.jpg');
    for (const id of ['b', 'c', 'd', 'missing', 'constructor']) assert.equal(originalFor(list, id), '');
});

test('Every picture listed in data/originals.json exists', async () => {
    const { existsSync } = await import('node:fs');
    const { originals } = JSON.parse(readFileSync(new URL('../data/originals.json', import.meta.url), 'utf8'));
    for (const [id, path] of Object.entries(originals)) {
        assert.notEqual(originalFor(originals, id), '', id);
        assert.ok(existsSync(new URL(`../images/${path}`, import.meta.url)), path);
    }
});
