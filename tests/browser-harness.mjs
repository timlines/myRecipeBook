// Runs a test page in headless Chrome and returns what the page reports. Shared by the browser tests.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
export const chrome = [
    process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
].find((path) => path && existsSync(path));

// The page calls report(result) once. Files of the project are served as they are.
export async function runPage(page, { width = 500, timeout = 30000, files = {} } = {}) {
    const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
    const server = createServer(async (request, response) => {
        const path = request.url.split('?')[0];
        if (path === '/') return response.setHeader('Content-Type', 'text/html').end(page);
        if (path === '/result') {
            const chunks = await request.toArray();
            response.end();
            return server.emit('result', JSON.parse(Buffer.concat(chunks)));
        }
        if (files[path]) return response.setHeader('Content-Type', 'application/json').end(files[path]);
        try {
            const file = await readFile(join(root, path));
            response.setHeader('Content-Type', types[extname(path)] ?? 'application/octet-stream').end(file);
        } catch { response.writeHead(404).end(); }
    }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const profile = mkdtempSync(join(tmpdir(), 'recipes-test-'));
    const browser = spawn(chrome, [
        '--headless=new', `--window-size=${width},844`, '--no-first-run', `--user-data-dir=${profile}`,
        ...(process.getuid?.() === 0 ? ['--no-sandbox'] : []), `http://127.0.0.1:${server.address().port}/`,
    ], { stdio: 'ignore' });
    try {
        const [result] = await once(server, 'result', { signal: AbortSignal.timeout(timeout) });
        return result;
    } finally {
        const closed = once(browser, 'exit');
        browser.kill();
        await closed;
        server.closeAllConnections();
        server.close();
        try { rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* harmless */ }
    }
}

// Common start for a page: the stand-in Supabase, a signed-in editor, and helpers.
export const SETUP = `
const report = (result) => fetch('/result', { method: 'POST', body: JSON.stringify(result) });
const pause = (ms = 300) => new Promise((resolve) => setTimeout(resolve, ms));
const { fakeSupabase } = await import('/tests/fake-supabase.mjs');
const row = (id, extra = {}) => ({ id, title: id, chef: '', category: 'Breads', yield: '', photo: '', source_url: '', notes: '',
    ingredient_groups: [{ name: '', ingredients: [{ amount: '1', unit: 'cup', name: 'flour' }] }], instructions: ['Bake.'], ...extra });
const pageFetch = window.fetch.bind(window);
let fake;
const useFake = (made) => { fake = made; };
window.fetch = (address, options) => (String(address).includes('supabase.co') ? fake.fetch(address, options) : pageFetch(address, options));
localStorage.clear();
localStorage.setItem('recipes-session', JSON.stringify({ accessToken: 'token', refreshToken: 'r', expiresAt: Date.now() + 3600000 }));
window.confirm = () => true;
const notesOf = (form) => [...form.querySelectorAll('.field')].find((field) => field.textContent.startsWith('Notes')).querySelector('textarea');
const type = (box, text) => { box.value = text; box.dispatchEvent(new Event('input', { bubbles: true })); };
const buttonIn = (node, text) => [...node.querySelectorAll('button, summary')].find((item) => item.textContent === text);
const problems = (form) => [...form.querySelectorAll('.problem')].map((node) => node.textContent).join(' ');
`;
