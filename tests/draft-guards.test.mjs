// Codex round 3 HIGH-02 and MEDIUM-04, in a real browser against the stand-in Supabase.
// HIGH-02 is Codex's exact reproduction: the recovery test with cloud-biscuits, a recipe that is also in the
// saved copy bundled with the site, so a failed live read falls back to that copy. The draft must survive.
// MEDIUM-04: every path that clears a draft (start again, cancel, archive, new recipe moving to its edit page)
// leaves another tab's newer draft alone, and a new recipe's typing moves only once it is safely stored.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chrome, runPage, SETUP } from './browser-harness.mjs';

const PAGE = `<!DOCTYPE html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/css/styles.css">
<div id="app"></div><script type="module">
${SETUP}
try {
    useFake(fakeSupabase({ recipes: [row('cloud-biscuits'), row('pie')] }));
    const { forgetBook, loadBook } = await import('/js/book.js');
    const { recipeForm } = await import('/js/editor.js');
    const result = {};
    const open = async (id) => { forgetBook(); const book = await loadBook(); const form = recipeForm(book, id && book.recipes.find((r) => r.id === id)); document.body.append(form); return form; };
    const realFetch = fake.fetch;
    const liveRecipesDown = (down) => { fake.fetch = down ? async (address, options) => { if (String(address).includes('/rest/v1/')) throw new TypeError('offline'); return realFetch(address, options); } : realFetch; };
    const draftKeyFor = (id) => Object.keys(localStorage).find((name) => name.startsWith('recipes-draft-') && name.endsWith('-' + id));

    // HIGH-02: Codex's reproduction, with cloud-biscuits.
    let form = await open('cloud-biscuits');
    type(notesOf(form), 'draft one');
    fake.personEdits('cloud-biscuits', { notes: 'Kaylee' });
    form.remove();
    form = await open('cloud-biscuits'); // the draft is restored and flagged as based on an older revision
    liveRecipesDown(true); // Supabase cannot be reached, so loadBook falls back to the bundled copy
    buttonIn(form, 'Start again from the latest version').click();
    await pause(500);
    form = document.querySelector('form');
    result.biscuitsDraft = notesOf(form).value;
    result.biscuitsMessage = problems(form);
    result.biscuitsStored = JSON.parse(localStorage.getItem(draftKeyFor('cloud-biscuits')) ?? '{}').notes;
    liveRecipesDown(false);
    buttonIn(form, 'Start again from the latest version').click(); // now the live cookbook answers
    await pause(500);
    form = document.querySelector('form');
    result.biscuitsAfter = notesOf(form).value;
    result.biscuitsDraftGone = !draftKeyFor('cloud-biscuits');
    form.remove();

    // Cancel and Archive leave another tab's newer draft alone.
    for (const action of ['Cancel', 'Archive recipe']) {
        form = await open('pie');
        type(notesOf(form), 'this tab');
        const key = draftKeyFor('pie');
        localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)), notes: 'other tab, newer' }));
        buttonIn(form, action).click();
        await pause();
        result[action] = JSON.parse(localStorage.getItem(key) ?? '{}').notes;
        localStorage.removeItem(key);
        form.remove();
        location.hash = '';
    }
    result.archived = Boolean(fake.find('pie').archived_at);

    // Cancel with only this tab's draft clears it, as before.
    useFake(fakeSupabase({ recipes: [row('pie')] }));
    form = await open('pie');
    type(notesOf(form), 'thrown away on purpose');
    buttonIn(form, 'Cancel').click();
    await pause();
    result.cancelCleared = !draftKeyFor('pie');
    form.remove();

    // A new recipe, typing during its save, and a device that cannot store the new draft: the page stays.
    form = await open();
    document.querySelector('form input').value = 'Brand New';
    type(document.querySelector('form input'), 'Brand New');
    form.querySelector('select').value = 'Breads';
    type(form.querySelector('fieldset textarea'), '1 cup flour');
    type([...form.querySelectorAll('textarea')].find((box) => box.closest('.field').textContent.startsWith('Instructions')), 'Bake.');
    const newKey = draftKeyFor('new');
    fake.beforeWrite = () => type(notesOf(form), 'typed during the save');
    const realSet = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) { if (key.endsWith('-brand-new')) throw new Error('QuotaExceededError'); return realSet.call(this, key, value); };
    buttonIn(form, 'Save recipe').click();
    await pause(500);
    Storage.prototype.setItem = realSet;
    result.newSaved = Boolean(fake.find('brand-new'));
    result.newStillOnPage = document.body.contains(form) && !location.hash.includes('/edit/');
    result.newTyping = notesOf(form).value;
    result.newOldDraftKept = JSON.parse(localStorage.getItem(newKey) ?? '{}').notes;
    result.newMessage = problems(form);

    await report(result);
} catch (error) { report({ error: String(error.stack ?? error) }); }
</script>`;

test('Draft guards: bundled copy never replaces a draft; drafts from other tabs survive; new-recipe typing moves only when stored',
    { skip: !chrome && 'Chrome not found', timeout: 45000 }, async () => {
        const r = await runPage(PAGE, { timeout: 40000 });
        assert.equal(r.error, undefined, r.error);
        // HIGH-02, Codex's exact case
        assert.equal(r.biscuitsDraft, 'draft one');
        assert.match(r.biscuitsMessage, /could not be opened. Your draft is still here/);
        assert.equal(r.biscuitsStored, 'draft one');
        assert.equal(r.biscuitsAfter, 'Kaylee');
        assert.equal(r.biscuitsDraftGone, true);
        // MEDIUM-04
        assert.equal(r.Cancel, 'other tab, newer');
        assert.equal(r['Archive recipe'], 'other tab, newer');
        assert.equal(r.archived, true);
        assert.equal(r.cancelCleared, true);
        assert.equal(r.newSaved, true);
        assert.equal(r.newStillOnPage, true);
        assert.equal(r.newTyping, 'typed during the save');
        assert.equal(r.newOldDraftKept, 'typed during the save');
        assert.match(r.newMessage, /could not keep those newest changes/);
    });
