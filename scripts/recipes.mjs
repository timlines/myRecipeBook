// Works with the live cookbook in Supabase, without the website.
//   node scripts/recipes.mjs list [words]       list recipes, or find some
//   node scripts/recipes.mjs show <id>          print one recipe
//   node scripts/recipes.mjs refresh            save the live cookbook to imports/live.json
//   node scripts/recipes.mjs run <batch.json>   back up, show every change, ask once, then make them
//   node scripts/recipes.mjs delete <id>        back up, then delete one recipe after its own yes
// Batches are described in docs/agent-access.md. Changes need the agent's login in .env.agent.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, isAbsolute } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { findRecipes } from '../js/search.js';
import { signIn, signOut } from '../js/supabase.js';
import { applyPlan, deleteOne, describePlan, fetchPhoto, ownPhoto, planBatch, readCookbook } from './recipe-actions.mjs';

const toJson = (value) => `${JSON.stringify(value, null, 2)}\n`;

function readJson(path) {
    try {
        return JSON.parse(readFileSync(path, 'utf8'));
    } catch (error) {
        throw new Error(`Could not read ${basename(path)}: ${error.code === 'ENOENT' ? 'file not found' : 'not valid JSON'}.`);
    }
}

// Photos are listed in the batch as { "recipe-id": "file.jpg" }, beside the batch file or in a folder under it.
function readPhotos(batch, batchPath) {
    const folder = dirname(batchPath);
    return new Map(Object.entries(batch.photos ?? {}).map(([id, file]) => {
        const path = resolve(folder, file);
        const inside = relative(folder, path);
        if (inside.startsWith('..') || isAbsolute(inside)) throw new Error(`${file}: photos must be in the batch's folder.`);
        if (!existsSync(path)) throw new Error(`${file}: photo not found.`);
        return [id, new Uint8Array(readFileSync(path))];
    }));
}

async function askInTerminal(question) {
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    try { return await terminal.question(question); } finally { terminal.close(); }
}

// Returns the exit code. The options exist so tests can run it without a terminal.
export async function main(args, { root, log = console.log, ask = process.stdin.isTTY ? askInTerminal : null }) {
    const approval = args.find((argument) => argument.startsWith('--approve='))?.slice('--approve='.length);
    const [command, ...rest] = args.filter((argument) => !argument.startsWith('--'));
    const imports = join(root, 'imports');

    async function login() {
        const path = join(root, '.env.agent');
        if (!existsSync(path)) throw new Error('The agent login file .env.agent is missing.');
        const { AGENT_EMAIL, AGENT_PASSWORD } = parseEnv(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
        if (!AGENT_EMAIL || !AGENT_PASSWORD) throw new Error('.env.agent needs AGENT_EMAIL and AGENT_PASSWORD.');
        await signIn(AGENT_EMAIL, AGENT_PASSWORD);
    }
    function saveLive(book) {
        mkdirSync(imports, { recursive: true });
        writeFileSync(join(imports, 'live.json'), toJson(book));
    }
    // A backup is also a valid import file for the app's Manage page.
    function backUp(book, photos = []) {
        const folder = join(imports, 'backups', new Date().toISOString().replace(/[:.]/g, '-'));
        mkdirSync(folder, { recursive: true });
        const path = join(folder, 'recipes.json');
        writeFileSync(path, toJson(book));
        for (const [name, bytes] of photos) writeFileSync(join(folder, name), bytes);
        if (readJson(path).recipes.length !== book.recipes.length) throw new Error('The backup did not save properly, so nothing was changed.');
        log(`Backed up ${book.recipes.length} recipes to ${relative(root, path)}`);
    }
    // One yes for exactly what was shown. Without a terminal, the code from that same plan is needed.
    async function approved(code, question) {
        if (approval) {
            if (approval === code) return true;
            log(`\nThat approval was for something else. The cookbook or the batch has changed since. New code: ${code}`);
            return false;
        }
        if (!ask) { log(`\nNothing was changed. Approval code: ${code}`); return false; }
        if ((await ask(`\n${question} Type yes: `)).trim().toLowerCase() === 'yes') return true;
        log('Nothing was changed.');
        return false;
    }

    if (command === 'list') {
        const { recipes } = await readCookbook();
        const found = findRecipes(recipes, { text: rest.join(' ') });
        found.forEach((recipe) => log(`${recipe.id} | ${recipe.title} | ${recipe.category}${recipe.photo ? '' : ' | no photo'}`));
        log(`${found.length} of ${recipes.length} recipes`);
        return 0;
    }
    if (command === 'show' && rest[0]) {
        const book = await readCookbook();
        const recipe = book.recipes.find(({ id }) => id === rest[0]);
        if (!recipe) throw new Error(`There is no recipe called ${rest[0]}.`);
        log(toJson({ updatedAt: book.updatedAt[recipe.id], ...recipe }));
        return 0;
    }
    if (command === 'refresh') {
        const book = await readCookbook();
        saveLive(book);
        log(`Saved ${book.recipes.length} recipes to imports/live.json`);
        return 0;
    }
    if (command === 'run' && rest[0]) {
        const batchPath = resolve(rest[0]);
        const batch = readJson(batchPath);
        const photos = readPhotos(batch, batchPath);
        const book = await readCookbook();
        backUp(book);
        const plan = planBatch(batch, book, photos);
        log(`\n${describePlan(plan)}`);
        if (plan.problems.length) { log('\nNothing was changed. Fix the problems above first.'); return 1; }
        if (!plan.count) { log('\nNothing to change.'); saveLive(book); return 0; }
        if (!await approved(plan.code, `Make these ${plan.count} change(s)?`)) return 2;

        await login();
        let results;
        try {
            results = await applyPlan(plan, photos, ({ title, result, reason }) => log(`${result.toUpperCase()}  ${title}${reason ? ` (${reason})` : ''}`));
        } finally {
            await signOut();
        }
        const count = (kind) => results.filter(({ result }) => result === kind).length;
        writeFileSync(join(dirname(batchPath), `${basename(batchPath, '.json')}.result.json`),
            toJson({ finished: new Date().toISOString(), results, skippedBefore: plan.skipped, alreadyDone: plan.done }));
        log(`\n${count('saved')} saved, ${count('skipped') + plan.skipped.length} skipped, ${count('failed')} failed.`);
        saveLive(await readCookbook());
        return count('failed') ? 1 : 0;
    }
    if (command === 'delete' && rest.length === 1) {
        const book = await readCookbook();
        const recipe = book.recipes.find(({ id }) => id === rest[0]);
        if (!recipe) throw new Error(`There is no recipe called ${rest[0]}.`);
        const updatedAt = book.updatedAt[recipe.id];
        const photo = ownPhoto(recipe, book);
        backUp(book, photo ? [[photo, await fetchPhoto(photo)]] : []);
        log(`\nDELETE ${recipe.title} (${recipe.id})${photo ? ' and its photo' : ''}`);
        const code = `delete-${recipe.id}-${updatedAt.replace(/\D/g, '')}`;
        if (!await approved(code, `Delete ${recipe.title} from the live cookbook?`)) return 2;
        await login();
        let photoGone;
        try { photoGone = await deleteOne(recipe.id, updatedAt, photo); } finally { await signOut(); }
        log(`Deleted ${recipe.title}.${photoGone ? '' : ` Its photo file ${photo} could not be removed from storage.`}`);
        saveLive(await readCookbook());
        return 0;
    }
    log('Use: list [words] | show <id> | refresh | run <batch.json> | delete <id>');
    return 1;
}

if (basename(process.argv[1] ?? '') === 'recipes.mjs') { // not when a test imports this file
    main(process.argv.slice(2), { root: fileURLToPath(new URL('../', import.meta.url)) })
        .then((code) => { process.exitCode = code; })
        .catch((error) => { console.error(error.message); process.exitCode = 1; });
}
