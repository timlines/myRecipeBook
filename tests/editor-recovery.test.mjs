// Codex MEDIUM-01, MEDIUM-02, MEDIUM-03 and HIGH-06, in a real browser against the stand-in Supabase.
// Skipped when Chrome is not installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chrome, runPage, SETUP } from './browser-harness.mjs';

const PAGE = `<!DOCTYPE html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/css/styles.css">
<div id="app"></div><script type="module">
${SETUP}
try {
    useFake(fakeSupabase({ recipes: [row('pie')] }));
    const { forgetBook, loadBook } = await import('/js/book.js');
    const { recipeForm } = await import('/js/editor.js');
    const result = {};
    const open = async () => { forgetBook(); const book = await loadBook(); const form = recipeForm(book, book.recipes[0]); document.body.append(form); return form; };

    // A failed check never claims the recipe is gone, and "start again" keeps the draft if it cannot load.
    let form = await open();
    type(notesOf(form), 'draft one');
    fake.personEdits('pie', { notes: 'Kaylee', category: 'Desserts' });
    const realFetch = fake.fetch;
    fake.fetch = async (address, options) => { if (String(address).includes('/rest/v1/recipes')) throw new TypeError('offline'); return realFetch(address, options); };
    buttonIn(form, 'Save recipe').click();
    await pause();
    result.offlineNotice = form.querySelector('.notice').textContent;
    fake.fetch = realFetch;
    form.remove();

    // The comparison shows every field, so a category-only change can be seen.
    form = await open(); // the draft (based on the old revision) is restored and flagged
    result.comparison = form.querySelector('.notice .latest')?.textContent ?? '';
    fake.fetch = async (address, options) => { if (String(address).includes('/rest/v1/recipes')) throw new TypeError('offline'); return realFetch(address, options); };
    buttonIn(form, 'Start again from the latest version').click();
    await pause();
    result.draftAfterFailedRestart = notesOf(document.querySelector('form')).value;
    result.restartMessage = problems(form);
    fake.fetch = realFetch;
    buttonIn(form, 'Start again from the latest version').click();
    await pause();
    form = document.querySelector('form');
    result.afterRestart = notesOf(form).value;
    form.remove();

    // Two tabs of the same person: one saving does not wipe the other tab's newer draft.
    form = await open();
    const key = Object.keys(localStorage).find((name) => name.startsWith('recipes-draft-'));
    type(notesOf(form), 'tab A');
    const otherTab = { ...JSON.parse(localStorage.getItem(key)), notes: 'tab B, typed later' };
    localStorage.setItem(key, JSON.stringify(otherTab)); // what the other tab wrote meanwhile
    buttonIn(form, 'Save recipe').click();
    await pause();
    result.savedA = fake.find('pie').notes;
    result.tabBDraftKept = JSON.parse(localStorage.getItem(key) ?? '{}').notes;
    localStorage.removeItem(key);
    form.remove();

    // Typing while a save is on its way is kept, not lost when the page moves on.
    form = await open();
    type(notesOf(form), 'first');
    fake.beforeWrite = () => type(notesOf(form), 'first and more');
    buttonIn(form, 'Save recipe').click();
    await pause();
    result.savedFirst = fake.find('pie').notes;
    result.stillOnPage = document.body.contains(form);
    result.keptTyping = notesOf(form).value;
    result.typingMessage = problems(form);
    buttonIn(form, 'Save recipe').click();
    await pause();
    result.savedMore = fake.find('pie').notes;
    form.remove();

    // A draft saved before revisions existed is kept under its old name until it is saved under the new one.
    localStorage.setItem('recipes-draft-pie', JSON.stringify({ title: 'pie', category: 'Desserts', chef: '', yield: '',
        groups: [{ name: '', text: '1 cup flour' }], steps: 'Bake.', notes: 'very old draft', sourceUrl: '' }));
    forgetBook();
    let book = await loadBook();
    form = recipeForm(book, book.recipes[0]);
    result.legacyKeptBeforeTyping = localStorage.getItem('recipes-draft-pie') !== null;
    result.legacyShown = notesOf(form).value;
    result.legacyFlagged = !form.querySelector('.notice').hidden;
    type(notesOf(form), 'very old draft, edited');
    result.legacyMoved = localStorage.getItem('recipes-draft-pie') === null;

    await report(result);
} catch (error) { report({ error: String(error.stack ?? error) }); }
</script>`;

// The saved copy says how old it is, so an archived recipe in an old copy is not mistaken for the live book.
const FALLBACK = `<!DOCTYPE html><div id="app"></div><script type="module">
${SETUP}
try {
    useFake(fakeSupabase({}));
    fake.offline = true; // Supabase cannot be reached
    await import('/js/app.js');
    await pause(600);
    await report({ bar: document.querySelector('.saved-copy')?.textContent ?? '' });
} catch (error) { report({ error: String(error.stack ?? error) }); }
</script>`;

test('Drafts survive failed checks, failed restarts, other tabs, typing during a save and old draft names',
    { skip: !chrome && 'Chrome not found', timeout: 40000 }, async () => {
        const r = await runPage(PAGE);
        assert.equal(r.error, undefined, r.error);
        assert.match(r.offlineNotice, /could not check the latest version/);
        assert.doesNotMatch(r.offlineNotice, /no longer in the cookbook/);
        assert.match(r.comparison, /Category: Desserts/);
        assert.equal(r.draftAfterFailedRestart, 'draft one');
        assert.match(r.restartMessage, /could not be opened. Your draft is still here/);
        assert.equal(r.afterRestart, 'Kaylee');
        assert.equal(r.savedA, 'tab A');
        assert.equal(r.tabBDraftKept, 'tab B, typed later');
        assert.equal(r.savedFirst, 'first');
        assert.equal(r.stillOnPage, true);
        assert.equal(r.keptTyping, 'first and more');
        assert.match(r.typingMessage, /kept typing while it saved/);
        assert.equal(r.savedMore, 'first and more');
        assert.equal(r.legacyKeptBeforeTyping, true);
        assert.equal(r.legacyShown, 'very old draft');
        assert.equal(r.legacyFlagged, true);
        assert.equal(r.legacyMoved, true);
    });

test('The saved copy shown during an outage says how old it is', { skip: !chrome && 'Chrome not found', timeout: 40000 }, async () => {
    const files = { '/data/recipes.json': JSON.stringify({ builtAt: '2026-12-22T12:00:00Z', categories: ['Breads'], recipes: [] }) };
    const r = await runPage(FALLBACK, { files });
    assert.equal(r.error, undefined, r.error);
    assert.match(r.bar, /saved copy from Dec 2\d, 2026\. Recent changes may be missing/);
});
