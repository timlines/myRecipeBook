// The recovery backup: every recipe (archived ones included), every version in the history, and every
// uploaded photo the cookbook uses or ever used, with a manifest that can be checked later.
//   node scripts/backup-photos.mjs --before-history   before the history migration (no login; nothing to read yet)
//   node scripts/backup-photos.mjs --with-history     after it (agent login from .env.agent, required)
//   node scripts/backup-photos.mjs --verify <folder>  check a backup against its manifest
//
// The mode is always chosen by the person running it, never guessed:
//   before-history checks that the history really is not there yet, and refuses if it is.
//   with-history signs in FIRST, then reads the history. If it cannot, the backup FAILS. It never falls back.
// Everything is read page by page until the server has nothing more, whatever page size the server allows.
// Photos that ship with the site (images/) are already kept by git and are not copied.
// It never changes or deletes anything. It exits with an error if anything is missing or does not add up.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { photoUrl, readRows, signOut } from '../js/supabase.js';
import { signInAgent } from './recipe-actions.mjs';

export const MODES = ['before-history', 'with-history'];
const PAGE = 1000;
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

// Reads every row of a query in a fixed order. It moves on by the number of rows actually returned and
// stops only when the server returns none, so a server that sends smaller pages than asked loses nothing.
export async function readAll(query) {
    const rows = [];
    for (;;) {
        const page = await readRows(`${query}&order=id&limit=${PAGE}&offset=${rows.length}`);
        if (!page.length) break;
        rows.push(...page);
    }
    const ids = new Set(rows.map((row) => row.id));
    if (ids.size !== rows.length) throw new Error('The same row came back twice while paging, so the backup would not be reliable.');
    return rows;
}

// Before-history mode only: proves, as a visitor, that the history table does not exist yet.
async function confirmNoHistoryYet() {
    try {
        await readRows('recipe_versions?select=id&limit=1');
    } catch (error) {
        if (['PGRST205', '42P01'].includes(error.code)) return; // the table does not exist: correct mode
        if (error.code === '42501' || [401, 403].includes(error.status)) {
            throw new Error('The history is already in place, so run the backup with --with-history.');
        }
        throw error;
    }
    throw new Error('The history is already in place, so run the backup with --with-history.');
}

// Checks that the history accounts for every recipe: each recipe's current version and each version's
// parent are in the backup. Returns the problems found (empty means it adds up).
export function checkHistory(recipes, versions) {
    const ids = new Set(versions.map((version) => version.id));
    const problems = [];
    for (const recipe of recipes) {
        if (recipe.current_version_id == null) problems.push(`${recipe.id}: has no current version`);
        else if (!ids.has(recipe.current_version_id)) problems.push(`${recipe.id}: its current version is missing`);
    }
    for (const version of versions) {
        if (version.parent_version_id != null && !ids.has(version.parent_version_id)) problems.push(`version ${version.id}: its parent is missing`);
    }
    return problems;
}

// Takes the backup into folder: recipes.json, versions.json (with history), every uploaded photo and manifest.json.
export async function backupPhotos(folder, { mode, signIn } = {}) {
    if (!MODES.includes(mode)) throw new Error(`Choose the backup mode: ${MODES.map((name) => `--${name}`).join(' or ')}.`);
    const withHistory = mode === 'with-history';
    if (withHistory) {
        if (!signIn) throw new Error('A backup with the history needs the agent\'s login.');
        await signIn(); // before anything is read: the history is for signed-in editors only
    } else {
        await confirmNoHistoryYet();
    }
    try {
        const recipes = await readAll('recipes?select=*');
        const versions = withHistory ? await readAll('recipe_versions?select=*') : [];
        if (withHistory && !versions.length) throw new Error('The history came back empty, so the backup would be incomplete.');
        if (withHistory) {
            const problems = checkHistory(recipes, versions);
            if (problems.length) throw new Error(`The history does not add up: ${problems.slice(0, 5).join('; ')}`);
        }
        const used = [...recipes.map((row) => row.photo), ...versions.map((row) => row.content?.photo)];
        const names = [...new Set(used.filter((name) => name?.startsWith('upload-')))].sort();

        mkdirSync(folder, { recursive: true });
        const data = [];
        const writeData = (name, rows) => {
            const text = `${JSON.stringify(rows, null, 1)}\n`;
            writeFileSync(join(folder, name), text);
            data.push({ name, rows: rows.length, sha256: sha256(text) });
        };
        writeData('recipes.json', recipes);
        if (withHistory) writeData('versions.json', versions);

        const files = [];
        const missing = [];
        for (const name of names) {
            const response = await fetch(photoUrl(name));
            const bytes = response.ok ? Buffer.from(await response.arrayBuffer()) : null;
            if (!bytes?.length) { missing.push({ name, status: response.status }); continue; }
            writeFileSync(join(folder, name), bytes);
            files.push({ name, bytes: bytes.length, sha256: sha256(bytes) });
        }
        const manifest = {
            takenAt: new Date().toISOString(), mode,
            recipesRead: recipes.length, archivedRecipes: recipes.filter((row) => row.archived_at).length, versionsRead: versions.length,
            data, photos: names.length, copied: files.length, missing, files,
        };
        writeFileSync(join(folder, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
        if (missing.length) throw new Error(`${missing.length} photo(s) could not be copied: ${missing.map(({ name }) => name).join(', ')}`);
        return manifest;
    } finally {
        if (withHistory) await signOut();
    }
}

// Checks every file in a backup against its manifest, and that the history in it still adds up.
// Returns a list of problems (empty means good).
export function verifyBackup(folder) {
    const manifest = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8'));
    const problems = [];
    if (manifest.missing?.length) problems.push(`${manifest.missing.length} photo(s) were missing when it was taken`);
    if (manifest.files.length !== manifest.photos) problems.push(`${manifest.photos} photos expected, ${manifest.files.length} copied`);
    const expectedData = manifest.mode === 'with-history' ? ['recipes.json', 'versions.json'] : ['recipes.json'];
    const read = {};
    for (const name of expectedData) {
        const entry = manifest.data?.find((item) => item.name === name);
        const path = join(folder, name);
        if (!entry) { problems.push(`${name}: not listed in the manifest`); continue; }
        if (!existsSync(path)) { problems.push(`${name}: file missing`); continue; }
        const text = readFileSync(path, 'utf8');
        if (sha256(text) !== entry.sha256) problems.push(`${name}: file changed since the backup`);
        read[name] = JSON.parse(text);
        if (read[name].length !== entry.rows) problems.push(`${name}: ${entry.rows} rows expected, ${read[name].length} found`);
    }
    if (read['versions.json']) problems.push(...checkHistory(read['recipes.json'] ?? [], read['versions.json']));
    for (const { name, sha256: expected } of manifest.files) {
        const path = join(folder, name);
        if (!existsSync(path)) problems.push(`${name}: file missing`);
        else if (sha256(readFileSync(path)) !== expected) problems.push(`${name}: file changed since the backup`);
    }
    return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const root = fileURLToPath(new URL('../', import.meta.url));
    const verifyAt = process.argv.indexOf('--verify');
    if (verifyAt > 0) {
        const problems = verifyBackup(process.argv[verifyAt + 1]);
        console.log(problems.length ? `PROBLEMS:\n${problems.join('\n')}` : 'Backup verified: every recipe, version and photo is present and unchanged.');
        process.exitCode = problems.length ? 1 : 0;
    } else {
        const mode = MODES.find((name) => process.argv.includes(`--${name}`));
        const signIn = async () => {
            const env = Object.fromEntries(readFileSync(join(root, '.env.agent'), 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)
                .map((line) => line.match(/^(\w+)='?(.*?)'?$/)).filter(Boolean).map(([, key, value]) => [key, value]));
            await signInAgent(env.AGENT_EMAIL, env.AGENT_PASSWORD);
        };
        const folder = join(root, 'imports/backups', `${new Date().toISOString().replace(/[:.]/g, '-')}-${mode ?? 'backup'}`);
        try {
            const manifest = await backupPhotos(folder, { mode, signIn });
            const problems = verifyBackup(folder);
            console.log(`${manifest.mode}: ${manifest.recipesRead} recipes (${manifest.archivedRecipes} archived), ${manifest.versionsRead} versions, `
                + `${manifest.copied} of ${manifest.photos} uploaded photos, in ${folder}`);
            if (problems.length) { console.error(`PROBLEMS:\n${problems.join('\n')}`); process.exitCode = 1; }
            else console.log('Backup verified: every recipe, version and photo is present and unchanged.');
        } catch (error) {
            console.error(`BACKUP FAILED: ${error.message}`);
            process.exitCode = 1;
        }
    }
}
