// Change password in Settings (signed-in people only), in a real browser against the stand-in Supabase.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chrome, runPage, SETUP } from './browser-harness.mjs';

const PAGE = `<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/css/styles.css">
<main id="app" class="page"></main><script type="module">
${SETUP}
try {
    useFake(fakeSupabase({ me: { person: 'jess', owner: false, name: 'Jess' }, recipes: [row('rolls', { title: 'Hot Rolls' })] }));
    location.hash = '#/settings';
    await import('/js/app.js');
    await pause(600);
    const form = document.querySelector('.password-form');
    const [first, again] = form.querySelectorAll('input');
    const submit = async (a, b) => { first.value = a; again.value = b; form.requestSubmit(); await pause(400); return form.querySelector('[role=status]').textContent; };
    const result = {
        short: await submit('abc', 'abc'),
        mismatch: await submit('apple-pie-2026', 'apple-pie-2025'),
        changedBefore: fake.changedPassword ?? null,
        ok: await submit('apple-pie-2026', 'apple-pie-2026'),
        changed: fake.changedPassword,
        cleared: first.value === '' && again.value === '',
    };
    // Signed out: no password form.
    const { signOut } = await import('/js/supabase.js');
    await signOut();
    const { forgetBook } = await import('/js/book.js');
    forgetBook();
    location.hash = '#/'; await pause(300); location.hash = '#/settings'; await pause(600);
    result.visitorForm = document.querySelectorAll('.password-form').length;
    report(result);
} catch (error) {
    report({ error: String(error && error.stack || error) });
}
</script>`;

test('Signed-in people can change their password in Settings; visitors see no form', { skip: !chrome && 'Chrome is not installed' }, async () => {
    const r = await runPage(PAGE, { width: 390 });
    assert.equal(r.error, undefined, r.error);
    assert.equal(r.short, 'Use at least 8 characters.');
    assert.equal(r.mismatch, 'The two passwords don’t match.');
    assert.equal(r.changedBefore, null, 'nothing sent before it is right');
    assert.equal(r.ok, 'Password changed. Use it next time you sign in.');
    assert.equal(r.changed, 'apple-pie-2026');
    assert.equal(r.cleared, true);
    assert.equal(r.visitorForm, 0);
});
