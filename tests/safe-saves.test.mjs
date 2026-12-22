// Saving, archiving and importing from the website's side, against a stand-in Supabase.
// Covers the cases Codex listed: conflicts, lost answers, permission errors, photos, import, the bundle.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

// Signed in before the website's modules load, as a returning editor would be.
const saved = new Map([['recipes-session', JSON.stringify({ accessToken: 'token', refreshToken: 'refresh', expiresAt: Date.now() + 3600000 })]]);
globalThis.localStorage = { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value), removeItem: (key) => saved.delete(key) };

const { fakeSupabase } = await import('./fake-supabase.mjs');
const { archiveRecipe, forgetBook, importRecipes, loadBook, restoreRecipe, saveRecipe, toRow } = await import('../js/book.js');
const { buildBundle } = await import('../scripts/build-bundle.mjs');

const recipe = (id, extra = {}) => ({
    id, title: id, chef: '', category: 'Breads', yield: '', photo: '', sourceUrl: '', notes: '',
    ingredientGroups: [{ name: '', ingredients: [{ amount: '1', unit: 'cup', name: 'flour' }] }], instructions: ['Bake.'],
    needsReview: [], ...extra,
});
let fake;
beforeEach(() => {
    fake = fakeSupabase({ recipes: [toRow(recipe('pie', { photo: 'upload-old.jpg' })), toRow(recipe('bread'))] });
    fake.photos.set('upload-old.jpg', 'old');
    globalThis.fetch = fake.fetch;
    forgetBook();
});
const book = async () => { forgetBook(); return loadBook(); };
const deletes = () => fake.log.filter((line) => line.startsWith('DELETE'));

test('A save from the revision the edit started on goes through', async () => {
    const { recipes, revisions } = await book();
    const pie = recipes.find(({ id }) => id === 'pie');
    const revision = await saveRecipe({ ...pie, notes: 'mine' }, { baseRevision: revisions.get('pie') });
    assert.equal(revision, 2);
    assert.equal(fake.find('pie').notes, 'mine');
});

test('27: two tabs started from the same revision: the second save is refused, the first stands', async () => {
    const { recipes, revisions } = await book();
    const pie = recipes.find(({ id }) => id === 'pie');
    await saveRecipe({ ...pie, notes: 'tab one' }, { baseRevision: revisions.get('pie') });
    await assert.rejects(saveRecipe({ ...pie, notes: 'tab two' }, { baseRevision: revisions.get('pie') }),
        (error) => error.hint === 'revision_conflict' && /Someone else changed this recipe/.test(error.message));
    assert.equal(fake.find('pie').notes, 'tab one');
});

test('22, 23: an old draft keeps its own revision, so it can never replace a newer save', async () => {
    const draftBase = (await book()).revisions.get('pie'); // the draft was started here
    fake.personEdits('pie', { notes: 'Kaylee' });             // someone saves on another phone
    const fresh = await book();                               // the page reloads and loads the newer book
    assert.notEqual(fresh.revisions.get('pie'), draftBase);
    const pie = fresh.recipes.find(({ id }) => id === 'pie');
    await assert.rejects(saveRecipe({ ...pie, notes: 'old draft' }, { baseRevision: draftBase }), { hint: 'revision_conflict' });
    await assert.rejects(saveRecipe({ ...pie, notes: 'draft with no known start' }, { baseRevision: null }), { hint: 'revision_conflict' });
    assert.equal(fake.find('pie').notes, 'Kaylee');
});

test('24: a permission error is shown as one, even when the recipe also changed', async () => {
    const { recipes, revisions } = await book();
    fake.personEdits('pie', { notes: 'Kaylee' });
    const original = globalThis.fetch;
    globalThis.fetch = async (address, options) => (String(address).includes('/rpc/')
        ? new Response(JSON.stringify({ code: 'PT403', message: 'Only editors can change the cookbook.', hint: 'not_editor' }), { status: 403 })
        : original(address, options));
    const pie = recipes.find(({ id }) => id === 'pie');
    await assert.rejects(saveRecipe({ ...pie, notes: 'x' }, { baseRevision: revisions.get('pie') }),
        (error) => error.status === 403 && /cannot edit/.test(error.message) && !/Someone else/.test(error.message));
});

test('25: the save went through but the answer was lost: it counts as saved, and no photo is touched', async () => {
    const { recipes, revisions } = await book();
    const pie = recipes.find(({ id }) => id === 'pie');
    fake.loseAnswer = true;
    const revision = await saveRecipe({ ...pie, notes: 'mine' }, { baseRevision: revisions.get('pie'), newPhoto: new Blob(['jpeg']) });
    assert.equal(revision, 2);
    assert.match(fake.find('pie').photo, /^upload-/);
    assert.deepEqual(deletes(), []);
    assert.ok(fake.photos.has('upload-old.jpg'));
});

test('25: the connection dropped before anything was saved: it says it could not confirm', async () => {
    const { recipes, revisions } = await book();
    const pie = recipes.find(({ id }) => id === 'pie');
    fake.offlineAfter = 0;
    await assert.rejects(saveRecipe({ ...pie, notes: 'mine' }, { baseRevision: revisions.get('pie') }), (error) => error.uncertain === true);
    fake.offline = false; fake.offlineAfter = Infinity;
    assert.equal(fake.find('pie').notes, '');
});

test('26: replacing or removing a photo never deletes a photo, even when the save fails', async () => {
    const { recipes, revisions } = await book();
    const pie = recipes.find(({ id }) => id === 'pie');
    await saveRecipe({ ...pie }, { baseRevision: revisions.get('pie'), newPhoto: new Blob(['new']) });
    await saveRecipe({ ...pie, photo: '' }, { baseRevision: 2 });
    await assert.rejects(saveRecipe({ ...pie }, { baseRevision: 1, newPhoto: new Blob(['another']) }));
    assert.deepEqual(deletes(), []);
    assert.ok(fake.photos.has('upload-old.jpg'));
    assert.equal(fake.photos.size, 3); // the old photo and both new ones are all kept
});

test('29, 30: archive hides a recipe from visitors, editors find it in the archive, restore brings it back', async () => {
    let { revisions } = await book();
    await assert.rejects(archiveRecipe({ id: 'pie' }, revisions.get('pie') + 5), { hint: 'revision_conflict' });
    await archiveRecipe({ id: 'pie' }, revisions.get('pie'));
    const editorView = await book();
    assert.ok(!editorView.recipes.some(({ id }) => id === 'pie'));
    assert.deepEqual(editorView.archived.map(({ recipe: r }) => r.id), ['pie']);
    assert.ok(editorView.takenIds.has('pie'));
    // A visitor's request (no sign-in) never returns it at all.
    const visitor = await (await fake.fetch('https://x.supabase.co/rest/v1/recipes?select=id', {})).json();
    assert.ok(!visitor.some(({ id }) => id === 'pie'));
    ({ revisions } = editorView);
    await restoreRecipe({ id: 'pie' }, revisions.get('pie'));
    const after = await book();
    assert.ok(after.recipes.some(({ id }) => id === 'pie'));
    assert.equal(fake.find('pie').photo, 'upload-old.jpg');
    assert.deepEqual(deletes(), []);
});

test('Import only adds: existing recipes, archived ones included, are skipped and listed', async () => {
    const { revisions } = await book();
    await archiveRecipe({ id: 'bread' }, revisions.get('bread'));
    const result = await importRecipes([recipe('pie', { notes: 'overwrite?' }), recipe('bread', { notes: 'overwrite?' }), recipe('rolls')]);
    assert.deepEqual(result.added, ['rolls']);
    assert.deepEqual(result.skipped.map(({ id, archived }) => `${id}:${archived}`).sort(), ['bread:true', 'pie:false']);
    assert.equal(fake.find('pie').notes, '');
    assert.equal(fake.find('bread').notes, '');
});

test('A new recipe cannot take an archived recipe\'s name', async () => {
    const { revisions } = await book();
    await archiveRecipe({ id: 'bread' }, revisions.get('bread'));
    await assert.rejects(saveRecipe(recipe('bread'), { isNew: true }), /archived recipe already has that name/);
});

test('31: the bundled copy is built from a visitor\'s view and never contains an archived recipe', async () => {
    const { revisions } = await book();
    await archiveRecipe({ id: 'bread' }, revisions.get('bread'));
    const requests = [];
    const bundle = await buildBundle((address, options) => { requests.push(options?.headers ?? {}); return fake.fetch(address, options); });
    assert.deepEqual(bundle.recipes.map(({ id }) => id), ['pie']);
    assert.ok(!Number.isNaN(Date.parse(bundle.builtAt)), 'the bundle is dated, so the site can say how old it is');
    assert.ok(requests.every((headers) => !headers.Authorization));
    // Even if an archived recipe were returned, nothing would be written.
    await assert.rejects(buildBundle(async (address) => new Response(JSON.stringify(
        address.includes('categories') ? [{ name: 'Breads' }] : [{ ...toRow(recipe('bread')), archived_at: '2026-12-21' }]))), /archived/);
});

test('The saved copy keeps "Added by" names, apart from the recipes (Codex review 2)', async () => {
    fake.find('pie').added_by = 'Jess';
    const bundle = await buildBundle(fake.fetch);
    assert.deepEqual(bundle.addedBy, { pie: 'Jess' });
    const written = JSON.parse(JSON.stringify(bundle)); // as data/recipes.json is written
    assert.equal('addedBy' in written.recipes.find(({ id }) => id === 'pie'), false, 'recipes stay in the recipe format');
    // Before family editing there is no such column: the copy is built as before.
    for (const row of fake.recipes) delete row.added_by; // (the stand-in returns every column it has)
    const before = await buildBundle(async (address, options) => (address.includes('added_by')
        ? new Response(JSON.stringify({ code: '42703', message: 'column recipes.added_by does not exist' }), { status: 400 })
        : fake.fetch(address, options)));
    assert.equal(before.addedBy, undefined);
    assert.deepEqual(before.recipes.map(({ id }) => id).sort(), ['bread', 'pie']);
    // Any other failure (no permission, the network) stops the build instead of quietly dropping the names.
    await assert.rejects(buildBundle(async (address, options) => (address.includes('added_by')
        ? new Response(JSON.stringify({ code: '42501', message: 'permission denied' }), { status: 401 })
        : fake.fetch(address, options))), /Could not read recipes \(HTTP 401\)/);
    // The site shows the name when it falls back to the saved copy.
    globalThis.fetch = async (address) => (String(address).includes('supabase.co')
        ? Promise.reject(new Error('offline')) : new Response(JSON.stringify(written)));
    const offline = await book();
    assert.equal(offline.live, false);
    assert.equal(offline.recipes.find(({ id }) => id === 'pie').addedBy, 'Jess');
});
