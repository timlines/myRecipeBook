// The ☰ menu, the … recipe menu, Settings and Keep Screen Awake, in a real browser (Chrome), against the
// stand-in Supabase. Skipped when Chrome is not installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chrome, runPage, SETUP } from './browser-harness.mjs';

const header = readFileSync(new URL('../index.html', import.meta.url), 'utf8').match(/<header class="top-bar">[\s\S]*?<\/header>/)[0];

const PAGE = (signedIn) => `<!DOCTYPE html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/css/styles.css">
${header}<main id="app" class="page"></main><script type="module">
${SETUP}
try {
    // A stand-in for the browser's Screen Wake Lock, so the test can see what the site asks for.
    const lockLog = [];
    let held = null;
    Object.defineProperty(navigator, 'wakeLock', { configurable: true, value: { request: async (type) => {
        const listeners = [];
        held = { type, released: false, addEventListener: (_, fn) => listeners.push(fn),
            release: async () => { held.released = true; lockLog.push('released'); }, drop: () => listeners.forEach((fn) => fn()) };
        lockLog.push('requested');
        return held;
    } } });
    ${signedIn ? '' : "localStorage.removeItem('recipes-session');"}
    useFake(fakeSupabase({ recipes: [row('cloud-biscuits', { title: 'Cloud Biscuits', notes: 'Brush with butter. More butter.' }), row('pie', { title: 'Apple Pie' }), row('chili', { title: "Mom's Chili", category: 'Desserts' })] }));
    const go = async (hash) => { location.hash = hash; await pause(400); };
    const texts = (selector) => [...document.querySelectorAll(selector)].map((node) => node.textContent.trim());
    const result = {};
    await import('/js/app.js');
    await pause(500);

    // Home: ☰ is there, no … , old editor bar gone, home search kept.
    result.homeActions = document.getElementById('page-actions').children.length;
    result.homeSearch = Boolean(document.querySelector('#app .search'));
    result.oldBar = Boolean(document.querySelector('.editor-bar'));

    // ☰ drawer before any recipe was opened.
    document.getElementById('menu-button').click();
    await pause();
    result.drawerOpen = document.getElementById('menu-button').getAttribute('aria-expanded');
    result.emptyNote = texts('.drawer-empty').join();
    result.drawerRows = texts('.drawer .menu-row');
    result.newButton = Boolean(document.querySelector('.drawer-bottom a[href="#/new"]'));
    result.drawerTitleHref = document.querySelector('.drawer-title')?.getAttribute('href');
    const search = document.querySelector('.drawer-search');
    type(search, 'pie');
    result.matches = texts('.drawer .drawer-list a');
    document.querySelector('.drawer-backdrop').click();
    await pause();
    result.drawerClosed = !document.querySelector('.drawer');

    // A recipe: the … menu, recent, pin, find, screen awake.
    await go('#cloud-biscuits');
    result.backLink = Boolean(document.querySelector('.back-link'));
    // ☰ and … stay on screen after scrolling down a long page.
    document.body.style.minHeight = '4000px';
    window.scrollTo(0, 2000);
    await pause(100);
    const inView = (node) => { const box = node.getBoundingClientRect(); return box.top >= 0 && box.bottom <= innerHeight; };
    result.buttonsAfterScroll = [inView(document.getElementById('menu-button')), inView(document.getElementById('page-actions-button'))];
    window.scrollTo(0, 0);
    document.body.style.minHeight = '';
    result.lockAfterOpen = [...lockLog];
    result.sun = [document.querySelector('.awake-button').classList.contains('on'), document.querySelector('.awake-button').getAttribute('aria-label')];
    const more = document.getElementById('page-actions-button');
    more.click();
    await pause();
    result.actions = texts('.actions-menu button');
    buttonIn(document.querySelector('.actions-menu'), 'Pin').click();
    await pause();
    result.toast = texts('.toast').join();
    more.click(); await pause();
    buttonIn(document.querySelector('.actions-menu'), 'Find in recipe').click();
    await pause();
    type(document.querySelector('.find-bar input'), 'butter');
    await pause();
    result.found = document.querySelectorAll('mark.found').length;
    result.findCount = document.querySelector('.find-count').textContent;
    document.querySelector('.find-bar [aria-label="Close find"]').click();
    result.marksAfterClose = document.querySelectorAll('mark.found').length;

    // The browser drops the lock (another app): it comes back when the page is visible again.
    held.drop();
    document.dispatchEvent(new Event('visibilitychange'));
    await pause(100);
    result.lockAfterReturn = lockLog.filter((entry) => entry === 'requested').length;

    // Leaving the recipe releases the lock.
    await go('#');
    result.lockAfterLeave = lockLog.at(-1);

    document.getElementById('menu-button').click();
    await pause();
    result.pinned = texts('.drawer h2.drawer-label');
    result.pinnedFirst = texts('.drawer .drawer-list a')[0];
    document.querySelector('.drawer-backdrop').click();

    // Settings: turn keep-awake off, then a recipe asks for nothing.
    await go('#/settings');
    result.settingsTitle = document.querySelector('#app h1').textContent;
    result.timerChoices = texts('.timer-choices .choice');
    result.account = texts('.settings-card')[1];
    const toggle = document.querySelector('.switch-row input');
    toggle.click();
    result.saved = JSON.parse(localStorage.getItem('recipes-settings'));
    const before = lockLog.length;
    await go('#pie');
    result.requestsWhenOff = lockLog.length - before;
    result.sunWhenOff = document.querySelector('.awake-button').classList.contains('on');
    document.querySelector('.awake-button').click(); // the sun turns it back on
    await pause(200);
    result.savedAfterSun = JSON.parse(localStorage.getItem('recipes-settings')).keepAwake;
    result.sunAfterTap = document.querySelector('.awake-button').classList.contains('on');
    ${signedIn ? `
    more.isConnected; document.getElementById('page-actions-button').click(); await pause();
    result.editorActions = texts('.actions-menu button');` : ''}
    await report(result);
} catch (error) { report({ error: String(error.stack ?? error) }); }
</script>`;

const run = (name, signedIn, check) => test(name, { skip: !chrome && 'Chrome not found', timeout: 45000 }, async () => {
    const r = await runPage(PAGE(signedIn), { timeout: 40000 });
    assert.equal(r.error, undefined, r.error);
    check(r);
});

run('Navigation for a family visitor: ☰ drawer, … actions, find, pins, recent, Settings, screen awake', false, (r) => {
    assert.equal(r.homeActions, 0);
    assert.equal(r.homeSearch, true);
    assert.equal(r.oldBar, false);
    assert.equal(r.drawerOpen, 'true');
    assert.match(r.emptyNote, /appear here/);
    assert.ok(r.drawerRows.includes('All recipes (3)'));
    assert.ok(r.drawerRows.includes('Sign in to edit'));
    assert.ok(!r.drawerRows.includes('Archive'));
    assert.equal(r.newButton, false);
    assert.deepEqual(r.matches, ['Apple Pie']);
    assert.equal(r.drawerClosed, true);
    assert.equal(r.drawerTitleHref, '#');
    assert.equal(r.backLink, false);
    assert.deepEqual(r.buttonsAfterScroll, [true, true]);
    assert.deepEqual(r.lockAfterOpen, ['requested']);
    assert.deepEqual(r.sun, [true, 'Keep screen awake: on']);
    assert.deepEqual(r.actions, ['Pin', 'Find in recipe', 'Share']);
    assert.match(r.toast, /Pinned/);
    assert.equal(r.found, 2);
    assert.equal(r.findCount, '1 of 2');
    assert.equal(r.marksAfterClose, 0);
    assert.equal(r.lockAfterReturn, 2);
    assert.equal(r.lockAfterLeave, 'released');
    assert.deepEqual(r.pinned, ['Pinned']); // the pinned recipe is not repeated under Recent
    assert.equal(r.pinnedFirst, 'Cloud Biscuits');
    assert.equal(r.settingsTitle, 'Settings');
    assert.deepEqual(r.timerChoices, ['15 minutes', '30 minutes', '1 hour', '2 hours', 'Never']);
    assert.match(r.account, /Sign in/);
    assert.deepEqual(r.saved, { keepAwake: false, awakeMinutes: 60 });
    assert.equal(r.requestsWhenOff, 0);
    assert.equal(r.sunWhenOff, false);
    assert.equal(r.savedAfterSun, true);
    assert.equal(r.sunAfterTap, true);
});

run('Navigation for an editor: More, New recipe and the editing actions', true, (r) => {
    assert.ok(r.drawerRows.includes('Archive') && r.drawerRows.includes('Manage'));
    assert.ok(!r.drawerRows.includes('Sign in to edit'));
    assert.equal(r.newButton, true);
    assert.match(r.account, /Sign out/);
    assert.deepEqual(r.editorActions, ['Pin', 'Find in recipe', 'Share', 'Edit recipe', 'New recipe', 'Archive']);
});
