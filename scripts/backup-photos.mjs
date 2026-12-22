// The recovery backup: every recipe (archived ones included), every version in the history, every suggestion
// and its decision, the people who can edit (names, roles, who the agent acts for: private, never put in git),
// and every uploaded photo the cookbook or a suggestion uses or ever used, with a manifest that can be checked later.
//   node scripts/backup-photos.mjs --before-history   before the history migration (no login; nothing to read yet)
//   node scripts/backup-photos.mjs --with-history     after it (agent login from .env.agent, required)
//   node scripts/backup-photos.mjs --verify <folder>  check a backup against its manifest
//   node scripts/backup-photos.mjs --scrub-privacy    remove photos taken out in a privacy removal from every
//                                                     backup in imports/backups (agent login; asks Tim first)
//
// Photos an owner removed (docs/photo-removal.md) are never copied into a new backup, even if a recipe still
// names them or a cache still serves them; the manifest lists them as removed. Ordinary cleanup leaves older
// backups alone. A privacy removal also takes the photo out of every older backup (--scrub-privacy), which
// notes it in that backup's manifest, so the backup still verifies.
//
// The mode is always chosen by the person running it, never guessed:
//   before-history checks that the history really is not there yet, and refuses if it is.
//   with-history signs in FIRST, then reads the history. If it cannot, the backup FAILS. It never falls back.
// Everything is read page by page until the server has nothing more, whatever page size the server allows.
// Photos that ship with the site (images/) are already kept by git and are not copied.
// A backup never changes or deletes anything in the cookbook. It exits with an error if anything is missing or does not add up.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { callFunction, photoUrl, readRows, readSuggestedPhoto, signOut } from '../js/supabase.js';
import { signInAgent } from './recipe-actions.mjs';

export const MODES = ['before-history', 'with-history'];
const PAGE = 1000;
const MAX_PAGES = 10000; // far beyond any family cookbook; stops a read that never ends
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

// Reads every row of a query in a fixed order. It moves on by the number of rows actually returned and
// stops only when the server returns none, so a server that sends smaller pages than asked loses nothing.
export async function readAll(query) {
    const rows = [];
    for (let pages = 0; ; pages += 1) {
        if (pages >= MAX_PAGES) throw new Error(`Reading ${query.split('?')[0]} never finished (over ${MAX_PAGES} pages), so the backup stopped.`);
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

// Checks that the history and the recipes agree, the way the database keeps them:
//   every version belongs to a recipe in the backup, and no recipe has two versions with the same revision;
//   each recipe's current version is its own, has the recipe's revision, and no newer version exists;
//   each version's parent is the same recipe's version one revision before it, and only revision 1 has none.
// Returns the problems found (empty means it adds up).
export function checkHistory(recipes, versions) {
    const problems = [];
    const recipeIds = new Set(recipes.map((recipe) => recipe.id));
    const byId = new Map(versions.map((version) => [version.id, version]));
    const newest = new Map();
    const seen = new Set();
    for (const version of versions) {
        if (!recipeIds.has(version.recipe_id)) problems.push(`version ${version.id}: its recipe ${version.recipe_id} is not in the backup`);
        const key = `${version.recipe_id}#${version.revision}`;
        if (seen.has(key)) problems.push(`${version.recipe_id}: two versions have revision ${version.revision}`);
        seen.add(key);
        newest.set(version.recipe_id, Math.max(newest.get(version.recipe_id) ?? 0, version.revision));
        if (version.parent_version_id == null) {
            if (version.revision !== 1) problems.push(`version ${version.id}: revision ${version.revision} has no parent`);
            continue;
        }
        const parent = byId.get(version.parent_version_id);
        if (!parent) problems.push(`version ${version.id}: its parent is missing`);
        else if (parent.recipe_id !== version.recipe_id) problems.push(`version ${version.id}: its parent belongs to ${parent.recipe_id}`);
        else if (parent.revision !== version.revision - 1) problems.push(`version ${version.id}: its parent is revision ${parent.revision}, not ${version.revision - 1}`);
    }
    for (const recipe of recipes) {
        const current = byId.get(recipe.current_version_id);
        if (recipe.current_version_id == null) problems.push(`${recipe.id}: has no current version`);
        else if (!current) problems.push(`${recipe.id}: its current version is missing`);
        else if (current.recipe_id !== recipe.id) problems.push(`${recipe.id}: its current version belongs to ${current.recipe_id}`);
        else if (current.revision !== recipe.revision) problems.push(`${recipe.id}: is at revision ${recipe.revision} but its current version is ${current.revision}`);
        if ((newest.get(recipe.id) ?? 0) > recipe.revision) problems.push(`${recipe.id}: a newer version (${newest.get(recipe.id)}) exists than the recipe's revision ${recipe.revision}`);
    }
    return problems;
}

// Reads the recipes and the history so that they belong together. Someone saving between the two reads
// would make them disagree, so the recipes are read again afterwards; if anything moved, it tries again.
const fingerprint = (rows) => JSON.stringify(rows.map((row) => [row.id, row.revision, row.current_version_id, row.archived_at]));
export async function readConsistent({ attempts = 3 } = {}) {
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
        const recipes = await readAll('recipes?select=*');
        const versions = await readAll('recipe_versions?select=*');
        const after = await readAll('recipes?select=*');
        if (fingerprint(recipes) === fingerprint(after)) return { recipes: after, versions };
    }
    throw new Error(`The cookbook kept changing during the backup (${attempts} tries), so nothing reliable could be saved. Pause editing and try again.`);
}

// Suggestions and the people list, or null if the cookbook does not have family editing yet.
async function readFamily() {
    let suggestions;
    try {
        suggestions = await readAll('suggestions?select=*');
    } catch (error) {
        if (/suggestions|PGRST205|42P01/.test(`${error.code ?? ''} ${error.message}`)) return null; // not there yet
        throw error;
    }
    const people = await callFunction('backup_people', {});
    if (!Array.isArray(people) || !people.length) throw new Error('The list of people came back empty, so the backup would be incomplete.');
    return { suggestions, people };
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
        const { recipes, versions } = withHistory ? await readConsistent() : { recipes: await readAll('recipes?select=*'), versions: [] };
        if (withHistory && !versions.length) throw new Error('The history came back empty, so the backup would be incomplete.');
        if (withHistory) {
            const problems = checkHistory(recipes, versions);
            if (problems.length) throw new Error(`The history does not add up: ${problems.slice(0, 5).join('; ')}`);
        }
        // Family editing (stewards and suggestions): saved when the cookbook has it.
        const family = withHistory ? await readFamily() : null;
        const used = [...recipes.map((row) => row.photo), ...versions.map((row) => row.content?.photo),
            ...(family?.suggestions ?? []).map((row) => row.proposed?.photo)];
        // Removed photos are left out on purpose (before the photo-removal migration the list does not exist).
        const removed = await readRows('removed_photos?select=bucket_id,name').catch(() => []);
        const gone = (bucket) => new Set(removed.filter((row) => row.bucket_id === bucket).map((row) => row.name));
        const removedPublic = gone('recipe-photos');
        const removedPrivate = gone('suggested-photos');
        const names = [...new Set(used.filter((name) => name?.startsWith('upload-') && !removedPublic.has(name)))].sort();
        // Suggested photos live in the private bucket; they are saved under suggested-photos/ in the backup.
        const privateNames = [...new Set((family?.suggestions ?? []).map((row) => row.photo).filter((name) => name && !removedPrivate.has(name)))].sort();

        mkdirSync(folder, { recursive: true });
        const data = [];
        const writeData = (name, rows) => {
            const text = `${JSON.stringify(rows, null, 1)}\n`;
            writeFileSync(join(folder, name), text);
            data.push({ name, rows: rows.length, sha256: sha256(text) });
        };
        writeData('recipes.json', recipes);
        if (withHistory) writeData('versions.json', versions);
        if (family) {
            writeData('suggestions.json', family.suggestions);
            writeData('people.json', family.people);
        }

        const files = [];
        const missing = [];
        for (const name of names) {
            const response = await fetch(photoUrl(name));
            const bytes = response.ok ? Buffer.from(await response.arrayBuffer()) : null;
            if (!bytes?.length) { missing.push({ name, status: response.status }); continue; }
            writeFileSync(join(folder, name), bytes);
            files.push({ name, bytes: bytes.length, sha256: sha256(bytes) });
        }
        for (const name of privateNames) {
            const saved = `suggested-photos/${name}`;
            let bytes = null;
            try { bytes = Buffer.from(await (await readSuggestedPhoto(name)).arrayBuffer()); } catch { /* listed as missing */ }
            if (!bytes?.length) { missing.push({ name: saved, status: 'unreadable' }); continue; }
            mkdirSync(dirname(join(folder, saved)), { recursive: true });
            writeFileSync(join(folder, saved), bytes);
            files.push({ name: saved, bytes: bytes.length, sha256: sha256(bytes) });
        }
        const manifest = {
            takenAt: new Date().toISOString(), mode,
            recipesRead: recipes.length, archivedRecipes: recipes.filter((row) => row.archived_at).length, versionsRead: versions.length,
            data, photos: names.length + privateNames.length, privatePhotos: privateNames.length, copied: files.length, missing, files,
            removedPhotos: removed.map(({ bucket_id: bucket, name }) => `${bucket}/${name}`).sort(),
        };
        writeFileSync(join(folder, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
        if (missing.length) throw new Error(`${missing.length} photo(s) could not be copied: ${missing.map(({ name }) => name).join(', ')}`);
        return manifest;
    } finally {
        if (withHistory) await signOut();
    }
}

// Takes the given removed photos ([{ bucket_id, name, removal_id }]) out of every backup under backupsRoot, and
// records each in that backup's manifest (scrubbed), so it still verifies. Returns [{ backup, name }] removed.
// Already scrubbed photos are skipped, so running it again is safe.
export function scrubBackups(backupsRoot, removedPhotos, { now = new Date().toISOString() } = {}) {
    const done = [];
    if (!existsSync(backupsRoot)) return done;
    for (const backup of readdirSync(backupsRoot).sort()) {
        const manifestPath = join(backupsRoot, backup, 'manifest.json');
        if (!existsSync(manifestPath)) continue;
        const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
        let changed = false;
        for (const { bucket_id: bucket, name, removal_id: removal } of removedPhotos) {
            const saved = bucket === 'suggested-photos' ? `suggested-photos/${name}` : name;
            const entry = manifest.files.find((file) => file.name === saved);
            if (!entry) continue;
            rmSync(join(backupsRoot, backup, saved), { force: true });
            manifest.files = manifest.files.filter((file) => file !== entry);
            manifest.photos -= 1;
            if (bucket === 'suggested-photos') manifest.privatePhotos -= 1;
            manifest.copied = manifest.files.length;
            (manifest.scrubbed ??= []).push({ name: saved, removal, at: now });
            changed = true;
            done.push({ backup, name: saved });
        }
        if (changed) writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    }
    return done;
}

// Checks every file in a backup against its manifest, and that the history in it still adds up.
// Returns a list of problems (empty means good).
export function verifyBackup(folder) {
    const manifest = JSON.parse(readFileSync(join(folder, 'manifest.json'), 'utf8'));
    const problems = [];
    if (manifest.missing?.length) problems.push(`${manifest.missing.length} photo(s) were missing when it was taken`);
    if (manifest.files.length !== manifest.photos) problems.push(`${manifest.photos} photos expected, ${manifest.files.length} copied`);
    const expectedData = manifest.mode === 'with-history' ? ['recipes.json', 'versions.json'] : ['recipes.json'];
    // Family data is checked when the backup has it (backups from before family editing do not).
    for (const name of ['suggestions.json', 'people.json']) if (manifest.data?.some((item) => item.name === name)) expectedData.push(name);
    if (manifest.data?.some((item) => item.name === 'suggestions.json') !== manifest.data?.some((item) => item.name === 'people.json')) {
        problems.push('suggestions.json and people.json belong together, but only one is listed');
    }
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
    if (process.argv.includes('--scrub-privacy')) {
        // Run only after Tim says yes: it deletes files from the backups on this computer.
        const env = Object.fromEntries(readFileSync(join(root, '.env.agent'), 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)
            .map((line) => line.match(/^(\w+)='?(.*?)'?$/)).filter(Boolean).map(([, key, value]) => [key, value]));
        await signInAgent(env.AGENT_EMAIL, env.AGENT_PASSWORD);
        try {
            const removals = await readRows('photo_removals?select=id,kind,photo_removal_items(bucket_id,name,status)&kind=eq.privacy');
            const removed = removals.flatMap((removal) => removal.photo_removal_items.filter((item) => item.status === 'removed')
                .map(({ bucket_id: bucket, name }) => ({ bucket_id: bucket, name, removal_id: removal.id })));
            const done = scrubBackups(join(root, 'imports/backups'), removed);
            console.log(done.length ? done.map(({ backup, name }) => `removed ${name} from ${backup}`).join('\n') : 'No backup held a privacy-removed photo.');
        } finally {
            await signOut();
        }
    } else if (verifyAt > 0) {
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
