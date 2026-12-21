// Copies every uploaded photo the cookbook uses, or ever used, into a backup folder, with a manifest.
//   node scripts/backup-photos.mjs                    back up into imports/backups/<time>/photos/
//   node scripts/backup-photos.mjs --verify <folder>  check a backup against its manifest
//
// Works on both sides of the history migration:
//   before it  every recipe is public, so no login is needed. There is no history yet.
//   after it   the agent's login (.env.agent) is required, so archived recipes and every version's photo
//              are included. If the history cannot be read, the backup FAILS. It never quietly skips it.
// Everything is read page by page, so nothing is missed however large the history grows.
// Photos that ship with the site (images/) are already kept by git and are not copied.
// It never changes or deletes anything. It exits with an error if any photo is missing or unreadable.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { photoUrl, readRows, signOut } from '../js/supabase.js';
import { signInAgent } from './recipe-actions.mjs';

const PAGE = 1000;
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

// Reads every row of a query, a page at a time, in a fixed order.
export async function readAll(query) {
    const rows = [];
    for (let offset = 0; ; offset += PAGE) {
        const page = await readRows(`${query}&order=id&limit=${PAGE}&offset=${offset}`);
        rows.push(...page);
        if (page.length < PAGE) return rows;
    }
}

// True once the history migration is in. A missing table means "not yet"; any other error stops the backup.
export async function hasHistory() {
    try {
        await readRows('recipe_versions?select=id&limit=1');
        return true;
    } catch (error) {
        if (error.status === 404 || ['42P01', 'PGRST205'].includes(error.code)) return false;
        throw error;
    }
}

// Every uploaded photo name in use now or in any version. Fails if the history is there but cannot be read.
export async function photoNames(withHistory) {
    const recipes = await readAll('recipes?select=id,photo');
    const history = withHistory ? await readAll('recipe_versions?select=id,content') : [];
    if (withHistory && !history.length) throw new Error('The history came back empty, so the backup would be incomplete.');
    const names = [...recipes.map((row) => row.photo), ...history.map((row) => row.content?.photo)];
    return { names: [...new Set(names.filter((name) => name?.startsWith('upload-')))].sort(), recipes: recipes.length, versions: history.length };
}

// Downloads every photo into folder and writes manifest.json. Returns the manifest.
export async function backupPhotos(folder, { signIn } = {}) {
    const withHistory = await hasHistory();
    if (withHistory) {
        if (!signIn) throw new Error('The history is in place, so the backup needs the agent\'s login to see everything.');
        await signIn();
    }
    try {
        const { names, recipes, versions } = await photoNames(withHistory);
        mkdirSync(folder, { recursive: true });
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
            takenAt: new Date().toISOString(), mode: withHistory ? 'with history' : 'before history',
            recipesRead: recipes, versionsRead: versions, photos: names.length, copied: files.length, missing, files,
        };
        writeFileSync(join(folder, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
        if (missing.length) throw new Error(`${missing.length} photo(s) could not be copied: ${missing.map(({ name }) => name).join(', ')}`);
        return manifest;
    } finally {
        if (withHistory) await signOut();
    }
}

// Checks every file in a backup against its manifest. Returns a list of problems (empty means good).
export function verifyBackup(folder) {
    const manifest = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8'));
    const problems = [];
    if (manifest.missing?.length) problems.push(`${manifest.missing.length} photo(s) were missing when it was taken`);
    if (manifest.files.length !== manifest.photos) problems.push(`${manifest.photos} photos expected, ${manifest.files.length} copied`);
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
        console.log(problems.length ? `PROBLEMS:\n${problems.join('\n')}` : 'Backup verified: every photo is present and unchanged.');
        process.exitCode = problems.length ? 1 : 0;
    } else {
        const signIn = async () => {
            const env = Object.fromEntries(readFileSync(join(root, '.env.agent'), 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)
                .map((line) => line.match(/^(\w+)='?(.*?)'?$/)).filter(Boolean).map(([, key, value]) => [key, value]));
            await signInAgent(env.AGENT_EMAIL, env.AGENT_PASSWORD);
        };
        const folder = join(root, 'imports/backups', new Date().toISOString().replace(/[:.]/g, '-'), 'photos');
        const manifest = await backupPhotos(folder, { signIn });
        const problems = verifyBackup(folder);
        console.log(`${manifest.mode}: read ${manifest.recipesRead} recipes and ${manifest.versionsRead} versions; copied ${manifest.copied} of ${manifest.photos} uploaded photos to ${folder}`);
        if (problems.length) { console.error(`PROBLEMS:\n${problems.join('\n')}`); process.exitCode = 1; }
        else console.log('Backup verified: every photo is present and unchanged.');
    }
}
