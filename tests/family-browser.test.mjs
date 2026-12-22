// Family editing in a real browser (Chrome), against the stand-in Supabase: a family member suggests a change
// to a recipe they don't look after and edits their own; an owner accepts. Skipped when Chrome is not installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chrome, runPage, SETUP } from './browser-harness.mjs';

const header = readFileSync(new URL('../index.html', import.meta.url), 'utf8').match(/<header class="top-bar">[\s\S]*?<\/header>/)[0];

const PAGE = `<!DOCTYPE html><meta name="viewport" content="width=device-width"><link rel="stylesheet" href="/css/styles.css">
${header}<main id="app" class="page"></main><script type="module">
${SETUP}
try {
    window.prompt = () => 'Not this time';
    useFake(fakeSupabase({ me: { person: 'jess', owner: false, name: 'Jess' },
        recipes: [row('pancakes', { title: 'Pancakes' }), row('jam', { title: 'Jess Jam', steward_id: 'jess', chef: 'Grandma', added_by: 'Jess' })] }));
    const { forgetBook } = await import('/js/book.js');
    const go = async (hash) => { location.hash = hash; await pause(500); };
    const actions = async () => {
        document.getElementById('page-actions-button').click();
        await pause();
        const rows = [...document.querySelectorAll('.actions-menu button')].map((node) => node.textContent.trim());
        document.querySelector('.actions-backdrop').click();
        return rows;
    };
    const texts = (selector) => [...document.querySelectorAll(selector)].map((node) => node.textContent.trim());
    const result = {};
    await import('/js/app.js');
    await pause(500);

    // A recipe Jess doesn't look after: Suggest, not Edit or Archive. Her own recipe: Edit and Archive.
    await go('#pancakes');
    result.othersMenu = await actions();
    await go('#jam');
    result.ownMenu = await actions();

    // Opening Edit on someone else's recipe gives the suggestion form; sending one changes nothing in the book.
    await go('#/edit/pancakes');
    let form = document.querySelector('form');
    result.formTitle = form.querySelector('h1').textContent;
    result.formButton = form.querySelector('button.primary').textContent;
    result.noArchive = !buttonIn(form, 'Archive recipe');
    result.noPhotoField = ![...form.querySelectorAll('label')].some((label) => /photo/i.test(label.textContent));
    // Someone else changes the recipe meanwhile: "Start again" keeps it a suggestion (Codex MEDIUM-02).
    fake.personEdits('pancakes', { notes: 'Changed meanwhile' });
    type(notesOf(form), 'My idea');
    form.querySelector('button.primary').click();
    await pause(700);
    buttonIn(form, 'Start again from the latest version').click();
    await pause(700);
    form = document.querySelector('form');
    result.restarted = [form.querySelector('h1').textContent, form.querySelector('button.primary').textContent];
    fake.personEdits('pancakes', { notes: '' });
    forgetBook();
    await go('#pancakes');
    await go('#/edit/pancakes');
    form = document.querySelector('form');
    // Sending it unchanged is refused with a plain explanation.
    form.querySelector('button.primary').click();
    await pause(500);
    result.unchanged = form.querySelector('.problem:not(:empty)')?.textContent;
    type(notesOf(form), 'Use buttermilk.');
    type([...form.querySelectorAll('textarea')].at(-1), 'Grandma always did');
    form.querySelector('button.primary').click();
    await pause(700);
    result.afterSend = location.hash;
    result.toast = texts('.toast').join();
    result.stored = fake.suggestions.map((s) => [s.recipe_id, s.author_name, s.proposed.notes, s.note, s.status]);
    result.recipeUnchanged = fake.find('pancakes').notes;
    // On the recipe, Jess sees her suggestion with Withdraw, and no Accept.
    result.section = texts('#suggestions h2');
    result.summary = document.querySelector('#suggestions .suggestion-head').textContent;
    result.jessButtons = texts('#suggestions .suggestion button');
    result.jessDot = document.getElementById('menu-button').classList.contains('has-news');

    // Kaylee (an owner) signs in on this device: the ☰ dot, the drawer count, and Accept.
    fake.me = { person: 'kaylee', owner: true, name: 'Kaylee' };
    forgetBook();
    await go('#');
    await go('#pancakes');
    result.ownerDot = document.getElementById('menu-button').classList.contains('has-news');
    document.getElementById('menu-button').click();
    await pause();
    result.drawerSuggestions = document.querySelector('.drawer a[href="#/suggestions"]')?.getAttribute('aria-label');
    result.manage = Boolean(document.querySelector('.drawer a[href="#/manage"]'));
    document.querySelector('.drawer-backdrop').click();
    result.ownerButtons = texts('#suggestions .suggestion button');
    buttonIn(document.querySelector('#suggestions .suggestion'), 'Accept').click();
    await pause(800);
    result.accepted = [fake.find('pancakes').notes, fake.suggestions[0].status, fake.suggestions[0].decided_by_name];
    result.pageNotes = document.querySelector('.notes')?.textContent;
    result.earlier = texts('.suggestion-history summary');

    // A second suggestion, declined from the Suggestions page with a note.
    fake.me = { person: 'jess', owner: false, name: 'Jess' };
    forgetBook();
    await go('#/suggest/pancakes');
    form = document.querySelector('form');
    type(notesOf(form), 'Use buttermilk. Double it.');
    form.querySelector('button.primary').click();
    await pause(700);
    fake.me = { person: 'kaylee', owner: true, name: 'Kaylee' };
    forgetBook();
    await go('#/suggestions');
    result.waiting = texts('.suggestions-page .suggestion-recipe');
    // The photo changes after the suggestion was made: the comparison still shows only the notes (Codex review 3).
    fake.find('pancakes').photo = 'upload-new.jpg';
    forgetBook();
    await go('#/');
    await go('#/suggestions');
    document.querySelector('.suggestions-page details')?.setAttribute('open', '');
    await pause();
    result.compared = document.querySelector('.suggestions-page .suggested')?.textContent ?? '';
    buttonIn(document.querySelector('.suggestions-page .suggestion'), 'Decline').click();
    await pause(800);
    result.declined = [fake.suggestions[0].status, fake.suggestions[0].decision_note, fake.find('pancakes').notes];
    result.nothingWaiting = texts('.suggestions-page .hint')[0];

    // Visitors never ask for suggestions.
    const { signOut } = await import('/js/supabase.js');
    await signOut();
    forgetBook();
    fake.log.length = 0;
    await go('#');
    await go('#pancakes');
    result.visitorAsked = fake.log.filter((line) => line.includes('suggestions') || line.includes('my_rights') || line.includes('steward_id'));
    await go('#jam');
    result.credit = texts('.chef, .added-by');
    result.visitorSection = Boolean(document.getElementById('suggestions'));
    report(result);
} catch (error) {
    report({ error: String(error && error.stack || error) });
}
</script>`;

test("Family: suggest on others' recipes, edit your own; owners accept or decline", { skip: !chrome && 'Chrome is not installed' }, async () => {
    const r = await runPage(PAGE, { width: 390, timeout: 40000 });
    assert.equal(r.error, undefined, r.error);
    assert.deepEqual(r.othersMenu, ['Pin', 'Find in recipe', 'Share', 'Suggest a change', 'New recipe']);
    assert.deepEqual(r.ownMenu, ['Pin', 'Find in recipe', 'Share', 'Edit recipe', 'New recipe', 'Archive']);
    assert.equal(r.formTitle, 'Suggest a change: Pancakes');
    assert.equal(r.formButton, 'Send suggestion');
    assert.equal(r.noArchive, true);
    assert.equal(r.noPhotoField, true);
    assert.deepEqual(r.restarted, ['Suggest a change: Pancakes', 'Send suggestion']);
    assert.match(r.unchanged, /same as the recipe/);
    assert.equal(r.afterSend, '#pancakes');
    assert.match(r.toast, /Suggestion sent/);
    assert.deepEqual(r.stored, [['pancakes', 'Jess', 'Use buttermilk.', 'Grandma always did', 'open']]);
    assert.equal(r.recipeUnchanged, '');
    assert.deepEqual(r.section, ['Suggestions (1)']);
    assert.match(r.summary, /^Jess suggested notes ·/);
    assert.deepEqual(r.jessButtons, ['Withdraw']);
    assert.equal(r.jessDot, false);
    assert.equal(r.ownerDot, true);
    assert.equal(r.drawerSuggestions, 'Suggestions, 1 waiting for you');
    assert.equal(r.manage, true);
    assert.deepEqual(r.ownerButtons, ['Accept', 'Decline']);
    assert.deepEqual(r.accepted, ['Use buttermilk.', 'accepted', 'Kaylee']);
    assert.equal(r.pageNotes, 'Use buttermilk.');
    assert.deepEqual(r.earlier, ['Earlier suggestions']);
    assert.deepEqual(r.waiting, ['Pancakes']);
    assert.match(r.compared, /Notes/);
    assert.doesNotMatch(r.compared, /Photo/, 'no photo change shown: accepting keeps the photo');
    assert.deepEqual(r.declined, ['declined', 'Not this time', 'Use buttermilk.']);
    assert.match(r.nothingWaiting, /Nothing waiting/);
    assert.deepEqual(r.visitorAsked, []);
    assert.equal(r.visitorSection, false);
    assert.deepEqual(r.credit, ['By Grandma', 'Added by Jess']);
});
