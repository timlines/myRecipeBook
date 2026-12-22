// Talks to Supabase over plain HTTP: signing in, reading and writing rows, and storing photos.
import { SUPABASE_KEY, SUPABASE_URL } from './config.js';
import { storage } from './dom.js';

const SESSION_KEY = 'recipes-session';
const PHOTO_BUCKET = 'recipe-photos';
const SIGN_IN_AGAIN = 'Please sign in again.';

let session = storage.get(SESSION_KEY);
let refreshing; // one refresh at a time, because each refresh token works only once

// Another tab may sign in, sign out or refresh. Follow it.
globalThis.window?.addEventListener('storage', (event) => {
    if (event.key === SESSION_KEY || event.key === null) session = storage.get(SESSION_KEY);
});

async function request(path, { method = 'GET', body, type = 'application/json', token, headers = {}, timeout = 30000 } = {}) {
    let response;
    try {
        response = await fetch(`${SUPABASE_URL}${path}`, {
            method,
            body: body === undefined || body instanceof Blob ? body : JSON.stringify(body),
            headers: {
                apikey: SUPABASE_KEY,
                ...(body !== undefined && { 'Content-Type': type }),
                ...(token && { Authorization: `Bearer ${token}` }),
                ...headers,
            },
            signal: AbortSignal.timeout(timeout),
        });
    } catch {
        // The request may or may not have reached the database. Callers that change things must check.
        const error = new Error('Could not reach the cookbook. Check your connection and try again.');
        error.uncertain = true;
        throw error;
    }
    const result = await response.json().catch(() => null);
    if (!response.ok) {
        const error = new Error(result?.msg || result?.message || result?.error_description || `Something went wrong (HTTP ${response.status}).`);
        error.status = response.status;
        error.code = result?.code ?? result?.error_code;
        error.hint = result?.hint ?? undefined; // the cookbook's own reason, such as revision_conflict
        try { error.details = JSON.parse(result?.details); } catch { error.details = result?.details; }
        throw error;
    }
    return result;
}

function saveSession(result) {
    session = {
        accessToken: result.access_token,
        refreshToken: result.refresh_token,
        expiresAt: Date.now() + result.expires_in * 1000,
    };
    storage.set(SESSION_KEY, session);
}

function clearSession() {
    session = null;
    storage.remove(SESSION_KEY);
}

async function refreshSession() {
    try {
        saveSession(await request('/auth/v1/token?grant_type=refresh_token', {
            method: 'POST', body: { refresh_token: session.refreshToken },
        }));
    } catch (error) {
        // A rejected token means signed out. A lost connection does not.
        if (error.status >= 400 && error.status < 500 && error.status !== 429) {
            clearSession();
            throw new Error(SIGN_IN_AGAIN);
        }
        throw error;
    }
}

async function accessToken() {
    if (!session) throw new Error(SIGN_IN_AGAIN);
    if (session.expiresAt - Date.now() < 60000) {
        refreshing ??= refreshSession().finally(() => { refreshing = undefined; });
        await refreshing;
    }
    return session.accessToken;
}

export const isSignedIn = () => Boolean(session);

// The signed-in person's id, read from their sign-in token. Used to keep each person's drafts apart.
export function userId() {
    try {
        const payload = session.accessToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
        return JSON.parse(atob(payload)).sub ?? 'unknown';
    } catch {
        return 'unknown';
    }
}

export async function signIn(email, password) {
    try {
        saveSession(await request('/auth/v1/token?grant_type=password', { method: 'POST', body: { email, password } }));
    } catch (error) {
        if (error.status === 400) throw new Error('That email or password is not right.');
        throw error;
    }
    let editors;
    try {
        editors = await request('/rest/v1/editors?select=user_id', { token: session.accessToken });
    } catch (error) {
        await signOut();
        throw error;
    }
    if (!editors.length) {
        await signOut();
        throw new Error('This account cannot edit the cookbook.');
    }
}

export async function signOut() {
    const token = session?.accessToken;
    clearSession();
    if (token) await request('/auth/v1/logout?scope=local', { method: 'POST', token }).catch(() => {});
}

// Reading never depends on being signed in. Signed-in editors read with their token, so they also
// see archived recipes. If the sign-in has run out, the public view is read instead.
export async function readRows(query) {
    let token;
    if (session) token = await accessToken().catch(() => undefined);
    return request(`/rest/v1/${query}`, { timeout: 8000, token });
}

// Calls one of the cookbook's database functions (create_recipe, save_recipe, archive_recipe, ...).
// These are the only way to change recipes. Each one checks who is calling and which revision they expect.
export async function callFunction(name, args) {
    return request(`/rest/v1/rpc/${name}`, { method: 'POST', body: args, token: await accessToken() });
}

// Changes rows and returns them. The database quietly skips rows you may not change,
// so an empty answer is treated as a failure.
export async function writeRows(query, method, body, prefer = 'return=representation') {
    const rows = await request(`/rest/v1/${query}`, {
        method, body, token: await accessToken(), headers: { Prefer: prefer },
    });
    if (!rows?.length) throw new Error('Nothing was changed. It may have been deleted, or you may need to sign in again.');
    return rows;
}

export const photoUrl = (name) => `${SUPABASE_URL}/storage/v1/object/public/${PHOTO_BUCKET}/${encodeURIComponent(name)}`;

// ---------- Suggested photos: a private bucket, seen only by the uploader, the recipe's steward and owners ----------
const SUGGESTED_BUCKET = 'suggested-photos';
const objectPath = (name) => name.split('/').map(encodeURIComponent).join('/');

export async function uploadSuggestedPhoto(name, blob) {
    await request(`/storage/v1/object/${SUGGESTED_BUCKET}/${objectPath(name)}`, {
        method: 'POST', body: blob, type: 'image/jpeg', token: await accessToken(), timeout: 60000,
        headers: { 'cache-control': 'max-age=3600' }, // a removed photo stays in caches at most an hour
    });
}

// The suggested photo itself, read with the signed-in person's own login (no shareable link is made).
export async function readSuggestedPhoto(name) {
    let response;
    try {
        response = await fetch(`${SUPABASE_URL}/storage/v1/object/authenticated/${SUGGESTED_BUCKET}/${objectPath(name)}`, {
            headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${await accessToken()}` }, signal: AbortSignal.timeout(30000),
        });
    } catch {
        throw new Error('Could not reach the cookbook. Check your connection and try again.');
    }
    if (!response.ok) throw new Error('This photo could not be shown.');
    return response.blob();
}

// Publishing: copies a suggested photo to the public bucket under the name the database gave it.
// A copy that is already there (from an earlier try) is fine: accepting checks it is the same file.
export async function publishSuggestedPhoto(from, to) {
    try {
        await request('/storage/v1/object/copy', {
            method: 'POST', token: await accessToken(), timeout: 60000,
            body: { bucketId: SUGGESTED_BUCKET, sourceKey: from, destinationBucket: PHOTO_BUCKET, destinationKey: to },
        });
    } catch (error) {
        if (!/already exists|Duplicate/i.test(error.message)) throw error;
    }
}

export async function uploadPhoto(name, blob) {
    await request(`/storage/v1/object/${PHOTO_BUCKET}/${encodeURIComponent(name)}`, {
        method: 'POST', body: blob, type: 'image/jpeg', token: await accessToken(), timeout: 60000,
        // One hour, not a year: on the free plan a removed photo can be served from caches until this runs out.
        headers: { 'cache-control': 'max-age=3600' },
    });
}

// Removes photos for good. Storage removes only files in a removal an owner approved; the database checks
// each one again (docs/photo-removal.md). Returns the names actually removed: anything else was skipped.
export async function removePhotos(bucket, names) {
    if (![PHOTO_BUCKET, SUGGESTED_BUCKET].includes(bucket)) throw new Error(`Unknown photo bucket ${bucket}`);
    const removed = await request(`/storage/v1/object/${bucket}`, {
        method: 'DELETE', body: { prefixes: names }, token: await accessToken(), timeout: 60000,
    });
    return (removed ?? []).map((object) => object.name);
}
