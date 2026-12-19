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
        throw new Error('Could not reach the cookbook. Check your connection and try again.');
    }
    const result = await response.json().catch(() => null);
    if (!response.ok) {
        const error = new Error(result?.msg || result?.message || result?.error_description || `Something went wrong (HTTP ${response.status}).`);
        error.status = response.status;
        error.code = result?.code ?? result?.error_code;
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

// Reading never depends on being signed in.
export const readRows = (query) => request(`/rest/v1/${query}`, { timeout: 8000 });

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

export async function uploadPhoto(name, blob) {
    await request(`/storage/v1/object/${PHOTO_BUCKET}/${encodeURIComponent(name)}`, {
        method: 'POST', body: blob, type: 'image/jpeg', token: await accessToken(), timeout: 60000,
        headers: { 'cache-control': 'max-age=31536000' },
    });
}

export async function deletePhoto(name) {
    await request(`/storage/v1/object/${PHOTO_BUCKET}/${encodeURIComponent(name)}`, { method: 'DELETE', token: await accessToken() });
}
