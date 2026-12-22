// The recovery backup (Codex round 2 HIGH-02/HIGH-03, round 3 HIGH-01/HIGH-03/MEDIUM-01):
// the mode is chosen, never guessed; with history it signs in before reading anything; it saves every
// recipe (archived ones too) and every version; it reads every page whatever the server's page size;
// it fails visibly when anything is missing; and a backup can be checked later.
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const stored = new Map();
globalThis.localStorage = { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value), removeItem: (key) => stored.delete(key) };
const { fakeSupabase } = await import('./fake-supabase.mjs');
const { backupPhotos, checkFamily, checkHistory, readAll, verifyBackup } = await import('../scripts/backup-photos.mjs');
const { signInAgent } = await import('../scripts/recipe-actions.mjs');

const row = (id, photo) => ({ id, title: id, chef: '', category: 'Breads', yield: '', photo, source_url: '', notes: '', ingredient_groups: [], instructions: [] });
const signIn = () => signInAgent('agent@example.com', 'right');
const json = (name) => JSON.parse(readFileSync(join(folder, name), 'utf8'));
let folder;
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), 'backup-')); });

test('No mode, no backup: the mode is always chosen, never guessed', async () => {
    globalThis.fetch = fakeSupabase({ history: false }).fetch;
    await assert.rejects(backupPhotos(folder), /Choose the backup mode/);
});

test('Before the history migration: no login, every recipe and photo saved, and it verifies', async () => {
    const fake = fakeSupabase({ history: false, recipes: [row('pie', 'upload-a.jpg'), row('bread', 'bread.jpg')] });
    fake.photos.set('upload-a.jpg', 'A');
    globalThis.fetch = fake.fetch;
    const manifest = await backupPhotos(folder, { mode: 'before-history' });
    assert.equal(manifest.mode, 'before-history');
    assert.deepEqual(manifest.files.map(({ name }) => name), ['upload-a.jpg']);
    assert.deepEqual(json('recipes.json').map(({ id }) => id).sort(), ['bread', 'pie']);
    assert.ok(!fake.log.some((line) => line.includes('/auth/')), 'no login was used');
    assert.deepEqual(verifyBackup(folder), []);
    writeFileSync(join(folder, 'upload-a.jpg'), 'changed');
    assert.match(verifyBackup(folder).join(), /changed since the backup/);
});

test('Before-history mode refuses once the history exists (visitors are refused the table), so it never downgrades', async () => {
    const fake = fakeSupabase({ recipes: [row('pie', 'upload-a.jpg')] });
    fake.photos.set('upload-a.jpg', 'A');
    globalThis.fetch = fake.fetch;
    await assert.rejects(backupPhotos(folder, { mode: 'before-history' }), /history is already in place.*--with-history/);
});

test('With history: signs in before reading anything, even though visitors are refused the history', async () => {
    const fake = fakeSupabase({ recipes: [row('pie', 'upload-new.jpg')], versions: [{ photo: 'upload-old.jpg' }] });
    fake.photos.set('upload-new.jpg', 'N'); fake.photos.set('upload-old.jpg', 'O');
    globalThis.fetch = fake.fetch;
    // The exact failure Codex reproduced: a visitor's read of the history is a permission error.
    await assert.rejects(fetch('https://x.supabase.co/rest/v1/recipe_versions?select=id').then(async (r) => { if (!r.ok) throw new Error((await r.json()).message); }),
        /permission denied for table recipe_versions/);
    await assert.rejects(backupPhotos(folder, { mode: 'with-history' }), /needs the agent's login/);
    fake.log.length = 0;
    const manifest = await backupPhotos(folder, { mode: 'with-history', signIn });
    const firstRead = fake.log.findIndex((line) => line.startsWith('GET /rest/v1/'));
    const login = fake.log.findIndex((line) => line.includes('/auth/v1/token'));
    assert.ok(login >= 0 && login < firstRead, 'the login comes before the first read');
    assert.equal(manifest.mode, 'with-history');
    assert.deepEqual(manifest.files.map(({ name }) => name), ['upload-new.jpg', 'upload-old.jpg']);
    assert.deepEqual(verifyBackup(folder), []);
});

test('The recovery backup keeps archived recipes and the full history: ancestry, attribution and photos', async () => {
    const fake = fakeSupabase({ recipes: [row('pie', 'upload-pie.jpg'), row('old-pie', 'upload-old.jpg')] });
    fake.photos.set('upload-pie.jpg', 'P'); fake.photos.set('upload-old.jpg', 'O');
    fake.find('old-pie').archived_at = '2026-12-21T00:00:00Z';
    const first = fake.recipe_versions.find((v) => v.recipe_id === 'pie');
    fake.recipe_versions.push({ id: 99, recipe_id: 'pie', revision: 2, parent_version_id: first.id, actor: 'kaylee', via: 'web',
        origin: 'edit', note: 'less sugar', content: { ...first.content, photo: 'upload-pie.jpg' } });
    Object.assign(fake.find('pie'), { current_version_id: 99, revision: 2 });
    globalThis.fetch = fake.fetch;
    const manifest = await backupPhotos(folder, { mode: 'with-history', signIn });
    assert.equal(manifest.archivedRecipes, 1);
    const recipes = json('recipes.json');
    assert.equal(recipes.find(({ id }) => id === 'old-pie').archived_at, '2026-12-21T00:00:00Z');
    const versions = json('versions.json');
    const edit = versions.find(({ id }) => id === 99);
    assert.deepEqual([edit.parent_version_id, edit.actor, edit.via, edit.note, edit.content.photo], [first.id, 'kaylee', 'web', 'less sugar', 'upload-pie.jpg']);
    assert.deepEqual(verifyBackup(folder), []);
    // A version removed from the backup is caught: the current version no longer resolves.
    writeFileSync(join(folder, 'versions.json'), JSON.stringify(versions.filter(({ id }) => id !== 99)));
    assert.match(verifyBackup(folder).join(), /versions.json: file changed[\s\S]*current version is missing/);
});

test('If the history cannot be read, is empty or does not add up, the backup fails instead of skipping it', async () => {
    const fake = fakeSupabase({ recipes: [row('pie', 'upload-a.jpg')] });
    fake.photos.set('upload-a.jpg', 'A');
    globalThis.fetch = fake.fetch;
    fake.historyBroken = true;
    await assert.rejects(backupPhotos(folder, { mode: 'with-history', signIn }));
    fake.historyBroken = false;
    const kept = fake.recipe_versions;
    fake.recipe_versions = [];
    await assert.rejects(backupPhotos(folder, { mode: 'with-history', signIn }), /history came back empty/);
    fake.recipe_versions = kept.map((v) => ({ ...v, parent_version_id: 12345 }));
    await assert.rejects(backupPhotos(folder, { mode: 'with-history', signIn }), /does not add up.*parent is missing/);
});

test('A missing photo fails the backup and is named in the manifest', async () => {
    const fake = fakeSupabase({ history: false, recipes: [row('pie', 'upload-gone.jpg')] });
    globalThis.fetch = fake.fetch;
    await assert.rejects(backupPhotos(folder, { mode: 'before-history' }), /upload-gone.jpg/);
    assert.deepEqual(json('manifest.json').missing.map(({ name }) => name), ['upload-gone.jpg']);
    assert.match(verifyBackup(folder).join(), /missing/);
});

test('The server sends smaller pages than asked (Codex: 1,250 rows, 500 per page): every row is still read', async () => {
    const fake = fakeSupabase({ history: false, pageLimit: 500,
        recipes: Array.from({ length: 1250 }, (_, i) => row(`r${String(i).padStart(4, '0')}`, '')) });
    globalThis.fetch = fake.fetch;
    const rows = await readAll('recipes?select=*');
    assert.equal(rows.length, 1250);
    assert.equal(new Set(rows.map(({ id }) => id)).size, 1250);
});

test('More history than one page: every version and photo is included', async () => {
    const versions = Array.from({ length: 2500 }, (_, i) => ({ photo: `upload-${String(i).padStart(4, '0')}.jpg` }));
    const fake = fakeSupabase({ recipes: [row('pie', '')], versions, pageLimit: 700 });
    for (const { photo } of versions) fake.photos.set(photo, 'x');
    globalThis.fetch = fake.fetch;
    const manifest = await backupPhotos(folder, { mode: 'with-history', signIn });
    assert.equal(manifest.versionsRead, 2501);
    assert.equal(manifest.copied, 2500);
    assert.deepEqual(verifyBackup(folder), []);
});

// Codex round 4 MEDIUM-02: the history must agree with the recipes, not just have every id present.
const v = (id, recipe_id, revision, parent_version_id = null) => ({ id, recipe_id, revision, parent_version_id, content: {} });
const r = (id, revision, current_version_id) => ({ id, revision, current_version_id });

test('History checks: Codex\'s dataset (current at 1 while version 2 exists) and every other mismatch are caught', () => {
    assert.deepEqual(checkHistory([r('pie', 2, 2)], [v(1, 'pie', 1), v(2, 'pie', 2, 1)]), []);
    assert.match(checkHistory([r('pie', 1, 1)], [v(1, 'pie', 1), v(2, 'pie', 2, 1)]).join(), /newer version \(2\)/);
    assert.match(checkHistory([r('pie', 2, 1)], [v(1, 'pie', 1), v(2, 'pie', 2, 1)]).join(), /at revision 2 but its current version is 1/);
    assert.match(checkHistory([r('pie', 1, 9), r('cake', 1, 9)], [v(9, 'cake', 1)]).join(), /pie: its current version belongs to cake/);
    assert.match(checkHistory([r('pie', 2, 2), r('cake', 1, 1)], [v(1, 'cake', 1), v(2, 'pie', 2, 1)]).join(), /its parent belongs to cake/);
    assert.match(checkHistory([r('pie', 3, 3)], [v(1, 'pie', 1), v(2, 'pie', 2, 1), v(3, 'pie', 3, 1)]).join(), /parent is revision 1, not 2/);
    assert.match(checkHistory([r('pie', 2, 2)], [v(1, 'pie', 1), v(2, 'pie', 2)]).join(), /revision 2 has no parent/);
    assert.match(checkHistory([r('pie', 1, 1)], [v(1, 'pie', 1), v(2, 'pie', 1)]).join(), /two versions have revision 1/);
    assert.match(checkHistory([r('pie', 1, 1)], [v(1, 'pie', 1), v(2, 'gone', 1)]).join(), /recipe gone is not in the backup/);
});

test('A save during the backup: it reads again and saves a matching set; if edits never stop, it fails clearly', async () => {
    const fake = fakeSupabase({ recipes: [row('pie', '')] });
    globalThis.fetch = fake.fetch;
    const realFetch = fake.fetch;
    let edits = 1;
    // Someone saves pie right after the backup reads the history, the first time only.
    globalThis.fetch = async (address, options) => {
        const response = await realFetch(address, options);
        if (String(address).includes('/recipe_versions') && String(address).includes('offset=0') && edits > 0) {
            edits -= 1;
            const row = fake.find('pie');
            const version = { id: 50, recipe_id: 'pie', revision: row.revision + 1, parent_version_id: row.current_version_id, content: {} };
            fake.recipe_versions.push(version);
            Object.assign(row, { revision: version.revision, current_version_id: 50 });
        }
        return response;
    };
    const manifest = await backupPhotos(folder, { mode: 'with-history', signIn });
    assert.equal(manifest.versionsRead, 2);
    assert.equal(json('recipes.json')[0].revision, 2);
    assert.deepEqual(verifyBackup(folder), []);

    edits = Infinity; // it keeps changing
    let next = 100;
    globalThis.fetch = async (address, options) => {
        const response = await realFetch(address, options);
        if (String(address).includes('/recipe_versions') && String(address).includes('offset=0')) {
            const row = fake.find('pie');
            const version = { id: next++, recipe_id: 'pie', revision: row.revision + 1, parent_version_id: row.current_version_id, content: {} };
            fake.recipe_versions.push(version);
            Object.assign(row, { revision: version.revision, current_version_id: version.id });
        }
        return response;
    };
    await assert.rejects(backupPhotos(mkdtempSync(join(tmpdir(), 'backup-')), { mode: 'with-history', signIn }), /kept changing during the backup/);
});

test('Family editing: suggestions with their decisions and the people list are saved and verified (Codex family MEDIUM-03)', async () => {
    const fake = fakeSupabase({ recipes: [row('pie', '')], versions: [{ photo: '' }] });
    fake.suggestions.push({ id: 1, recipe_id: 'pie', author_name: 'Jess', status: 'declined', decision_note: 'plain is better', proposed: { photo: 'upload-suggested.jpg' } });
    fake.photos.set('upload-suggested.jpg', 'S');
    globalThis.fetch = fake.fetch;
    const manifest = await backupPhotos(folder, { mode: 'with-history', signIn });
    assert.deepEqual(manifest.data.map(({ name, rows }) => [name, rows]),
        [['recipes.json', 1], ['versions.json', 2], ['suggestions.json', 1], ['people.json', 2]]);
    assert.equal(json('suggestions.json')[0].decision_note, 'plain is better');
    assert.deepEqual(json('people.json').map(({ display_name: name, acts_for: actsFor }) => [name, actsFor]), [['Kaylee', null], ['', 'kaylee']]);
    assert.deepEqual(manifest.files.map(({ name }) => name), ['upload-suggested.jpg']); // a photo only a suggestion uses
    assert.deepEqual(verifyBackup(folder), []);
    // A changed or missing family file is caught.
    writeFileSync(join(folder, 'people.json'), '[]\n');
    assert.match(verifyBackup(folder).join(' '), /people\.json: file changed/);
});

test('A cookbook without family editing yet is backed up as before', async () => {
    const fake = fakeSupabase({ recipes: [row('pie', '')], versions: [{ photo: '' }], family: false });
    globalThis.fetch = fake.fetch;
    const manifest = await backupPhotos(folder, { mode: 'with-history', signIn });
    assert.deepEqual(manifest.data.map(({ name }) => name), ['recipes.json', 'versions.json']);
    assert.deepEqual(verifyBackup(folder), []);
});

test('A failure reading the suggestions stops the backup; it is never taken for "no family editing" (Codex review 2, HIGH-02)', async () => {
    const fake = fakeSupabase({ recipes: [row('pie', '')], versions: [{ photo: '' }] });
    fake.denySuggestions = true; // HTTP 403, 42501, "permission denied for table suggestions"
    globalThis.fetch = fake.fetch;
    await assert.rejects(backupPhotos(folder, { mode: 'with-history', signIn }), /Could not read the suggestions, so the backup stopped: permission denied/);
    assert.equal(existsSync(join(folder, 'manifest.json')), false, 'no backup that could pass for complete');
});

test('A backup taken with family editing must keep both family files to verify', async () => {
    const fake = fakeSupabase({ recipes: [row('pie', '')], versions: [{ photo: '' }] });
    globalThis.fetch = fake.fetch;
    const manifest = await backupPhotos(folder, { mode: 'with-history', signIn });
    assert.equal(manifest.family, true);
    // Someone removes both files and their manifest entries: still caught.
    const edited = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8'));
    edited.data = edited.data.filter(({ name }) => !['suggestions.json', 'people.json'].includes(name));
    writeFileSync(join(folder, 'manifest.json'), JSON.stringify(edited));
    assert.match(verifyBackup(folder).join(' '), /suggestions\.json: not listed in the manifest.*people\.json: not listed in the manifest/);
});

test('Accepted suggestions must point at a revision in the history (Codex review 2, MEDIUM-01)', () => {
    const recipes = [{ id: 'pie' }];
    const versions = [{ recipe_id: 'pie', revision: 1 }, { recipe_id: 'pie', revision: 2 }];
    assert.deepEqual(checkFamily(recipes, versions, [{ id: 1, recipe_id: 'pie', status: 'accepted', accepted_revision: 2 }, { id: 2, recipe_id: 'pie', status: 'open' }]), []);
    assert.match(checkFamily(recipes, versions, [{ id: 3, recipe_id: 'pie', status: 'accepted', accepted_revision: 3 }]).join(), /suggestion 3: accepted at pie revision 3, which is not in the history/);
    assert.match(checkFamily(recipes, versions, [{ id: 4, recipe_id: 'cake', status: 'open' }]).join(), /suggestion 4: its recipe cake is not in the backup/);
});

test('A backup whose suggestions do not match the history is not taken (an accept seen without its revision)', async () => {
    const fake = fakeSupabase({ recipes: [row('pie', '')], versions: [{ photo: '' }] });
    fake.suggestions.push({ id: 1, recipe_id: 'pie', author_name: 'Jess', status: 'accepted', accepted_revision: 9, proposed: { photo: '' } });
    globalThis.fetch = fake.fetch;
    await assert.rejects(backupPhotos(folder, { mode: 'with-history', signIn }), /kept changing during the backup/);
});
