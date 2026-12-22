// Suggested photos in a real browser (Chrome), against the stand-in Supabase: a family member suggests a photo,
// it stays private, the owner previews it with their own login and accepts; publishing is a copy, then the
// accept checks it. A failed copy changes nothing and accepting again works. Skipped when Chrome is not installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chrome, runPage, SETUP } from './browser-harness.mjs';

const header = readFileSync(new URL('../index.html', import.meta.url), 'utf8').match(/<header class="top-bar">[\s\S]*?<\/header>/)[0];

const PAGE = `<!DOCTYPE html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/css/styles.css">
${header}<main id="app" class="page"></main><script type="module">
${SETUP}
try {
    useFake(fakeSupabase({ me: { person: 'jess', owner: false, name: 'Jess' }, recipes: [row('pancakes', { title: 'Pancakes', photo: 'pancakes.jpg' })] }));
    const { forgetBook } = await import('/js/book.js');
    const go = async (hash) => { location.hash = hash; await pause(500); };
    const result = {};
    await import('/js/app.js');
    await pause(500);

    // Jess suggests a real photo: it goes to the private bucket, not the public one.
    await go('#/suggest/pancakes');
    const form = document.querySelector('form');
    const canvas = Object.assign(document.createElement('canvas'), { width: 40, height: 30 });
    canvas.getContext('2d').fillRect(0, 0, 40, 30);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg'));
    const input = form.querySelector('input[type=file]');
    const files = new DataTransfer();
    files.items.add(new File([blob], 'pancakes.jpg', { type: 'image/jpeg' }));
    input.files = files.files;
    input.dispatchEvent(new Event('change'));
    await pause(800);
    result.keepButton = buttonIn(form, 'Keep the current photo')?.textContent;
    form.querySelector('button.primary').click();  // a photo alone is a change worth sending
    await pause(900);
    const s = fake.suggestions[0];
    result.stored = s && [Boolean(s.photo), s.proposed.photo, fake.suggestedPhotos.size, fake.photos.size];
    result.recipePhoto = fake.find('pancakes').photo;

    // Another family member cannot see it.
    fake.me = { person: 'cody', owner: false, name: 'Cody' };
    const asCody = await fetch('https://example.supabase.co/storage/v1/object/authenticated/suggested-photos/' + s.photo, { headers: { Authorization: 'Bearer token' } });
    result.codySees = asCody.ok;

    // Kaylee opens it: the summary names the photo, and opening the change loads it privately.
    fake.me = { person: 'kaylee', owner: true, name: 'Kaylee' };
    forgetBook();
    await go('#');
    await go('#pancakes');
    result.summary = document.querySelector('#suggestions .suggestion-head').textContent;
    const details = document.querySelector('#suggestions details');
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
    await pause(500);
    result.preview = document.querySelector('.suggested-photo img')?.src.startsWith('blob:');

    // The copy fails once: nothing changes and the suggestion stays open.
    fake.failCopy = true;
    buttonIn(document.querySelector('#suggestions .suggestion'), 'Accept').click();
    await pause(800);
    result.afterFailedCopy = [fake.find('pancakes').photo, fake.suggestions[0].status, document.querySelector('#suggestions .problem')?.textContent ?? ''];

    // Accepting again: the photo is copied under its public name, checked, and the recipe points at it.
    buttonIn(document.querySelector('#suggestions .suggestion'), 'Accept').click();
    await pause(900);
    const published = fake.suggestions[0].publish_name;
    result.accepted = [fake.find('pancakes').photo === published, fake.photos.has(published), fake.suggestions[0].status, fake.suggestedPhotos.size];
    report(result);
} catch (error) {
    report({ error: String(error && error.stack || error) });
}
</script>`;

test('Suggested photos stay private until accepted; a failed copy changes nothing and accepting again works', { skip: !chrome && 'Chrome is not installed' }, async () => {
    const r = await runPage(PAGE, { width: 390, timeout: 40000 });
    assert.equal(r.error, undefined, r.error);
    assert.equal(r.keepButton, 'Keep the current photo');
    assert.deepEqual(r.stored, [true, 'pancakes.jpg', 1, 0]);
    assert.equal(r.recipePhoto, 'pancakes.jpg');
    assert.equal(r.codySees, false);
    assert.match(r.summary, /^Jess suggested photo ·/);
    assert.equal(r.preview, true);
    assert.equal(r.afterFailedCopy[0], 'pancakes.jpg');
    assert.equal(r.afterFailedCopy[1], 'open');
    assert.notEqual(r.afterFailedCopy[2], '');
    assert.deepEqual(r.accepted, [true, true, 'accepted', 1]);
});
