// Checks the live database the way a stranger would: reading must work and every change must be refused.
//   node scripts/check-public-access.mjs
// It uses only the public key. Every attempt is built so that, even if permissions were wide open,
// no real recipe would change: the database would reject it for another reason, or it changes nothing.
import { SUPABASE_KEY, SUPABASE_URL } from '../js/config.js';

const TEST_ID = `permission-check-${crypto.randomUUID()}`; // new each run, so checks never collide

async function send(method, path, body, type = 'application/json') {
    const response = await fetch(`${SUPABASE_URL}${path}`, {
        method, headers: { apikey: SUPABASE_KEY, 'Content-Type': type }, body, signal: AbortSignal.timeout(15000),
    });
    const text = await response.text();
    let data;
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: response.status, data };
}

const worked = ({ status }) => status === 200;
// Only a permission refusal counts. A missing table or a bad request would prove nothing.
const refused = ({ status, data }) => data?.code === '42501'
    || (status >= 400 && /row-level security|unauthorized|jwt|authorization/i.test(JSON.stringify(data)));
const json = JSON.stringify;

// Real rows make the change checks meaningful. Their values are written back exactly as they are.
async function firstRow(path) {
    const { data } = await send('GET', path);
    if (!Array.isArray(data) || !data.length) throw new Error(`No rows from ${path}. Import a recipe first.`);
    return data[0];
}
const recipe = await firstRow('/rest/v1/recipes?select=id,title,category&limit=1');
const category = await firstRow(`/rest/v1/categories?select=name,position&name=eq.${encodeURIComponent(recipe.category)}`);
const recipePath = `/rest/v1/recipes?id=eq.${encodeURIComponent(recipe.id)}`;
const categoryPath = `/rest/v1/categories?name=eq.${encodeURIComponent(category.name)}`;
const photoPath = `/storage/v1/object/recipe-photos/${TEST_ID}.jpg`;

const checks = [
    ['read recipes', worked, 'GET', '/rest/v1/recipes?select=id'],
    ['read categories', worked, 'GET', '/rest/v1/categories?select=name'],
    ['cannot see editors', refused, 'GET', '/rest/v1/editors?select=user_id'],
    // The next three are invalid on purpose (unknown user, unknown category, blank name), so none can be saved.
    ['cannot become an editor', refused, 'POST', '/rest/v1/editors', json({ user_id: crypto.randomUUID() })],
    ['cannot add a recipe', refused, 'POST', '/rest/v1/recipes',
        json({ id: TEST_ID, title: 'Permission check', category: TEST_ID, ingredient_groups: [], instructions: [] })],
    ['cannot add a category', refused, 'POST', '/rest/v1/categories', json({ name: ' ' })],
    ['cannot change a real recipe', refused, 'PATCH', recipePath, json({ title: recipe.title })],
    ['cannot change a real category', refused, 'PATCH', categoryPath, json({ position: category.position })],
    // A category in use cannot be deleted by anyone, so this is safe to try on a real one.
    ['cannot delete a real category', refused, 'DELETE', categoryPath],
    // Deleting a real recipe would be too risky here. non_editor_access.sql tries it and undoes it.
    ['cannot delete recipes', refused, 'DELETE', `/rest/v1/recipes?id=eq.${TEST_ID}`],
    ['cannot upload a photo', refused, 'POST', photoPath, new Blob([new Uint8Array([255, 216, 255, 217])]), 'image/jpeg'],
    ['public sign-up is off', ({ data }) => data?.disable_signup === true, 'GET', '/auth/v1/settings'],
];

let failures = 0;
for (const [label, passes, ...request] of checks) {
    let result;
    try { result = await send(...request); } catch (error) { result = { status: 0, data: error.message }; }
    const passed = passes(result);
    if (!passed) failures += 1;
    const shown = label.includes('sign-up') ? { disable_signup: result.data?.disable_signup } : result.data;
    console.log(`${passed ? 'PASS' : 'FAIL'}  ${label}${passed ? '' : `  (HTTP ${result.status}: ${json(shown)?.slice(0, 200)})`}`);

    // The photo is the only thing that could be left behind.
    if (!passed && label.includes('upload') && result.status === 200) {
        const { status } = await send('DELETE', photoPath).catch(() => ({ status: 0 }));
        console.log(status === 200 ? '      Test photo removed.' : `      Please delete ${TEST_ID}.jpg from the recipe-photos bucket.`);
    }
}
console.log(failures ? `\n${failures} check(s) failed.` : '\nAll checks passed.');
process.exitCode = failures ? 1 : 0;
