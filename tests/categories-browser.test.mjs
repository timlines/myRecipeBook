// The home page's category button, chip and cookbook headings, in a real browser (Chrome), against the
// stand-in Supabase. Skipped when Chrome is not installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chrome, runPage, SETUP } from './browser-harness.mjs';

const PAGE = `<!DOCTYPE html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/css/styles.css">
<main id="app" class="page"></main><script type="module">
${SETUP}
try {
    useFake(fakeSupabase({ recipes: [
        row('rolls', { title: 'Hot Rolls' }), row('loaf', { title: 'Banana Loaf' }),
        row('pie', { title: 'Apple Pie', category: 'Desserts' }), row('fudge', { title: 'Fudge', category: 'Desserts' }),
        row('chili', { title: 'Chili', category: 'Soups & Salads' }),
    ] }));
    const texts = (selector) => [...document.querySelectorAll(selector)].map((node) => node.textContent.trim());
    const result = {};
    await import('/js/app.js');
    await pause(500);

    // Cookbook headings, in the book's category order, with counts; no old chip rows.
    result.headings = texts('.section-heading');
    result.oldChips = document.querySelectorAll('.categories').length;
    result.plain = document.querySelector('.category-button').classList.contains('chosen');

    // The button opens the list: All first, then each category that has recipes, with counts.
    document.querySelector('.category-button').click();
    await pause();
    result.expanded = document.querySelector('.category-button').getAttribute('aria-expanded');
    result.options = texts('.category-option');
    result.checked = texts('.category-option[aria-checked="true"]');

    // Picking Desserts: the menu closes, a chip shows it, only that section is left.
    [...document.querySelectorAll('.category-option')].find((row) => row.dataset.category === 'Desserts').click();
    await pause();
    result.menuHidden = document.querySelector('.category-menu').hidden;
    result.chosen = [document.querySelector('.category-button').classList.contains('chosen'), document.querySelector('.category-button').getAttribute('aria-label')];
    result.noChip = document.querySelectorAll('.category-chip').length;
    result.afterPick = texts('.section-heading');

    // Search works inside the category.
    const search = document.querySelector('.search');
    search.value = 'fud';
    search.dispatchEvent(new Event('input'));
    await pause();
    result.searched = texts('.card-title');

    // Reopening marks Desserts; Escape closes it.
    document.querySelector('.category-button').click();
    await pause();
    result.checkedNow = texts('.category-option[aria-checked="true"]');
    document.querySelector('.category-menu').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await pause();
    result.escClosed = document.querySelector('.category-menu').hidden;

    // A tap outside closes it too.
    document.querySelector('.category-button').click();
    await pause();
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    await pause();
    result.outsideClosed = document.querySelector('.category-menu').hidden;

    // Picking All goes back to everything.
    search.value = '';
    search.dispatchEvent(new Event('input'));
    document.querySelector('.category-button').click();
    await pause();
    [...document.querySelectorAll('.category-option')].find((row) => row.dataset.category === '').click();
    await pause();
    result.chipGone = !document.querySelector('.category-button').classList.contains('chosen');
    result.allAgain = texts('.section-heading');
    report(result);
} catch (error) {
    report({ error: String(error && error.stack || error) });
}
</script>`;

test('Categories: a button in the search box, a chip once chosen, cookbook headings', { skip: !chrome && 'Chrome is not installed' }, async () => {
    const r = await runPage(PAGE, { width: 390 });
    assert.equal(r.error, undefined, r.error);
    assert.deepEqual(r.headings, ['Breads2 recipes', 'Desserts2 recipes', 'Soups & Salads1 recipe']);
    assert.equal(r.oldChips, 0);
    assert.equal(r.plain, false);
    assert.equal(r.expanded, 'true');
    assert.deepEqual(r.options, ['All recipes5', 'Breads2', 'Desserts2', 'Soups & Salads1']);
    assert.deepEqual(r.checked, ['All recipes5']);
    assert.equal(r.menuHidden, true);
    assert.deepEqual(r.chosen, [true, 'Category: Desserts. Change category']);
    assert.equal(r.noChip, 0);
    assert.deepEqual(r.afterPick, ['Desserts2 recipes']);
    assert.deepEqual(r.searched, ['Fudge']);
    assert.deepEqual(r.checkedNow, ['Desserts2']);
    assert.equal(r.escClosed, true);
    assert.equal(r.outsideClosed, true);
    assert.equal(r.chipGone, true);
    assert.equal(r.allAgain.length, 3);
});
