// The Percival Ghost in a real browser (Chrome): nothing before, a card on the page that completes the set,
// never again after, and the ghost peeking on the cover once unlocked. Skipped when Chrome is not installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chrome, runPage, SETUP } from './browser-harness.mjs';

const header = readFileSync(new URL('../index.html', import.meta.url), 'utf8').match(/<header class="top-bar">[\s\S]*?<\/header>/)[0];

const PAGE = `<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/css/styles.css">
${header}<main id="app" class="page"></main><script type="module">
${SETUP}
try {
    useFake(fakeSupabase({ recipes: [row('rolls', { title: 'Hot Rolls' })] }));
    const result = { cards: [] };
    location.hash = '#rolls';
    await import('/js/app.js');
    await pause(500);
    // Each secret page, one more time for pbj, then the first one again.
    for (const id of ['pbj', 'spacos', 'pbj', 'throw-up-stew', 'hot-cocos-hot-cocoa', 'spacos']) {
        location.hash = '#/secret/' + id;
        await pause(600);
        result.cards.push(document.querySelectorAll('.achievement').length);
        if (id === 'hot-cocos-hot-cocoa') {
            const card = document.querySelector('.achievement');
            result.card = [card?.querySelector('h2')?.textContent, card?.textContent.includes('You found all four family secrets. You know too much.'),
                card?.nextElementSibling?.matches('article.recipe') || card?.parentElement.querySelector('article.recipe') !== null,
                Boolean(document.querySelector('.recipe .steps li'))];
            document.querySelector('.achievement-close').click();
            await pause();
            result.closed = document.querySelectorAll('.achievement').length;
        }
    }
    result.stored = JSON.parse(localStorage.getItem('cookbook-secrets-found'));
    // On the cover, once unlocked: the ghost appears (chance forced), decoration only.
    const { coverGhost } = await import('/js/ghost.js');
    const ghost = coverGhost(() => 0);
    result.coverGhost = [Boolean(ghost), ghost?.getAttribute('aria-hidden'), coverGhost(() => 0.9) === null];
    report(result);
} catch (error) {
    report({ error: String(error && error.stack || error) });
}
</script>`;

test('The Percival Ghost unlocks on the fourth different secret, once, and then may peek on the cover', { skip: !chrome && 'Chrome is not installed' }, async () => {
    const r = await runPage(PAGE, { width: 390 });
    assert.equal(r.error, undefined, r.error);
    assert.deepEqual(r.cards, [0, 0, 0, 0, 1, 0]);
    assert.deepEqual(r.card, ['The Percival Ghost', true, true, true]);
    assert.equal(r.closed, 0);
    assert.deepEqual(r.stored, ['hot-cocos-hot-cocoa', 'pbj', 'spacos', 'throw-up-stew']);
    assert.deepEqual(r.coverGhost, [true, 'true', true]);
});
