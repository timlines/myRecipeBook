import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { toRow } from '../js/book.js';
import { readImport } from '../js/manage.js';
import { checkPhoto } from '../scripts/recipe-actions.mjs';
import { main } from '../scripts/recipes.mjs';
import { fakeSupabase } from './fake-supabase.mjs';

const PASSWORD = 'secret-for-tests';
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, 0xff, 0xda, 0, 2, 9, 9, 0xff, 0xd9]);
const recipe = (id, extra = {}) => ({
    id, title: id.replace('-', ' '), chef: '', category: 'Breads', yield: '', photo: '', sourceUrl: '', notes: '',
    ingredientGroups: [{ name: '', ingredients: [{ amount: '1', unit: 'cup', name: 'flour' }, { amount: '2', unit: '', name: 'eggs' }] }],
    instructions: ['Mix.', 'Bake till it’s done.'], needsReview: [], ...extra,
});

const realFetch = globalThis.fetch;
let root;
let fake;
let output;
beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cookbook-'));
    writeFileSync(join(root, '.env.agent'), `\uFEFFAGENT_EMAIL='agent@example.com'\r\nAGENT_PASSWORD='${PASSWORD}'\r\n`);
    fake = fakeSupabase({ recipes: [toRow(recipe('chili')), toRow(recipe('pie', { photo: 'upload-old.jpg' }))], password: PASSWORD });
    fake.photos.set('upload-old.jpg', 'old');
    globalThis.fetch = fake.fetch;
    output = '';
});
afterEach(() => { globalThis.fetch = realFetch; rmSync(root, { recursive: true, force: true }); });

const run = (args, answer = 'yes') => main(args, {
    root, log: (line) => { output += `${line}\n`; },
    ask: answer === null ? null : async (question) => { output += question; return typeof answer === 'function' ? answer() : answer; },
});
function batch(content, photos = {}) {
    const path = join(root, 'batch.json');
    writeFileSync(path, JSON.stringify(content));
    for (const [name, bytes] of Object.entries(photos)) writeFileSync(join(root, name), bytes);
    return path;
}
const backups = () => (existsSync(join(root, 'imports/backups')) ? readdirSync(join(root, 'imports/backups')) : []);
const version = (id) => fake.find(id).updated_at;

test('Reading works without a login', async () => {
    rmSync(join(root, '.env.agent'));
    assert.equal(await run(['list', 'flour']), 0);
    assert.match(output, /chili \| chili \| Breads \| no photo[\s\S]*2 of 2 recipes/);
    assert.equal(await run(['show', 'chili']), 0);
    assert.equal(await run(['refresh']), 0);
    assert.equal(JSON.parse(readFileSync(join(root, 'imports/live.json'))).updatedAt.chili, version('chili'));
    assert.deepEqual(fake.writes(), []);
});

test('One yes adds, edits, and stores photos and categories', async () => {
    const path = batch({
        categories: { add: ['Drinks'], order: ['Drinks', 'Breads', 'Desserts'] },
        add: [recipe('lemonade', { category: 'Drinks' })],
        edit: [{ id: 'chili', updatedAt: version('chili'), set: { notes: 'Better tomorrow.', category: 'Desserts' } }],
        photos: { lemonade: 'new.jpg' },
    }, { 'new.jpg': JPEG });
    assert.equal(await run(['run', path]), 0);
    assert.match(output, /NEW RECIPES \(1\)\n {2}lemonade \| Drinks \| 2 ingredients, 2 steps, photo/);
    assert.match(output, /- Breads\n\s+\+ Desserts/);
    assert.match(output, /\+ Better tomorrow\./);
    assert.equal(fake.find('chili').notes, 'Better tomorrow.');
    assert.ok(fake.photos.has(fake.find('lemonade').photo));
    assert.deepEqual([...fake.categories].sort((a, b) => a.position - b.position).map(({ name }) => name), ['Drinks', 'Breads', 'Desserts']);
});

test('Kaylee edited after the last read: her recipe is skipped and the rest go ahead', async () => {
    const read = version('chili');
    fake.personEdits('chili', { notes: 'Kaylee’s note' });
    const path = batch({ add: [recipe('rolls')], edit: [{ id: 'chili', updatedAt: read, set: { notes: 'Agent note' } }] });
    assert.equal(await run(['run', path]), 0);
    assert.match(output, /SKIPPED[^\n]*\n {2}chili: someone changed it/);
    assert.equal(fake.find('chili').notes, 'Kaylee’s note');
    assert.ok(fake.find('rolls'));
});

test('Kaylee edits after the yes: still skipped, and nothing of hers is lost', async () => {
    const path = batch({ edit: [{ id: 'chili', updatedAt: version('chili'), set: { notes: 'Agent note' } }] });
    assert.equal(await run(['run', path], () => { fake.personEdits('chili', { title: 'Kaylee’s Chili' }); return 'yes'; }), 0);
    assert.match(output, /SKIPPED {2}chili \(someone changed it/);
    assert.equal(fake.find('chili').title, 'Kaylee’s Chili');
    assert.equal(fake.find('chili').notes, '');
});

test('Kaylee edits at the very moment of saving: the database refuses the agent', async () => {
    const path = batch({ edit: [{ id: 'chili', updatedAt: version('chili'), set: { notes: 'Agent note' } }] });
    fake.beforeWrite = () => fake.personEdits('chili', { notes: 'Kaylee’s note' });
    await run(['run', path]);
    assert.match(output, /0 saved, 1 skipped, 0 failed/);
    assert.equal(fake.find('chili').notes, 'Kaylee’s note');
});

test('Adding never replaces a recipe, even one added after the yes', async () => {
    const path = batch({ recipes: [recipe('chili', { notes: 'different' }), recipe('rolls')] });
    await run(['run', path], () => { fake.recipes.push({ ...toRow(recipe('rolls', { notes: 'hers' })), updated_at: 'now' }); return 'yes'; });
    assert.match(output, /chili: already in the cookbook, and different/);
    assert.match(output, /SKIPPED {2}rolls \(someone added it first\)/);
    assert.equal(fake.find('rolls').notes, 'hers');
    assert.equal(fake.find('chili').notes, '');
});

test('Every batch backs up before asking, and the backup can be imported', async () => {
    let backedUpFirst;
    await run(['run', batch({ add: [recipe('rolls')] })], () => { backedUpFirst = backups().length === 1; return 'yes'; });
    assert.ok(backedUpFirst);
    const text = readFileSync(join(root, 'imports/backups', backups()[0], 'recipes.json'), 'utf8');
    const imported = readImport([{ name: 'backup', text }], ['Breads', 'Desserts']);
    assert.deepEqual([imported.recipes.length, imported.problems], [2, []]);
});

test('Anything but yes changes nothing', async () => {
    assert.equal(await run(['run', batch({ add: [recipe('rolls')] })], 'y'), 2);
    assert.deepEqual(fake.writes(), []);
});

test('One bad recipe or photo stops the whole batch', async () => {
    const exif = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0, 4, 1, 2, 0xff, 0xda]);
    const bad = [
        [{ add: [recipe('rolls'), recipe('buns', { needsReview: ['smudged'] })] }, /buns: needs review/],
        [{ add: [recipe('rolls'), recipe('rolls')] }, /more than once/],
        [{ add: [recipe('rolls')], photos: { rolls: 'a.jpg' } }, /hidden details/],
        [{ add: [recipe('rolls')], photos: { roll: 'a.jpg' } }, /has a photo but no recipe/],
        [{ edit: [{ id: 'chili', set: { notes: 'x' } }] }, /needs the "updatedAt"/],
        [{ edit: [{ id: 'chili', updatedAt: version('chili'), set: { id: 'x' } }] }, /cannot change "id"/],
        [{ add: [recipe('rolls')], delete: ['chili'] }, /unknown part "delete"/],
        [{ add: [recipe('rolls')], categories: { rename: [{ from: 'Breads', to: 'Bread' }] } }, /batch of their own/],
    ];
    for (const [content, expected] of bad) {
        output = '';
        assert.equal(await run(['run', batch(content, { 'a.jpg': exif })]), 1);
        assert.match(output, expected);
    }
    await assert.rejects(run(['run', batch({ photos: { chili: '../outside.jpg' } })]), /must be in the batch's folder/);
    assert.deepEqual(fake.writes(), []);
    assert.equal(checkPhoto(JPEG), undefined);
});

test('A batch never deletes, even when it replaces a photo', async () => {
    const path = batch({ edit: [{ id: 'pie', updatedAt: version('pie'), set: {} }], photos: { pie: 'new.jpg' } }, { 'new.jpg': JPEG });
    await run(['run', path]);
    assert.match(output, /photo: replaced/);
    assert.notEqual(fake.find('pie').photo, 'upload-old.jpg');
    assert.equal(fake.photos.size, 2);
    assert.ok(!fake.log.some((line) => line.startsWith('DELETE')));
    output = '';
    await run(['run', path]); // the same batch again
    assert.match(output, /ALREADY DONE \(1\)[\s\S]*Nothing to change/);
});

test('A lost connection stops the batch, and running it again finishes the job', async () => {
    const path = batch({ add: [recipe('rolls'), recipe('buns'), recipe('cake')] });
    fake.offlineAfter = 1;
    await assert.rejects(run(['run', path])); // the final refresh is offline too
    assert.match(output, /SAVED {2}rolls\nFAILED {2}buns[\s\S]*1 more change\(s\) \(not tried/);
    fake.offlineAfter = Infinity;
    fake.offline = false;
    output = '';
    assert.equal(await run(['run', path]), 0);
    assert.match(output, /ALREADY DONE \(1\)\n {2}rolls/);
    assert.equal(fake.recipes.length, 5);
});

test('Renaming a category works on its own', async () => {
    await run(['run', batch({ categories: { rename: [{ from: 'Desserts', to: 'Sweets' }] } })]);
    assert.ok(fake.categories.some(({ name }) => name === 'Sweets'));
});

test('Without a terminal, only the code for the exact plan shown is accepted', async () => {
    const path = batch({ edit: [{ id: 'chili', updatedAt: version('chili'), set: { notes: 'new' } }], add: [recipe('rolls')] });
    assert.equal(await run(['run', path], null), 2);
    const code = output.match(/Approval code: (\w+)/)[1];
    fake.personEdits('chili', { notes: 'hers' });
    assert.equal(await run(['run', path, `--approve=${code}`], null), 2);
    assert.deepEqual(fake.writes(), []);
    const next = output.match(/New code: (\w+)/)[1];
    assert.equal(await run(['run', path, `--approve=${next}`], null), 0);
    assert.ok(fake.find('rolls'));
});

test('Deleting names one recipe, needs its own yes, and keeps a copy with the photo', async () => {
    assert.equal(await run(['delete', 'pie'], 'no'), 2);
    assert.ok(fake.find('pie'));
    assert.equal(await run(['delete', 'pie']), 0);
    assert.match(output, /DELETE pie \(pie\) and its photo/);
    assert.equal(fake.find('pie'), undefined);
    assert.equal(fake.photos.size, 0);
    assert.ok(fake.find('chili'));
    assert.ok(readdirSync(join(root, 'imports/backups', backups().at(-1))).includes('upload-old.jpg'));
    assert.equal(await run(['delete', 'chili', 'rolls']), 1); // one at a time
    assert.ok(fake.find('chili'));
});

test('A recipe changed after the delete question is kept', async () => {
    await assert.rejects(run(['delete', 'chili'], () => { fake.personEdits('chili', { notes: 'hers' }); return 'yes'; }));
    assert.equal(fake.find('chili').notes, 'hers');
});

test('The password never appears in anything printed or saved', async () => {
    const path = batch({ add: [recipe('rolls')] });
    await run(['run', path]);
    writeFileSync(join(root, '.env.agent'), "AGENT_EMAIL='agent@example.com'\nAGENT_PASSWORD='wrong-one'\n");
    const error = await run(['run', batch({ add: [recipe('buns')] })]).catch((problem) => problem);
    assert.match(error.message, /not right/);
    const saved = readdirSync(root, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name !== '.env.agent')
        .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'utf8')).join();
    for (const secret of [PASSWORD, 'wrong-one']) assert.ok(!`${output}${error.stack}${saved}${fake.log}`.includes(secret));
    assert.match(readFileSync(new URL('../.gitignore', import.meta.url), 'utf8'), /^\.env\.\*\r?$/m);
});

test('Without the database change, nothing is attempted', async () => {
    fake.recipes.forEach((row) => { delete row.updated_at; });
    await assert.rejects(run(['run', batch({ add: [recipe('rolls')] })]), /has not been applied/);
    assert.deepEqual(fake.writes(), []);
});
