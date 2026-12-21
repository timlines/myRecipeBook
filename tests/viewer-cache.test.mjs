// Codex HIGH-04: the book is read again when someone signs in, signs out or switches accounts,
// so the Archive page is never empty for an editor because a visitor's copy was cached.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const stored = new Map(); // starts signed out
globalThis.localStorage = { getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => stored.set(key, value), removeItem: (key) => stored.delete(key) };
const { fakeSupabase } = await import('./fake-supabase.mjs');
const { loadBook, toRow } = await import('../js/book.js');
const { signIn, signOut } = await import('../js/supabase.js');

const recipe = (id) => ({ id, title: id, chef: '', category: 'Breads', yield: '', photo: '', sourceUrl: '', notes: '',
    ingredientGroups: [], instructions: [], needsReview: [] });

test('Visitor first, then sign in: the archived recipe appears at once; sign out: it is hidden again', async () => {
    const fake = fakeSupabase({ recipes: [toRow(recipe('pie')), toRow(recipe('old-pie'))] });
    fake.find('old-pie').archived_at = '2026-12-21T00:00:00Z';
    globalThis.fetch = fake.fetch;

    const asVisitor = await loadBook();
    assert.deepEqual(asVisitor.archived, []);
    assert.ok(!asVisitor.takenIds.has('old-pie'));

    await signIn('kaylee@example.com', 'right'); // no forgetBook() here, exactly like the app's sign-in page
    const asEditor = await loadBook();
    assert.deepEqual(asEditor.archived.map(({ recipe: r }) => r.id), ['old-pie']);
    assert.ok(asEditor.takenIds.has('old-pie'));

    await signOut();
    const afterSignOut = await loadBook();
    assert.deepEqual(afterSignOut.archived, []);
});
