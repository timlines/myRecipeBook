// Works with the live cookbook in Supabase, without the website.
//   node scripts/recipes.mjs list [words]       list recipes, or find some
//   node scripts/recipes.mjs show <id>          print one recipe
//   node scripts/recipes.mjs refresh            save the live cookbook to imports/live.json
//   node scripts/recipes.mjs run <batch.json>   back up, show every change, ask once, then make them
//   node scripts/recipes.mjs photos             every photo, what uses it, and which are not needed (owner's agent)
//   node scripts/recipes.mjs prepare-removal <removal.json>
//                                               prepare a photo removal for an owner to approve in the app;
//                                               the agent can never approve or carry one out itself
//   node scripts/recipes.mjs check-login        check the agent's login in .env.agent; changes nothing
//                                               (works before and after the history migration)
// Batches are described in docs/agent-access.md. Changes need the agent's login in .env.agent.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, isAbsolute } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { findRecipes } from '../js/search.js';
import { callFunction, signOut } from '../js/supabase.js';
import { usedBy } from '../js/photos-words.js';
import { createHash } from 'node:crypto';
import { applyPlan, checkAgentLogin, describePlan, planBatch, readCookbook, signInAgent, suggestionChanges } from './recipe-actions.mjs';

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

    function agentLogin() {
        const path = join(root, '.env.agent');
        if (!existsSync(path)) throw new Error('The agent login file .env.agent is missing.');
        const { AGENT_EMAIL, AGENT_PASSWORD } = parseEnv(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
        if (!AGENT_EMAIL || !AGENT_PASSWORD) throw new Error('.env.agent needs AGENT_EMAIL and AGENT_PASSWORD.');
        return [AGENT_EMAIL, AGENT_PASSWORD];
    }
    async function login() {
        await signInAgent(...agentLogin());
    }
    function saveLive(book) {
        mkdirSync(imports, { recursive: true });
        writeFileSync(join(imports, 'live.json'), toJson(book));
    }
    // A backup is also a valid import file for the app's Manage page.
    function backUp(book) {
        const folder = join(imports, 'backups', new Date().toISOString().replace(/[:.]/g, '-'));
        mkdirSync(folder, { recursive: true });
        const path = join(folder, 'recipes.json');
        writeFileSync(path, toJson(book));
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
        log(toJson({ revision: book.revisions[recipe.id], ...recipe }));
        return 0;
    }
    if (command === 'suggestions') {
        await login(); // suggestions are for signed-in editors only
        try {
            const book = await readCookbook();
            const byId = new Map([...book.recipes, ...book.archived].map((recipe) => [recipe.id, recipe]));
            for (const item of book.suggestions) {
                const recipe = byId.get(item.recipe_id);
                const { changed } = suggestionChanges(item, recipe);
                const older = book.revisions[item.recipe_id] !== item.base_revision ? ' | OLDER than the recipe' : '';
                log(`#${item.id} | ${recipe?.title ?? item.recipe_id} (revision ${book.revisions[item.recipe_id]}) | from ${item.author_name} | changes ${changed.join(', ') || 'nothing now'}${older}${item.note ? ` | "${item.note}"` : ''}`);
            }
            log(`${book.suggestions.length} open suggestion(s)`);
            return 0;
        } finally {
            await signOut();
        }
    }
    if (command === 'photos') {
        await login();
        try {
            const photos = await callFunction('photo_inventory', {});
            for (const photo of photos) {
                log(`${photo.bucket_id}/${photo.name} | ${photo.labels.join(', ')} | ${usedBy(photo.uses)}${photo.waiting_removal ? ` | in removal #${photo.waiting_removal}` : ''}`);
            }
            log(`${photos.length} photo(s), ${photos.filter((photo) => !photo.labels.includes('in use')).length} not needed`);
            return 0;
        } finally {
            await signOut();
        }
    }
    // { "kind": "cleanup" | "privacy", "reason": "...", "photos": [{ "bucket_id": "recipe-photos", "name": "upload-....jpg" }] }
    if (command === 'prepare-removal' && rest[0]) {
        const removal = readJson(resolve(rest[0]));
        const { kind = 'cleanup', reason = '', photos = [], ...extra } = removal;
        if (Object.keys(extra).length || !Array.isArray(photos)) throw new Error('A removal file has "kind", "reason" and "photos" only.');
        await login();
        try {
            const current = new Map((await callFunction('photo_inventory', {})).map((photo) => [`${photo.bucket_id}/${photo.name}`, photo]));
            const lines = photos.map(({ bucket_id: bucket, name }) => {
                const photo = current.get(`${bucket}/${name}`);
                return `  ${bucket}/${name} | ${photo ? `${photo.labels.join(', ')} | ${usedBy(photo.uses)}` : 'NOT FOUND'}`;
            });
            log(`PHOTO REMOVAL TO PREPARE (${kind}): ${reason}\n${lines.join('\n')}\nNothing is removed now: an owner reviews and approves it on the Photos page.`);
            const code = createHash('sha256').update(JSON.stringify([kind, reason, photos])).digest('hex').slice(0, 8);
            if (!(await approved(code, `Prepare this removal of ${photos.length} photo(s)?`))) return 1;
            const prepared = await callFunction('prepare_photo_removal', { photos, kind, reason });
            log(`Prepared removal #${prepared.id}. It waits on the Photos page for Kaylee or Tim to approve.`);
            return 0;
        } finally {
            await signOut();
        }
    }
    if (command === 'check-login') {
        const { stage } = await checkAgentLogin(...agentLogin());
        log(stage === 'with-history'
            ? 'The agent login works, and the account is marked as the agent (not an owner).'
            : 'The agent login works, and the account is an editor that is not an owner. The history migration is not in yet, so check again after M1 to confirm it is marked as the agent.');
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
        // Signed in from the start, so archived recipes can be seen and restored. Reading changes nothing.
        await login();
        try {
            return await runBatch(batch, batchPath, photos);
        } finally {
            await signOut();
        }
    }
    log('Use: list [words] | show <id> | suggestions | photos | prepare-removal <removal.json> | refresh | run <batch.json> | check-login');
    return 1;

    async function runBatch(batch, batchPath, photos) {
        let plan;
        for (let settled = false; !settled;) {
            const book = await readCookbook();
            backUp(book);
            plan = planBatch(batch, book, photos);
            log(`\n${describePlan(plan)}`);
            if (plan.problems.length) { log('\nNothing was changed. Fix the problems above first.'); return 1; }
            if (!plan.count) { log('\nNothing to change.'); saveLive(book); return 0; }
            if (!await approved(plan.code, `Make these ${plan.count} change(s)?`)) return 2;
            // Only the plan that was shown may run. If the cookbook moved on meanwhile, show the new plan and ask again.
            settled = planBatch(batch, await readCookbook(), photos).code === plan.code;
            if (!settled) log('\nThe cookbook changed while you were deciding, so nothing was done. Here is the new plan.');
        }
        const results = await applyPlan(plan, photos, ({ title, result, reason }) => log(`${result.toUpperCase()}  ${title}${reason ? ` (${reason})` : ''}`));
        const count = (kind) => results.filter(({ result }) => result === kind).length;
        writeFileSync(join(dirname(batchPath), `${basename(batchPath, '.json')}.result.json`),
            toJson({ finished: new Date().toISOString(), results, skippedBefore: plan.skipped, alreadyDone: plan.done }));
        log(`\n${count('saved')} saved, ${count('skipped') + plan.skipped.length} skipped, ${count('failed')} failed.`);
        saveLive(await readCookbook());
        return count('failed') ? 1 : 0;
    }
}

if (basename(process.argv[1] ?? '') === 'recipes.mjs') { // not when a test imports this file
    main(process.argv.slice(2), { root: fileURLToPath(new URL('../', import.meta.url)) })
        .then((code) => { process.exitCode = code; })
        .catch((error) => { console.error(error.message); process.exitCode = 1; });
}
