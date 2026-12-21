// The editor in a real browser, against the stand-in Supabase: an old draft after someone else saved,
// starting again from the latest version, a device that cannot keep drafts, and archive and restore.
// Skipped when Chrome is not installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const chrome = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
].find((path) => path && existsSync(path));

const PAGE = `<!DOCTYPE html><meta name="viewport" content="width=device-width"><script type="module">
const report = (result) => fetch('/result', { method: 'POST', body: JSON.stringify(result) });
const pause = (ms = 300) => new Promise((resolve) => setTimeout(resolve, ms));
try {
    const { fakeSupabase } = await import('/tests/fake-supabase.mjs');
    const row = (id) => ({ id, title: id, chef: '', category: 'Breads', yield: '', photo: 'upload-old.jpg', source_url: '', notes: '',
        ingredient_groups: [{ name: '', ingredients: [{ amount: '1', unit: 'cup', name: 'flour' }] }], instructions: ['Bake.'] });
    const fake = fakeSupabase({ recipes: [row('pie')] });
    const pageFetch = window.fetch.bind(window);
    window.fetch = (address, options) => (String(address).includes('supabase.co') ? fake.fetch(address, options) : pageFetch(address, options));
    localStorage.clear();
    localStorage.setItem('recipes-session', JSON.stringify({ accessToken: 'token', refreshToken: 'r', expiresAt: Date.now() + 3600000 }));
    window.confirm = () => true;
    const { forgetBook, loadBook } = await import('/js/book.js');
    const { recipeForm } = await import('/js/editor.js');
    const { archivePage } = await import('/js/archive.js');
    const notesOf = (form) => [...form.querySelectorAll('.field')].find((field) => field.textContent.startsWith('Notes')).querySelector('textarea');
    const buttonIn = (node, text) => [...node.querySelectorAll('button, summary')].find((item) => item.textContent === text);
    const problems = (form) => [...form.querySelectorAll('.problem')].map((node) => node.textContent).join(' ');
    const result = {};

    // 22, 23: a draft is started, someone else saves, the phone reloads the page.
    let book = await loadBook();
    let form = recipeForm(book, book.recipes[0]);
    document.body.append(form);
    notesOf(form).value = 'my draft';
    notesOf(form).dispatchEvent(new Event('input', { bubbles: true }));
    fake.personEdits('pie', { notes: 'Kaylee' });
    form.remove(); forgetBook(); book = await loadBook();
    form = recipeForm(book, book.recipes[0]);
    document.body.append(form);
    result.bannerOnReload = !form.querySelector('.notice').hidden;
    result.draftKept = notesOf(form).value;
    buttonIn(form, 'Save recipe').click();
    await pause();
    result.saveMessage = problems(form);
    result.savedNotes = fake.find('pie').notes;
    result.draftAfterRefusal = notesOf(form).value;
    result.neverSaysReload = !/reload/i.test(form.textContent);
    result.latestShown = form.querySelector('.notice details .latest') !== null;

    // Starting again from the latest version replaces the draft with what is saved now.
    buttonIn(form, 'Start again from the latest version').click();
    await pause();
    const fresh = document.querySelector('form');
    result.afterRestart = notesOf(fresh).value;
    result.bannerAfterRestart = !fresh.querySelector('.notice').hidden;
    notesOf(fresh).value = 'on top of Kaylee';
    buttonIn(fresh, 'Save recipe').click();
    await pause();
    result.savedAfterRestart = fake.find('pie').notes;
    fresh.remove();

    // 28: a device that cannot keep a draft says so.
    forgetBook(); book = await loadBook();
    const realSet = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) { if (key.startsWith('recipes-draft')) throw new Error('full'); return realSet.call(this, key, value); };
    form = recipeForm(book, book.recipes[0]);
    document.body.append(form);
    notesOf(form).dispatchEvent(new Event('input', { bubbles: true }));
    result.storageWarning = /cannot keep a draft/.test(form.textContent);
    Storage.prototype.setItem = realSet;

    // 29, 30: "Delete recipe" is gone; archiving hides the recipe, the Archive page restores it.
    result.hasDelete = /Delete recipe/.test(form.textContent);
    buttonIn(form, 'Archive recipe').click();
    await pause();
    result.archived = Boolean(fake.find('pie').archived_at);
    form.remove(); forgetBook(); book = await loadBook();
    result.inBookAfterArchive = book.recipes.length;
    const page = archivePage(book, async () => {});
    document.body.append(page);
    result.archiveList = page.querySelector('li')?.textContent ?? '';
    buttonIn(page, 'Restore').click();
    await pause();
    result.restored = !fake.find('pie').archived_at;
    result.photoKept = fake.find('pie').photo;
    result.deletes = fake.log.filter((line) => line.startsWith('DELETE')).length;
    await report(result);
} catch (error) { report({ error: String(error.stack ?? error) }); }
</script>`;

test('Editor: old drafts, starting again, storage warnings, archive and restore', { skip: !chrome && 'Chrome not found', timeout: 40000 }, async () => {
    const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css' };
    const server = createServer(async (request, response) => {
        if (request.url === '/') return response.setHeader('Content-Type', 'text/html').end(PAGE);
        if (request.url === '/result') {
            const chunks = await request.toArray();
            response.end();
            return server.emit('result', JSON.parse(Buffer.concat(chunks)));
        }
        try {
            const file = await readFile(join(root, request.url.split('?')[0]));
            response.setHeader('Content-Type', types[extname(request.url)] ?? 'application/octet-stream').end(file);
        } catch { response.writeHead(404).end(); }
    }).listen(0, '127.0.0.1');
    await once(server, 'listening');

    const profile = mkdtempSync(join(tmpdir(), 'recipes-test-'));
    const browser = spawn(chrome, [
        '--headless=new', '--window-size=500,844', '--no-first-run', `--user-data-dir=${profile}`,
        ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), `http://127.0.0.1:${server.address().port}/`,
    ], { stdio: 'ignore' });
    try {
        const [result] = await once(server, 'result', { signal: AbortSignal.timeout(30000) });
        assert.equal(result.error, undefined, result.error);
        assert.equal(result.bannerOnReload, true, 'the old draft is flagged when the page reloads');
        assert.equal(result.draftKept, 'my draft');
        assert.match(result.saveMessage, /Someone else changed this recipe/);
        assert.equal(result.savedNotes, 'Kaylee', 'the newer save is never replaced');
        assert.equal(result.draftAfterRefusal, 'my draft', 'the draft is still there after the refusal');
        assert.equal(result.neverSaysReload, true);
        assert.equal(result.latestShown, true);
        assert.equal(result.afterRestart, 'Kaylee');
        assert.equal(result.bannerAfterRestart, false);
        assert.equal(result.savedAfterRestart, 'on top of Kaylee');
        assert.equal(result.storageWarning, true);
        assert.equal(result.hasDelete, false);
        assert.equal(result.archived, true);
        assert.equal(result.inBookAfterArchive, 0);
        assert.match(result.archiveList, /^pie \(archived /);
        assert.equal(result.restored, true);
        assert.equal(result.photoKept, 'upload-old.jpg');
        assert.equal(result.deletes, 0);
    } finally {
        const closed = once(browser, 'exit');
        browser.kill();
        await closed;
        server.closeAllConnections();
        server.close();
        try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* harmless */ }
    }
});
