// The photo backup (Codex HIGH-02, HIGH-03): works before the history migration without a login, needs the
// history after it, fails visibly when the history cannot be read, reads page by page, and is verifiable.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const stored = new Map();
globalThis.localStorage = { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value), removeItem: (key) => stored.delete(key) };
const { fakeSupabase } = await import('./fake-supabase.mjs');
const { backupPhotos, verifyBackup } = await import('../scripts/backup-photos.mjs');
const { signInAgent } = await import('../scripts/recipe-actions.mjs');

const row = (id, photo) => ({ id, title: id, chef: '', category: 'Breads', yield: '', photo, source_url: '', notes: '', ingredient_groups: [], instructions: [] });
const signIn = () => signInAgent('agent@example.com', 'right');
let folder;
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'photos-')); });

test('Before the history migration: no login needed, every recipe photo is copied, and it verifies', async () => {
    const fake = fakeSupabase({ history: false, recipes: [row('pie', 'upload-a.jpg'), row('bread', 'bread.jpg')] });
    fake.photos.set('upload-a.jpg', 'A');
    globalThis.fetch = fake.fetch;
    const manifest = await backupPhotos(folder); // no signIn given: must not need one
    assert.equal(manifest.mode, 'before history');
    assert.deepEqual(manifest.files.map(({ name }) => name), ['upload-a.jpg']);
    assert.deepEqual(verifyBackup(folder), []);
    writeFileSync(join(folder, 'upload-a.jpg'), 'changed');
    assert.match(verifyBackup(folder).join(), /changed since the backup/);
});

test('After the migration: the agent signs in and old photos from the history are included', async () => {
    const fake = fakeSupabase({ recipes: [row('pie', 'upload-new.jpg')], versions: [{ photo: 'upload-old.jpg' }, { photo: 'upload-new.jpg' }] });
    fake.photos.set('upload-new.jpg', 'N'); fake.photos.set('upload-old.jpg', 'O');
    globalThis.fetch = fake.fetch;
    await assert.rejects(backupPhotos(folder), /needs the agent's login/);
    const manifest = await backupPhotos(folder, { signIn });
    assert.equal(manifest.mode, 'with history');
    assert.deepEqual(manifest.files.map(({ name }) => name), ['upload-new.jpg', 'upload-old.jpg']);
    assert.deepEqual(verifyBackup(folder), []);
});

test('If the history cannot be read, the backup fails instead of skipping it', async () => {
    const fake = fakeSupabase({ recipes: [row('pie', 'upload-a.jpg')], versions: [{ photo: 'upload-a.jpg' }] });
    fake.photos.set('upload-a.jpg', 'A');
    globalThis.fetch = fake.fetch;
    fake.historyBroken = true;
    await assert.rejects(backupPhotos(folder, { signIn }));
    fake.historyBroken = false;
    fake.recipe_versions = [];
    await assert.rejects(backupPhotos(folder, { signIn }), /history came back empty/);
});

test('A missing photo fails the backup and is named in the manifest', async () => {
    const fake = fakeSupabase({ history: false, recipes: [row('pie', 'upload-gone.jpg')] });
    globalThis.fetch = fake.fetch;
    await assert.rejects(backupPhotos(folder), /upload-gone.jpg/);
    const manifest = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8'));
    assert.deepEqual(manifest.missing.map(({ name }) => name), ['upload-gone.jpg']);
    assert.match(verifyBackup(folder).join(), /missing/);
});

test('More history than one page: every page is read', async () => {
    const versions = Array.from({ length: 2500 }, (_, i) => ({ photo: `upload-${String(i).padStart(4, '0')}.jpg` }));
    const fake = fakeSupabase({ recipes: [row('pie', '')], versions });
    for (const { photo } of versions) fake.photos.set(photo, 'x');
    globalThis.fetch = fake.fetch;
    const manifest = await backupPhotos(folder, { signIn });
    assert.equal(manifest.versionsRead, 2500);
    assert.equal(manifest.copied, 2500);
});
