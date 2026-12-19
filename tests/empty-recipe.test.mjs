// Submits a completely empty recipe in a real browser, because only a browser shows whether
// its built-in validation gets in the way of ours. Skipped when Chrome is not installed.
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

// Starts scrolled well above the form, taps Save, then reports what a person would see.
const PAGE = `<!DOCTYPE html><meta name="viewport" content="width=device-width">
<link rel="stylesheet" href="/css/styles.css"><div style="height:3000px"></div><script type="module">
const report = (result) => fetch('/result', { method: 'POST', body: JSON.stringify(result) });
try {
    const { recipeForm } = await import('/js/editor.js');
    const form = recipeForm({ categories: ['Breads'], recipes: [] });
    document.body.append(form);
    [...form.querySelectorAll('button')].find((button) => button.textContent === 'Save recipe').click();
    await new Promise((resolve) => setTimeout(resolve, 300));
    const first = form.querySelector('input').getBoundingClientRect();
    await report({
        problems: [...form.querySelectorAll('.field-problem')].map((node) => node.textContent),
        highlighted: form.querySelectorAll('[aria-invalid="true"]').length,
        firstFocused: document.activeElement === form.querySelector('input'),
        firstVisible: first.top >= 0 && first.bottom <= innerHeight,
    });
} catch (error) { report({ error: String(error) }); }
</script>`;

test('An empty recipe highlights every required field', { skip: !chrome && 'Chrome not found', timeout: 30000 }, async () => {
    const types = { '.js': 'text/javascript', '.css': 'text/css' };
    const server = createServer(async (request, response) => {
        if (request.url === '/') return response.setHeader('Content-Type', 'text/html').end(PAGE);
        if (request.url === '/result') {
            const chunks = await request.toArray();
            response.end();
            return server.emit('result', JSON.parse(Buffer.concat(chunks)));
        }
        try {
            const file = await readFile(join(root, request.url));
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
        const [result] = await once(server, 'result', { signal: AbortSignal.timeout(20000) });
        assert.deepEqual(result, {
            problems: ['Enter a recipe name.', 'Choose a category.', 'Add at least one ingredient.', 'Add at least one step.'],
            highlighted: 4, firstFocused: true, firstVisible: true,
        });
    } finally {
        const closed = once(browser, 'exit');
        browser.kill();
        await closed;
        server.closeAllConnections();
        server.close();
        try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* a leftover temp folder is harmless */ }
    }
});
