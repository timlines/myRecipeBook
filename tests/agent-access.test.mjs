import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { toRow } from '../js/book.js';
import { readImport } from '../js/manage.js';
import * as supabase from '../js/supabase.js';
import { checkPhoto, signInAgent } from '../scripts/recipe-actions.mjs';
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
const version = (id) => fake.find(id).revision;

test('Reading works without a login', async () => {
    rmSync(join(root, '.env.agent'));
    assert.equal(await run(['list', 'flour']), 0);
    assert.match(output, /chili \| chili \| Breads \| no photo[\s\S]*2 of 2 recipes/);
    assert.equal(await run(['show', 'chili']), 0);
    assert.equal(await run(['refresh']), 0);
    assert.equal(JSON.parse(readFileSync(join(root, 'imports/live.json'))).revisions.chili, version('chili'));
    assert.deepEqual(fake.writes(), []);
});

test('One yes adds, edits, and stores photos and categories', async () => {
    const path = batch({
        categories: { add: ['Drinks'], order: ['Drinks', 'Breads', 'Desserts'] },
        add: [recipe('lemonade', { category: 'Drinks' })],
        edit: [{ id: 'chili', revision: version('chili'), set: { notes: 'Better tomorrow.', category: 'Desserts' } }],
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
    const path = batch({ add: [recipe('rolls')], edit: [{ id: 'chili', revision: read, set: { notes: 'Agent note' } }] });
    assert.equal(await run(['run', path]), 0);
    assert.match(output, /SKIPPED[^\n]*\n {2}chili: someone changed it/);
    assert.equal(fake.find('chili').notes, 'Kaylee’s note');
    assert.ok(fake.find('rolls'));
});

test('Kaylee edits after the yes: nothing runs, and the new plan needs its own yes', async () => {
    const path = batch({ add: [recipe('rolls')], edit: [{ id: 'chili', revision: version('chili'), set: { notes: 'Agent note' } }] });
    const answers = ['yes', 'no'];
    const answer = () => { if (answers.length === 2) fake.personEdits('chili', { title: 'Kaylee’s Chili' }); return answers.shift(); };
    assert.equal(await run(['run', path], answer), 2);
    assert.match(output, /changed while you were deciding[\s\S]*Kaylee’s Chili: someone changed it[\s\S]*Make these 1 change/);
    assert.deepEqual(fake.writes(), []);
    assert.equal(fake.find('chili').title, 'Kaylee’s Chili');
});

test('An unrelated edit does not hold up an approved batch', async () => {
    const path = batch({ add: [recipe('rolls')] });
    assert.equal(await run(['run', path], () => { fake.personEdits('chili', { notes: 'hers' }); return 'yes'; }), 0);
    assert.equal(output.match(/Make these/g).length, 1);
});

test('Kaylee edits at the very moment of saving: the database refuses the agent', async () => {
    const path = batch({ edit: [{ id: 'chili', revision: version('chili'), set: { notes: 'Agent note' } }] });
    fake.beforeWrite = () => fake.personEdits('chili', { notes: 'Kaylee’s note' });
    await run(['run', path]);
    assert.match(output, /0 saved, 1 skipped, 0 failed/);
    assert.equal(fake.find('chili').notes, 'Kaylee’s note');
});

test('Adding never replaces a recipe, even one added at the moment of saving', async () => {
    const path = batch({ recipes: [recipe('chili', { notes: 'different' }), recipe('rolls')] });
    fake.beforeWrite = () => fake.recipes.push({ ...toRow(recipe('rolls', { notes: 'hers' })), revision: 1, archived_at: null });
    await run(['run', path]);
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
        [{ edit: [{ id: 'chili', set: { notes: 'x' } }] }, /needs the "revision"/],
        [{ edit: [{ id: 'chili', revision: version('chili'), set: { id: 'x' } }] }, /cannot change "id"/],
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
    const path = batch({ edit: [{ id: 'pie', revision: version('pie'), set: {} }], photos: { pie: 'new.jpg' } }, { 'new.jpg': JPEG });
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
    const path = batch({ edit: [{ id: 'chili', revision: version('chili'), set: { notes: 'new' } }], add: [recipe('rolls')] });
    assert.equal(await run(['run', path], null), 2);
    const code = output.match(/Approval code: (\w+)/)[1];
    fake.personEdits('chili', { notes: 'hers' });
    assert.equal(await run(['run', path, `--approve=${code}`], null), 2);
    assert.deepEqual(fake.writes(), []);
    const next = output.match(/New code: (\w+)/)[1];
    assert.equal(await run(['run', path, `--approve=${next}`], null), 0);
    assert.ok(fake.find('rolls'));
});

test('Nothing can delete: no command, no function, and the database refuses', async () => {
    assert.equal(await run(['delete', 'chili']), 1); // there is no such command
    assert.equal(supabase.deletePhoto, undefined); // the website and agent have no way to delete a photo
    await signInAgent('agent@example.com', PASSWORD);
    await assert.rejects(supabase.writeRows('recipes?id=eq.chili', 'DELETE'), /permission denied/);
    assert.ok(fake.find('chili') && fake.photos.has('upload-old.jpg'));
});

test('Only the agent\'s own login is accepted, never an owner\'s or a person\'s', async () => {
    for (const login of [{ owner: true }, { agent: false }]) {
        fake = fakeSupabase({ recipes: [toRow(recipe('chili'))], password: PASSWORD, ...login });
        globalThis.fetch = fake.fetch;
        await assert.rejects(run(['run', batch({ add: [recipe('rolls')] })]), /agent's own login/);
        assert.deepEqual(fake.writes(), []);
    }
});

test('Photos are never lost or duplicated when a batch is cut off and run again', async () => {
    const path = batch({ add: [recipe('rolls'), recipe('buns')], photos: { rolls: 'a.jpg', buns: 'a.jpg' } }, { 'a.jpg': JPEG });
    fake.offlineAfter = 3; // rolls is saved, and the photo for buns is stored without its recipe
    await assert.rejects(run(['run', path]));
    assert.equal(fake.photos.size, 3);
    fake.offlineAfter = Infinity;
    fake.offline = false;
    await run(['run', path]);
    assert.equal(fake.photos.size, 3); // the old photo, rolls and buns
    for (const id of ['rolls', 'buns']) assert.ok(fake.photos.has(fake.find(id).photo));
});

test('A photo left unused by a last-second conflict is named, not hidden', async () => {
    const path = batch({ edit: [{ id: 'chili', revision: version('chili') }], photos: { chili: 'a.jpg' } }, { 'a.jpg': JPEG });
    fake.beforeWrite = () => fake.personEdits('chili', { notes: 'hers' });
    await run(['run', path]);
    assert.match(output, /SKIPPED {2}chili \(someone changed it since it was last read; its photo upload-\w+\.jpg was stored but is not used\)/);
    assert.equal(fake.find('chili').notes, 'hers');
});

test('A hundred recipes take one yes', async () => {
    const many = Array.from({ length: 100 }, (_, index) => recipe(`loaf-${index}`));
    assert.equal(await run(['run', batch({ add: many })]), 0);
    assert.equal(output.match(/Make these/g).length, 1);
    assert.equal(fake.recipes.length, 102);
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
    fake.recipes.forEach((row) => { delete row.revision; });
    await assert.rejects(run(['run', batch({ add: [recipe('rolls')] })]), /has not been applied/);
    assert.deepEqual(fake.writes(), []);
});

test('The agent archives and restores with one yes, and a stale revision is skipped', async () => {
    const pie = version('pie');
    fake.personEdits('chili', { notes: 'Kaylee’s note' }); // chili moved on after the agent read it
    assert.equal(await run(['run', batch({ archive: [{ id: 'pie', revision: pie }, { id: 'chili', revision: 1 }] })]), 0);
    assert.ok(fake.find('pie').archived_at);
    assert.ok(!fake.find('chili').archived_at);
    assert.match(output, /chili: someone changed it since it was last read/);
    // Signed in, the agent sees the archived recipe and can bring it back.
    output = '';
    assert.equal(await run(['run', batch({ restore: [{ id: 'pie', revision: version('pie') }] })]), 0);
    assert.ok(!fake.find('pie').archived_at);
    assert.match(output, /RESTORED \(1\)/);
    assert.equal(fake.find('pie').photo, 'upload-old.jpg'); // archiving and restoring keep the photo
});

test('A new recipe cannot reuse an archived recipe\'s id', async () => {
    await run(['run', batch({ archive: [{ id: 'chili', revision: version('chili') }] })]);
    output = '';
    await run(['run', batch({ add: [recipe('chili', { notes: 'new' })] })]);
    assert.match(output, /an archived recipe has this id/);
    assert.equal(fake.find('chili').notes, '');
});

// Codex round 4 HIGH-01: a real login check for the rollout, before and after the history migration.
test('check-login before the history migration: right login passes, wrong password and owner logins fail', async () => {
    const useFake = (options) => { fake = fakeSupabase({ password: PASSWORD, history: false, ...options }); globalThis.fetch = fake.fetch; };
    useFake({ owner: false });
    assert.equal(await run(['check-login']), 0);
    assert.match(output, /login works.*not an owner.*check again after M1/);
    assert.ok(fake.log.some((line) => line.includes('/auth/v1/token')), 'it really signs in');
    assert.ok(!fake.log.some((line) => line.includes('/rest/v1/recipes')), 'it reads nothing that needs the new columns');
    assert.ok(fake.log.at(-1).includes('/auth/v1/logout'), 'it signs out again');

    useFake({ owner: false });
    writeFileSync(join(root, '.env.agent'), `AGENT_EMAIL='agent@example.com'\nAGENT_PASSWORD='wrong'\n`);
    await assert.rejects(run(['check-login']));
    writeFileSync(join(root, '.env.agent'), `AGENT_EMAIL='agent@example.com'\nAGENT_PASSWORD='${PASSWORD}'\n`);

    useFake({ owner: true });
    await assert.rejects(run(['check-login']), /owner's account/);
    useFake({});
    fake.notEditor = true;
    await assert.rejects(run(['check-login']), /cannot edit the cookbook/);
    assert.equal(fake.writes().length, 0);
});

test('check-login after the history migration: only the marked agent, never an owner', async () => {
    output = '';
    assert.equal(await run(['check-login']), 0);
    assert.match(output, /marked as the agent/);
    for (const options of [{ agent: false }, { agent: true, owner: true }]) {
        fake = fakeSupabase({ password: PASSWORD, ...options });
        globalThis.fetch = fake.fetch;
        await assert.rejects(run(['check-login']), /not marked as the agent, or it is an owner/);
    }
});

test('The agent lists suggestions and accepts or declines them with one yes; an older one needs a deliberate yes', async () => {
    const chili = version('chili');
    // Jess suggests two changes (as a family member would in the app).
    fake.me = { person: 'jess', owner: false, name: 'Jess' };
    const suggest = (notes) => fake.fetch('https://x.supabase.co/rest/v1/rpc/suggest_change', { method: 'POST', headers: { Authorization: 'Bearer token' },
        body: JSON.stringify({ id: 'chili', expected_revision: chili, recipe: toRow(recipe('chili', { notes })), note: 'from Jess' }) });
    await suggest('Add cumin.');
    await suggest('Add beans.');
    fake.me = { person: 'kaylee', owner: true, name: 'Kaylee (agent)' };
    assert.equal(await run(['suggestions']), 0);
    assert.match(output, /#1 \| chili \(revision 1\) \| from Jess \| changes notes \| "from Jess"/);
    assert.match(output, /2 open suggestion\(s\)/);

    // Accept #1 and decline #2 in one batch: preview first, nothing before the yes.
    output = '';
    assert.equal(await run(['run', batch({ accept: [{ suggestion: 1, revision: chili }], decline: [{ suggestion: 2, note: 'One at a time' }] })], 'no'), 2);
    assert.match(output, /ACCEPT SUGGESTIONS \(the recipe changes\) \(1\)[\s\S]*\+ Add cumin\./);
    assert.match(output, /DECLINE SUGGESTIONS \(1\)\n  #2 chili, from Jess: One at a time/);
    assert.equal(fake.suggestions.filter((s) => s.status === 'open').length, 2);
    output = '';
    assert.equal(await run(['run', batch({ accept: [{ suggestion: 1, revision: chili }], decline: [{ suggestion: 2, note: 'One at a time' }] })]), 0);
    assert.equal(fake.find('chili').notes, 'Add cumin.');
    assert.deepEqual(fake.suggestions.map((s) => [s.id, s.status]).sort(), [[1, 'accepted'], [2, 'declined']]);

    // A suggestion made before the recipe changed is skipped, unless overNewerChanges says so on purpose.
    fake.me = { person: 'jess', owner: false, name: 'Jess' };
    await fake.fetch('https://x.supabase.co/rest/v1/rpc/suggest_change', { method: 'POST', headers: { Authorization: 'Bearer token' },
        body: JSON.stringify({ id: 'chili', expected_revision: version('chili'), recipe: toRow(recipe('chili', { notes: 'Old idea.' })) }) });
    fake.me = { person: 'kaylee', owner: true, name: 'Kaylee (agent)' };
    fake.personEdits('chili', { notes: 'Kaylee’s newest' });
    output = '';
    assert.equal(await run(['run', batch({ accept: [{ suggestion: 3, revision: version('chili') }] })]), 0);
    assert.match(output, /older than the recipe; accepting would replace newer changes/);
    assert.equal(fake.find('chili').notes, 'Kaylee’s newest');
    output = '';
    assert.equal(await run(['run', batch({ accept: [{ suggestion: 3, revision: version('chili'), overNewerChanges: true }] })]), 0);
    assert.match(output, /replaces newer changes/);
    assert.equal(fake.find('chili').notes, 'Old idea.');
    // Already decided: skipped, nothing happens.
    output = '';
    assert.equal(await run(['run', batch({ decline: [{ suggestion: 1 }] })]), 0);
    assert.match(output, /suggestion 1: not open/);
});

test('The agent can send a suggestion; nothing changes until the steward accepts', async () => {
    fake.me = { person: 'cody', owner: false, name: 'Cody (agent)' };
    assert.equal(await run(['run', batch({ suggest: [{ id: 'chili', revision: version('chili'), set: { notes: 'Try it with cornbread.' }, note: 'Cody asked me to' }] })]), 0);
    assert.match(output, /SUGGESTIONS TO SEND \(nothing changes until the steward accepts\) \(1\)[\s\S]*\+ Try it with cornbread\.[\s\S]*note: Cody asked me to/);
    assert.equal(fake.find('chili').notes, '');
    assert.deepEqual(fake.suggestions.map((s) => [s.author_name, s.proposed.notes, s.status]), [['Cody (agent)', 'Try it with cornbread.', 'open']]);
    // A suggestion that changes nothing is a problem, and nothing is sent.
    output = '';
    assert.equal(await run(['run', batch({ suggest: [{ id: 'chili', revision: version('chili'), set: { notes: '' } }] })]), 1);
    assert.match(output, /the suggestion changes nothing/);
    // Withdrawing its own suggestion.
    output = '';
    assert.equal(await run(['run', batch({ withdraw: [{ suggestion: 1 }] })]), 0);
    assert.equal(fake.suggestions[0].status, 'withdrawn');
});

test('The agent suggests a photo (kept private) and accepts a photo suggestion in three steps, with one yes each', async () => {
    fake.me = { person: 'cody', owner: false, name: 'Cody (agent)' };
    const publicBefore = fake.photos.size;
    assert.equal(await run(['run', batch({ suggest: [{ id: 'chili', revision: version('chili') }], photos: { chili: 'real.jpg' } }, { 'real.jpg': JPEG })]), 0);
    assert.match(output, /SUGGESTIONS TO SEND[\s\S]*photo: a new photo, kept private until accepted/);
    const [s] = fake.suggestions;
    assert.ok(s.photo && fake.suggestedPhotos.has(s.photo), 'uploaded to the private bucket');
    assert.equal(fake.photos.size, publicBefore, 'nothing public');
    assert.equal(fake.find('chili').photo, '');
    // As the owner's agent: accept publishes the photo, then the recipe points at it.
    fake.me = { person: 'kaylee', owner: true, name: 'Kaylee (agent)' };
    output = '';
    const code = await run(['run', batch({ accept: [{ suggestion: s.id, revision: version('chili') }] })]);
    assert.equal(code, 0, output);
    assert.match(output, /photo: the suggested photo is published/);
    assert.equal(fake.find('chili').photo, s.publish_name);
    assert.ok(fake.photos.has(s.publish_name));
    assert.equal(s.status, 'accepted');
});

test('The agent lists photos and prepares a removal, but can never approve or carry one out', async () => {
    fake.me = { person: 'kaylee', owner: true, name: 'Kaylee (agent)' };
    fake.meIsAgent = true;
    fake.photos.set('upload-stray.jpg', 'x');
    output = '';
    assert.equal(await run(['photos']), 0);
    assert.match(output, /recipe-photos\/upload-stray\.jpg \| unused \| Not used anywhere/);
    const path = join(root, 'removal.json');
    writeFileSync(path, JSON.stringify({ kind: 'cleanup', reason: 'a stray test photo', photos: [{ bucket_id: 'recipe-photos', name: 'upload-stray.jpg' }] }));
    output = '';
    assert.equal(await run(['prepare-removal', path]), 0);
    assert.match(output, /PHOTO REMOVAL TO PREPARE \(cleanup\): a stray test photo[\s\S]*Nothing is removed now/);
    assert.match(output, /Prepared removal #\d+/);
    const [removal] = fake.photo_removals;
    assert.equal(removal.status, 'prepared');
    assert.ok(fake.photos.has('upload-stray.jpg'), 'nothing removed');
    // Even asking the database directly, the agent cannot approve it.
    const answer = await fake.fetch('https://example.supabase.co/rest/v1/rpc/approve_photo_removal', {
        method: 'POST', headers: { Authorization: 'Bearer token' }, body: JSON.stringify({ removal_id: removal.id, photo_count: 1 }) });
    assert.equal((await answer.json()).hint, 'owner_must_approve');
    assert.equal(removal.status, 'prepared');
    fake.meIsAgent = false;
});
