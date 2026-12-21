// Codex round 4 HIGH-01, over real HTTP: what `recipes.mjs check-login` reads, before and after M1.
//   node preflight.test.mjs before   the database as it is today (no history migration)
//   node preflight.test.mjs after    after M1
import { createHmac } from 'node:crypto';
import assert from 'node:assert/strict';

const BASE = `http://localhost:${process.env.RESTPORT ?? 54330}`; // the port run.sh gave PostgREST
const SECRET = 'local-test-secret-local-test-secret-123';
const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const token = (sub) => {
    const body = `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub, role: 'authenticated', exp: 4102444800 })}`;
    return `${body}.${createHmac('sha256', SECRET).update(body).digest('base64url')}`;
};
const AGENT = token('00000000-0000-0000-0000-0000000000a3');
const OWNER = token('00000000-0000-0000-0000-0000000000a1');
const get = async (path, auth) => {
    const response = await fetch(`${BASE}${path}`, { headers: auth ? { Authorization: `Bearer ${auth}` } : {} });
    return { status: response.status, body: await response.json() };
};

const stage = process.argv[2];
const agent = await get('/editors?select=*', AGENT);
assert.equal(agent.status, 200);
assert.equal(agent.body.length, 1, 'an editor sees exactly their own row');
if (stage === 'before') {
    assert.equal(agent.body[0].can_delete, false);
    assert.ok(!('is_agent' in agent.body[0]));
    const owner = await get('/editors?select=*', OWNER);
    assert.equal(owner.body[0].can_delete, true);
    // Why the old preflight could not work: the Phase A reader asks for columns that do not exist yet.
    const phaseARead = await get('/recipes?select=id,revision,archived_at&limit=1');
    assert.equal(phaseARead.status, 400);
    console.log('ok P1 before M1: the agent reads its own row (can_delete false, no agent mark yet); the owner reads can_delete true');
} else {
    assert.equal(agent.body[0].is_agent, true);
    assert.equal(agent.body[0].can_delete ?? agent.body[0].is_owner, false);
    const owner = await get('/editors?select=*', OWNER);
    assert.equal(owner.body[0].is_agent, false);
    console.log('ok P2 after M1: the agent reads its own row marked as the agent and not an owner; the owner is not the agent');
}
