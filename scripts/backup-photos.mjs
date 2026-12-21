// Copies every uploaded photo the cookbook has ever used into imports/backups/<time>/photos/.
//   node scripts/backup-photos.mjs
// Run it signed in as the agent (.env.agent), so archived recipes and their history are included.
// Photos that ship with the site (images/) are already kept by git and are not copied.
// It never changes or deletes anything; an existing copy is not downloaded again.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { photoUrl, readRows, signOut } from '../js/supabase.js';
import { signInAgent } from './recipe-actions.mjs';

export async function photoNames() {
    const recipes = await readRows('recipes?select=photo');
    const history = await readRows('recipe_versions?select=content->>photo').catch(() => []);
    const names = [...recipes.map((row) => row.photo), ...history.map((row) => row.photo)];
    return [...new Set(names.filter((name) => name?.startsWith('upload-')))].sort();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    const root = fileURLToPath(new URL('../', import.meta.url));
    const env = Object.fromEntries(readFileSync(join(root, '.env.agent'), 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)
        .map((line) => line.match(/^(\w+)='?(.*?)'?$/)).filter(Boolean).map(([, key, value]) => [key, value]));
    await signInAgent(env.AGENT_EMAIL, env.AGENT_PASSWORD);
    try {
        const folder = join(root, 'imports/backups', new Date().toISOString().replace(/[:.]/g, '-'), 'photos');
        mkdirSync(folder, { recursive: true });
        const names = await photoNames();
        let copied = 0;
        for (const name of names) {
            const path = join(folder, name);
            if (existsSync(path)) continue;
            const response = await fetch(photoUrl(name));
            if (!response.ok) { console.error(`MISSING ${name} (HTTP ${response.status})`); process.exitCode = 1; continue; }
            writeFileSync(path, Buffer.from(await response.arrayBuffer()));
            copied += 1;
        }
        console.log(`Copied ${copied} of ${names.length} uploaded photos to ${folder}`);
    } finally {
        await signOut();
    }
}
