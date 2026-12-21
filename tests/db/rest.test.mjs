// Talks to the local PostgREST exactly as the website and agent will. Local test database only.
// Checks HTTP status codes, what visitors can see, and that the old direct-write path is closed.
import { createHmac } from 'node:crypto';
import assert from 'node:assert/strict';

const BASE = `http://localhost:${process.env.RESTPORT ?? 54330}`; // the port run.sh gave PostgREST
const SECRET = 'local-test-secret-local-test-secret-123';
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const token = (sub) => {
    const body = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub, role: 'authenticated', exp: 4102444800 })}`;
    return `${body}.${createHmac('sha256', SECRET).update(body).digest('base64url')}`;
};
const EDITOR = token('00000000-0000-0000-0000-00000000000a');
const STRANGER = token('00000000-0000-0000-0000-00000000000d');

async function call(path, { method = 'GET', body, auth } = {}) {
    const response = await fetch(`${BASE}${path}`, {
        method, body: body && JSON.stringify(body),
        headers: { 'Content-Type': 'application/json', ...(auth && { Authorization: `Bearer ${auth}` }) },
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
}
const ok = (n, name) => console.log(`ok ${n} ${name}`);

const pie = { id: 'rest-pie', title: 'REST Pie', category: 'Desserts', ingredient_groups: [], instructions: ['Bake.'] };

let r = await call('/rpc/create_recipe', { method: 'POST', body: { recipe: pie }, auth: EDITOR });
assert.equal(r.status, 200, JSON.stringify(r.body));
assert.equal(r.body.revision, 1);

r = await call('/rpc/save_recipe', { method: 'POST', auth: EDITOR, body: { id: 'rest-pie', expected_revision: 7, recipe: pie } });
assert.equal(r.status, 409);
assert.equal(r.body.hint, 'revision_conflict');
assert.equal(JSON.parse(r.body.details).current_revision, 1);
ok(3, 'a stale save over HTTP is 409 revision_conflict with the current revision');

r = await call('/rpc/save_recipe', { method: 'POST', auth: EDITOR, body: { id: 'no-such', expected_revision: 1, recipe: pie } });
assert.equal(r.status, 404);
r = await call('/rpc/create_recipe', { method: 'POST', auth: STRANGER, body: { recipe: { ...pie, id: 'x' } } });
assert.equal(r.status, 403);
assert.equal(r.body.hint, 'not_editor');
r = await call('/rpc/create_recipe', { method: 'POST', auth: EDITOR, body: { recipe: { ...pie, id: 'Bad Id' } } });
assert.equal(r.status, 422);
r = await call('/rpc/create_recipe', { method: 'POST', body: { recipe: pie } });
assert.ok([401, 403].includes(r.status), `visitor call gave ${r.status}`);
ok(6, 'HTTP codes: 404 missing, 403 not an editor, 422 invalid, visitors refused');

r = await call('/rpc/archive_recipe', { method: 'POST', auth: EDITOR, body: { id: 'rest-pie', expected_revision: 1, note: 'test' } });
assert.equal(r.status, 200);
r = await call('/recipes?select=id&id=eq.rest-pie');
assert.deepEqual(r.body, []);
r = await call('/recipes?select=id&category=eq.Desserts');
assert.ok(!r.body.some((row) => row.id === 'rest-pie'));
r = await call('/recipes?select=id&id=eq.rest-pie', { auth: STRANGER });
assert.deepEqual(r.body, []);
r = await call('/recipes?select=id,archived_at&id=eq.rest-pie', { auth: EDITOR });
assert.equal(r.body.length, 1);
ok(16, 'over HTTP, visitors never see an archived recipe (by id or by category); editors do');

r = await call('/rpc/create_recipe', { method: 'POST', auth: EDITOR, body: { recipe: pie } });
assert.equal(r.status, 409);
assert.equal(r.body.hint, 'id_taken');
assert.equal(JSON.parse(r.body.details).archived, true);
ok(17, 'creating with an archived recipe\'s id is 409 id_taken, marked archived');

r = await call('/recipes?id=eq.pancakes', { method: 'PATCH', auth: EDITOR, body: { title: 'direct' } });
assert.equal(r.status, 403);
r = await call('/recipes?id=eq.pancakes', { method: 'DELETE', auth: EDITOR });
assert.equal(r.status, 403);
r = await call('/recipes', { method: 'POST', auth: EDITOR, body: { ...pie, id: 'direct-insert' } });
assert.equal(r.status, 403);
r = await call('/recipe_versions?select=id&limit=1');
assert.ok(r.status === 401 || (r.status === 200 && r.body.length === 0) || r.status === 403);
ok(5, 'over HTTP, direct inserts, edits and deletes are refused; visitors cannot read history');

// Codex round 3 HIGH-01: visitors are refused the history outright (not handed an empty list), and an
// editor can read every version's attribution, ancestry and photo, which is what the recovery backup saves.
r = await call('/recipe_versions?select=id&limit=1');
assert.ok([401, 403].includes(r.status), `visitor history read gave ${r.status}`);
assert.equal(r.body.code, '42501');
r = await call('/recipe_versions?select=id,recipe_id,revision,parent_version_id,actor,via,origin,note,content&recipe_id=eq.rest-pie&order=revision', { auth: EDITOR });
assert.equal(r.status, 200);
assert.deepEqual(r.body.map((v) => v.revision), [1, 2]);
assert.equal(r.body[1].parent_version_id, r.body[0].id);
assert.equal(r.body[1].actor, '00000000-0000-0000-0000-00000000000a');
r = await call('/recipes?select=id,current_version_id,archived_at&id=eq.rest-pie', { auth: EDITOR });
assert.ok(r.body[0].current_version_id && r.body[0].archived_at);
ok(18, 'over HTTP, visitors are refused the history; editors read every version with its parent, author and content');
console.log('# rest: all passed');
