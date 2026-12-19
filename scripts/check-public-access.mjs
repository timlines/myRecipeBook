// Checks the live database the way a stranger would: reading must work and every change must be refused.
//   node scripts/check-public-access.mjs
// It uses only the public key and made-up ids, so it cannot touch real recipes.
import { SUPABASE_KEY, SUPABASE_URL } from '../js/config.js';

const TEST_ID = 'permission-check';
const row = {
    id: TEST_ID, title: 'Permission check', category: 'Other', ingredient_groups: [], instructions: [],
};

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

const checks = [
    ['read recipes', worked, 'GET', '/rest/v1/recipes?select=id'],
    ['read categories', worked, 'GET', '/rest/v1/categories?select=name'],
    ['cannot see editors', refused, 'GET', '/rest/v1/editors?select=user_id'],
    ['cannot become an editor', refused, 'POST', '/rest/v1/editors', json({ user_id: crypto.randomUUID() })],
    ['cannot add a recipe', refused, 'POST', '/rest/v1/recipes', json(row)],
    ['cannot change a recipe', refused, 'PATCH', `/rest/v1/recipes?id=eq.${TEST_ID}`, json({ title: 'x' })],
    ['cannot delete a recipe', refused, 'DELETE', `/rest/v1/recipes?id=eq.${TEST_ID}`],
    ['cannot add a category', refused, 'POST', '/rest/v1/categories', json({ name: TEST_ID })],
    ['cannot change a category', refused, 'PATCH', `/rest/v1/categories?name=eq.${TEST_ID}`, json({ position: 1 })],
    ['cannot delete a category', refused, 'DELETE', `/rest/v1/categories?name=eq.${TEST_ID}`],
    ['cannot upload a photo', refused, 'POST', `/storage/v1/object/recipe-photos/${TEST_ID}.jpg`,
        new Blob([new Uint8Array([255, 216, 255, 217])]), 'image/jpeg'],
    ['public sign-up is off', ({ data }) => data?.disable_signup === true, 'GET', '/auth/v1/settings'],
];

let failures = 0;
for (const [label, passes, ...request] of checks) {
    let result;
    try { result = await send(...request); } catch (error) { result = { status: 0, data: error.message }; }
    const passed = passes(result);
    if (!passed) failures += 1;
    console.log(`${passed ? 'PASS' : 'FAIL'}  ${label}${passed ? '' : `  (HTTP ${result.status}: ${json(result.data)?.slice(0, 200)})`}`);
}
console.log(failures ? `\n${failures} check(s) failed.` : '\nAll checks passed.');
process.exitCode = failures ? 1 : 0;
