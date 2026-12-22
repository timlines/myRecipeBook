// What's New: the release notes file, and the page in a real browser (Chrome, phone and desktop widths).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chrome, runPage, SETUP } from './browser-harness.mjs';

const notes = JSON.parse(readFileSync(new URL('../data/whats-new.json', import.meta.url), 'utf8'));
const surprises = JSON.parse(readFileSync(new URL('../data/surprises.json', import.meta.url), 'utf8'));

test('Release notes are well formed and never give the surprises away', () => {
    for (const release of notes.releases) {
        assert.match(release.version, /^v\d+\.\d+$/);
        assert.ok(release.name && release.notes.length, release.version);
        assert.ok(release.upcoming ? !release.date : /^\d{4}-\d{2}-\d{2}$/.test(release.date), release.version);
    }
    const text = JSON.stringify(notes).toLowerCase();
    const secretWords = [...surprises.secrets.flatMap((secret) => [secret.id, secret.title, ...secret.words]), 'ghost', 'percival', 'achievement', 'secret', '👻'];
    for (const word of secretWords) assert.ok(!text.includes(word.toLowerCase()), `the notes mention "${word}"`);
    assert.ok(text.includes("something is hidden in this cookbook. that's all we'll say."));
});

const PAGE = `<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/css/styles.css">
<main id="app" class="page"></main><script type="module">
${SETUP}
try {
    useFake(fakeSupabase({ recipes: [row('rolls', { title: 'Hot Rolls' })] }));
    const { signOut } = await import('/js/supabase.js');
    await signOut(); // a visitor
    location.hash = '#rolls';
    await import('/js/app.js');
    await pause(500);
    const { openDrawer } = await import('/js/nav.js');
    const { loadBook } = await import('/js/book.js');
    openDrawer(await loadBook());
    await pause();
    const menuLink = [...document.querySelectorAll('.drawer a')].find((a) => a.textContent === "What's New");
    const result = { menuLink: menuLink?.getAttribute('href') };
    location.hash = '#/whats-new';
    await pause(600);
    result.title = document.title;
    result.releases = [...document.querySelectorAll('.release')].map((r) => [r.querySelector('h2').textContent, r.classList.contains('upcoming'), r.querySelector('.release-date').textContent]);
    result.overflow = document.documentElement.scrollWidth > window.innerWidth;
    report(result);
} catch (error) {
    report({ error: String(error && error.stack || error) });
}
</script>`;

for (const width of [390, 1280]) {
    test(`What's New: in the menu for everyone, newest first, upcoming marked (${width}px)`, { skip: !chrome && 'Chrome is not installed' }, async () => {
        const r = await runPage(PAGE, { width });
        assert.equal(r.error, undefined, r.error);
        assert.equal(r.menuLink, '#/whats-new');
        assert.equal(r.title, "What's New | Kaylee's Recipes");
        assert.deepEqual(r.releases.map(([name]) => name), ['v1.4 On the Stove', "v1.3 All in the Family", "v1.2 Something's Cooking", "v1.1 Till It's Done", 'v1.0 The Christmas Cookbook']);
        assert.deepEqual(r.releases.map(([, upcoming]) => upcoming), [true, false, false, false, false]);
        assert.equal(r.releases[0][2], 'Coming soon');
        assert.match(r.releases[1][2], /2026/);
        assert.equal(r.overflow, false, 'nothing wider than the screen');
    });
}
