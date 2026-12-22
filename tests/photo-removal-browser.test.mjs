// Removing photos in a real browser (Chrome), against the stand-in Supabase: only owners see the Photos page;
// unused photos are chosen, previewed and removed with one confirmation; photos in use cannot be chosen
// for cleanup; a privacy removal takes a photo a recipe uses, reports a partial failure, finishes on retry,
// and the recipe then shows "Photo removed". A removal the agent prepared waits for an owner to approve it.
// Skipped when Chrome is not installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chrome, runPage, SETUP } from './browser-harness.mjs';

const header = readFileSync(new URL('../index.html', import.meta.url), 'utf8').match(/<header class="top-bar">[\s\S]*?<\/header>/)[0];

const PAGE = `<!DOCTYPE html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/css/styles.css">
${header}<main id="app" class="page"></main><script type="module">
${SETUP}
try {
    useFake(fakeSupabase({ me: { person: 'jess', owner: false, name: 'Jess' }, recipes: [
        row('pancakes', { title: 'Pancakes', photo: 'upload-used.jpg' }), row('waffles', { title: 'Waffles', photo: 'upload-kids.jpg' })] }));
    for (const name of ['upload-used.jpg', 'upload-kids.jpg', 'upload-test1.jpg', 'upload-test2.jpg']) fake.photos.set(name, 'x');
    const { forgetBook } = await import('/js/book.js');
    const go = async (hash) => { location.hash = hash; await pause(600); };
    const tiles = (title) => [...document.querySelectorAll('.photos-page h2')].find((h) => h.textContent.startsWith(title))?.nextElementSibling;
    var result = {};
    await import('/js/app.js');
    await pause(500);

    // A family member has no Photos link and cannot open the page.
    await go('#/photos');
    result.familyLink = Boolean([...document.querySelectorAll('a')].find((a) => a.textContent === 'Photos'));
    result.familyPage = document.querySelector('main').textContent.includes('Only Kaylee or Tim can manage photos');

    // Kaylee: two photos not needed, two in use (which cleanup cannot choose).
    fake.me = { person: 'kaylee', owner: true, name: 'Kaylee' };
    forgetBook();
    await go('#');
    await go('#/photos');
    result.headings = [...document.querySelectorAll('.photos-page h2')].map((h) => h.textContent);
    result.inUseDisabled = [...tiles('In use').querySelectorAll('input')].every((box) => box.disabled);
    result.usedBy = tiles('In use').textContent.includes('Used by Pancakes, 1 version in history');
    for (const box of tiles('Not needed').querySelectorAll('input')) { box.checked = true; box.dispatchEvent(new Event('change')); }
    document.querySelector('.removal-bar input:not([type=checkbox])').value = 'test shots';
    buttonIn(document.querySelector('.removal-bar'), 'Remove\\u2026').click();
    await pause(700);
    result.preview = [document.querySelector('.removal-preview h2')?.textContent, document.querySelectorAll('.removal-preview .photo-tile').length];
    result.beforeConfirm = fake.photos.size;
    buttonIn(document.querySelector('.removal-preview'), 'Remove 2 permanently').click();
    await pause(900);
    result.cleanup = [document.querySelector('.removal-report h2')?.textContent, fake.photos.has('upload-test1.jpg'), fake.photos.has('upload-test2.jpg'), fake.photos.size];

    // Privacy removal of a photo Waffles uses. Storage skips it once: the report says so, and finishing works.
    buttonIn(document.querySelector('.photos-page'), 'Privacy removal\\u2026').click();
    await pause(200);
    const kids = [...tiles('In use').querySelectorAll('.photo-tile')].find((t) => t.textContent.includes('Waffles')).querySelector('input');
    result.privacyEnabled = !kids.disabled;
    kids.checked = true; kids.dispatchEvent(new Event('change'));
    document.querySelector('.removal-bar input:not([type=checkbox])').value = 'A photo of the kids, uploaded by mistake';
    buttonIn(document.querySelector('.removal-bar'), 'Remove\\u2026').click();
    await pause(700);
    result.privacyWarning = document.querySelector('.removal-preview').textContent.includes('show "Photo removed"');
    fake.skipRemove.add('upload-kids.jpg');
    buttonIn(document.querySelector('.removal-preview'), 'Remove 1 permanently').click();
    await pause(900);
    result.partial = [document.querySelector('.removal-report h2')?.textContent, fake.photos.has('upload-kids.jpg')];
    buttonIn(document.querySelector('.photos-page'), 'Finish removing').click();
    await pause(900);
    result.finished = [document.querySelector('.removal-report h2')?.textContent, fake.photos.has('upload-kids.jpg'), fake.find('waffles').photo];

    // Waffles keeps its recipe and history, and shows a placeholder.
    await go('#waffles');
    result.placeholder = document.querySelector('.photo-removed')?.textContent;
    await go('#');
    result.card = [...document.querySelectorAll('.card')].find((c) => c.textContent.includes('Waffles'))?.querySelector('img') === null;

    // The agent prepares a removal; it waits for Kaylee, who reviews and approves it.
    fake.photos.set('upload-agent.jpg', 'x');
    fake.me = { person: 'kaylee', owner: true, name: 'Kaylee (agent)' };
    fake.meIsAgent = true;
    const agentTry = await (await import('/js/book.js')).prepareRemoval([{ bucket_id: 'recipe-photos', name: 'upload-agent.jpg' }], 'cleanup', 'agent found a stray test photo');
    let agentApprove;
    try { await (await import('/js/book.js')).carryOutRemoval({ id: agentTry.id, photos: agentTry.photos }); } catch (error) { agentApprove = error.message; }
    result.agentApprove = [agentApprove, fake.photos.has('upload-agent.jpg')];
    fake.me = { person: 'kaylee', owner: true, name: 'Kaylee' };
    fake.meIsAgent = false;
    await go('#');
    await go('#/photos');
    result.waiting = document.querySelector('.removal-list')?.textContent.includes('Prepared by Kaylee (agent)');
    buttonIn(document.querySelector('.removal-list'), 'Review 1 photo').click();
    await pause(400);
    buttonIn(document.querySelector('.removal-preview'), 'Remove 1 permanently').click();
    await pause(900);
    result.agentBatch = [document.querySelector('.removal-report h2')?.textContent, fake.photos.has('upload-agent.jpg')];
    report(result);
} catch (error) {
    report({ error: String(error && error.stack || error) + " PAGE: " + document.querySelector("main").textContent.slice(0, 600) + " RESULT: " + JSON.stringify(result ?? {}) });
}
</script>`;

test('Owners remove unused photos with one confirmation; privacy removal keeps recipes and shows a placeholder', { skip: !chrome && 'Chrome is not installed' }, async () => {
    const r = await runPage(PAGE, { width: 390, timeout: 50000 });
    assert.equal(r.error, undefined, r.error);
    assert.equal(r.familyLink, false);
    assert.equal(r.familyPage, true);
    assert.deepEqual(r.headings, ['Not needed (2)', 'In use (2)', 'Earlier removals']);
    assert.equal(r.inUseDisabled, true);
    assert.equal(r.usedBy, true);
    assert.deepEqual(r.preview, ['Remove 2 photos for good?', 2]);
    assert.equal(r.beforeConfirm, 4, 'nothing removed before confirming');
    assert.deepEqual(r.cleanup, ['Removed 2 of 2 photos', false, false, 2]);
    assert.equal(r.privacyEnabled, true);
    assert.equal(r.privacyWarning, true);
    assert.deepEqual(r.partial, ['Removed 0 of 1 photo', true]);
    assert.deepEqual(r.finished, ['Removed 1 of 1 photo', false, 'upload-kids.jpg']);
    assert.equal(r.placeholder, 'Photo removed');
    assert.equal(r.card, true);
    assert.match(r.agentApprove[0], /Only Kaylee or Tim, signed in, can approve/);
    assert.equal(r.agentApprove[1], true);
    assert.equal(r.waiting, true);
    assert.deepEqual(r.agentBatch, ['Removed 1 of 1 photo', false]);
});
