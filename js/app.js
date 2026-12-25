// Single-page cookbook. The URL hash decides what to show:
//   (no hash)         -> recipe gallery with search and categories
//   #cloud-biscuits   -> that recipe's details
//   #/settings        -> this device's settings (everyone)
//   #/secret/spacos   -> a secret recipe, found only by searching its exact word (data/surprises.json)
//   #/new, #/edit/cloud-biscuits, #/manage, #/archive, #/login -> pages for the cookbook's editors
// ☰ (top left, every page) and … (top right, recipe pages) are in nav.js.
// Hash links work on any static host (Vercel included) with no server routing,
// and the browser's Back button returns to the gallery for free.
import { archivePage } from './archive.js';
import { canManage, forgetBook, isEditor, isOwner, loadBook, photoSource, waitingForMe } from './book.js';
import { button, element, link } from './dom.js';
import { loginPage, recipeForm } from './editor.js';
import { managePage } from './manage.js';
import { BATCH_CHOICES, batchLabel, scaledIngredient, scaledYield } from './scale.js';
import { findRecipes } from './search.js';
import { awakeButton, closeDrawer, closeFind, icon, openDrawer, recipeActions, rememberRecent } from './nav.js';
import { removeCover, showCover } from './cover.js';
import { settingsPage } from './settings.js';
import { suggestionsPage, suggestionsSection } from './suggestions.js';
import { findSecret, loadSurprises, splashLine } from './surprises.js';
import { achievementCard, recordSecret } from './ghost.js';
import { whatsNewPage } from './whats-new.js';
import { aboutPage } from './about.js';
import { loadOriginals, originalFor, recipeBoxSection } from './recipe-box.js';
import { isSignedIn } from './supabase.js';
import { keepAwakeOnRecipe, stopKeepingAwake } from './wake-lock.js';

const SITE_NAME = "Kaylee's Recipes";

const container = document.getElementById('app');
const pageActions = document.getElementById('page-actions') ?? element('div'); // absent only in some tests
let currentBook = null;
const filters = { text: '', category: '' }; // remembered when returning from a recipe
let visit = 0; // counts page changes, so a slow page cannot replace a newer one
let shownPages = 0; // the cover greets only a visit that starts on the home page

// The recipe's photo, or its first letter when there is no photo or it fails to load.
function cardPhoto(recipe) {
    const placeholder = element('div', recipe.title.charAt(0).toUpperCase(), 'photo-placeholder');
    placeholder.setAttribute('aria-hidden', 'true');
    if (!recipe.photo) return placeholder;

    const photo = element('img');
    photo.alt = ''; // decorative here: the title below names the recipe
    photo.loading = 'lazy';
    photo.addEventListener('error', () => photo.replaceWith(placeholder));
    photo.src = photoSource(recipe.photo);
    return photo;
}

function recipeCard(recipe) {
    const card = link(undefined, `#${encodeURIComponent(recipe.id)}`, 'card');
    card.append(cardPhoto(recipe), element('h2', recipe.title, 'card-title'));
    const item = element('li');
    item.append(card);
    return item;
}

// When Supabase can't be reached, the site shows the saved copy and says how old it is.
// (Sign in, Add a recipe, Archive and Manage moved to the ☰ menu.)
function savedCopyNotice(book) {
    if (book.live) return '';
    const date = book.builtAt && new Date(book.builtAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
    const notice = element('p', `Showing a saved copy${date ? ` from ${date}` : ''}. Recent changes may be missing, and editing is unavailable right now.`, 'saved-copy');
    notice.setAttribute('role', 'status');
    return notice;
}

function renderGallery(book) {
    const { categories, recipes } = book;
    if (!categories.includes(filters.category)) filters.category = ''; // it may have been renamed
    const search = element('input', undefined, 'search');
    search.type = 'search';
    search.placeholder = 'Search recipes or ingredients';
    search.setAttribute('aria-label', 'Search recipes or ingredients');
    search.value = filters.text;

    const sections = element('div', undefined, 'sections');
    const message = element('p', undefined, 'status');
    message.setAttribute('role', 'status');
    // A family line in pencil under the search, a different one each visit.
    const splash = element('p', undefined, 'splash');
    splashLine().then((line) => { splash.textContent = line; });
    // A secret recipe shows only for its exact word, above everything else, and is never counted.
    const secretSpot = element('div', undefined, 'secret-spot');
    let secrets = [];
    loadSurprises().then((surprises) => { secrets = surprises.secrets; if (filters.text) showMatches(); });

    // The book reads like a cookbook: a heading per category, its recipes under it.
    function showMatches() {
        const secret = findSecret(secrets, filters.text);
        secretSpot.replaceChildren();
        if (secret) {
            const card = link(undefined, `#/secret/${encodeURIComponent(secret.id)}`, `card secret-card theme-${secret.theme ?? 'classified'}`);
            card.append(element('div', '?', 'photo-placeholder'), element('h2', secret.title, 'card-title'));
            const item = element('li');
            item.append(card);
            const list = element('ul', undefined, 'gallery');
            list.append(item);
            secretSpot.append(element('p', 'You found a secret recipe!', 'secret-found'), list);
        }
        const matches = findRecipes(recipes, filters);
        const order = [...categories, ...new Set(matches.map((recipe) => recipe.category).filter((name) => !categories.includes(name)))];
        sections.replaceChildren(...order.flatMap((name) => {
            const inSection = matches.filter((recipe) => recipe.category === name);
            if (!inSection.length) return [];
            const section = element('section', undefined, 'book-section');
            const heading = element('h2', undefined, 'section-heading');
            heading.append(element('span', name), element('span', `${inSection.length} ${inSection.length === 1 ? 'recipe' : 'recipes'}`, 'section-count'));
            const list = element('ul', undefined, 'gallery');
            list.append(...inSection.map(recipeCard));
            section.append(heading, list);
            return [section];
        }));
        message.textContent = matches.length || secret ? '' : 'No recipes found.';
    }

    // Categories live behind a small button in the search box; the chosen one shows as a chip there.
    // Empty categories are left out so every choice leads somewhere.
    const used = [...new Set([...categories, ...recipes.map((recipe) => recipe.category)])]
        .filter((name) => recipes.some((recipe) => recipe.category === name));
    const box = element('div', undefined, 'search-box');
    const pick = button(undefined, 'category-button');
    pick.setAttribute('aria-haspopup', 'true');
    pick.setAttribute('aria-expanded', 'false');
    const menu = element('div', undefined, 'category-menu');
    menu.setAttribute('role', 'menu');
    menu.setAttribute('aria-label', 'Categories');
    menu.hidden = true;

    // The button shows the chosen category's icon in olive, or the plain filter icon for All.
    function showChip() {
        pick.replaceChildren(icon(filters.category || 'filter'));
        pick.classList.toggle('chosen', Boolean(filters.category));
        pick.setAttribute('aria-label', filters.category ? `Category: ${filters.category}. Change category` : 'Choose a category');
        pick.title = filters.category || 'Choose a category';
    }
    function closeMenu() {
        menu.hidden = true;
        pick.setAttribute('aria-expanded', 'false');
        document.removeEventListener('pointerdown', outside);
    }
    function outside(event) {
        if (!box.contains(event.target)) closeMenu();
    }
    function choose(name) {
        filters.category = name;
        closeMenu();
        showChip();
        showMatches();
    }
    for (const name of ['', ...used]) {
        const count = name ? recipes.filter((recipe) => recipe.category === name).length : recipes.length;
        const row = button(undefined, 'category-option', () => choose(name));
        row.dataset.category = name;
        row.setAttribute('role', 'menuitemradio');
        row.setAttribute('aria-checked', String(filters.category === name));
        row.append(icon(name || 'All recipes'), element('span', name || 'All recipes'), element('span', String(count), 'section-count'));
        menu.append(row);
    }
    pick.addEventListener('click', () => {
        if (!menu.hidden) return closeMenu();
        for (const row of menu.children) row.setAttribute('aria-checked', String(row.dataset.category === filters.category));
        menu.hidden = false;
        pick.setAttribute('aria-expanded', 'true');
        document.addEventListener('pointerdown', outside);
        menu.querySelector('[aria-checked="true"]')?.focus();
    });
    menu.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') { closeMenu(); pick.focus(); }
    });
    box.append(pick, search, menu);
    showChip();

    search.addEventListener('input', () => {
        filters.text = search.value;
        showMatches();
    });

    showMatches();
    document.title = SITE_NAME;
    container.replaceChildren(element('h1', 'Recipes', 'visually-hidden'), savedCopyNotice(book), box, splash, secretSpot, message, sections);
    if (shownPages === 1 && !filters.text && !filters.category) {
        showCover(container, () => setTimeout(() => search.focus({ preventScroll: true }), 450));
    }
}

// Batch size: ½×, 1×, 2×, 3× or any other number. View only, and back to 1× each time a recipe opens.
function batchControl(onChange) {
    const box = element('div', undefined, 'batch');
    box.setAttribute('role', 'group');
    box.setAttribute('aria-label', 'Batch size');
    box.append(element('span', 'Batch', 'batch-label'));
    const other = element('input', undefined, 'batch-other');
    Object.assign(other, { type: 'number', min: '0.25', max: '20', step: '0.25', inputMode: 'decimal', placeholder: 'other' });
    other.setAttribute('aria-label', 'Other batch size, for example 1.5');
    const choices = BATCH_CHOICES.map((factor) => {
        const choice = button(batchLabel(factor), 'batch-choice', () => { other.value = ''; pick(factor); });
        choice.dataset.factor = factor;
        return choice;
    });
    function pick(factor) {
        for (const choice of choices) choice.setAttribute('aria-pressed', String(Number(choice.dataset.factor) === factor));
        other.classList.toggle('chosen', !BATCH_CHOICES.includes(factor));
        onChange(factor);
    }
    other.addEventListener('input', () => {
        const factor = Number(other.value);
        if (factor >= 0.25 && factor <= 20) pick(factor);
        else if (!other.value) pick(1);
    });
    box.append(...choices, other);
    pick(1);
    return box;
}

function ingredientSection(groups, onBatch) {
    const section = element('section');
    const lists = element('div');
    function show(factor) {
        lists.replaceChildren();
        for (const group of groups) {
            if (group.name) lists.append(element('h3', group.name));
            const list = element('ul', undefined, 'ingredients');
            list.append(...group.ingredients.map((ingredient) => element('li', scaledIngredient(ingredient, factor))));
            lists.append(list);
        }
        onBatch(factor);
    }
    section.append(element('h2', 'Ingredients'), batchControl(show), lists);
    return section;
}

// secret: a recipe from data/surprises.json. Same page, but no menu actions and not added to Recent.
function renderRecipe(recipe, book, { secret = false } = {}) {

    const header = element('header', undefined, 'recipe-header');
    header.append(element('h1', recipe.title));
    if (recipe.chef) header.append(element('p', `By ${recipe.chef}`, 'chef'));
    // Who put it in the book, from their account (apart from "By", which credits the recipe's cook).
    if (recipe.addedBy && recipe.addedBy !== recipe.chef) header.append(element('p', `Added by ${recipe.addedBy}`, 'added-by'));
    const yieldLine = element('p', undefined, 'yield');
    if (recipe.yield) header.append(yieldLine);

    const article = element('article', undefined, 'recipe');
    article.append(header);
    if (secret) {
        // Each secret has its own look (css: "Secret recipes"), and a stamp across the top of the page.
        const theme = recipe.theme ?? 'classified';
        document.body.dataset.secret = theme;
        article.classList.add('secret-recipe');
        const stamp = element('div', recipe.stamp ?? 'Secret', 'secret-stamp');
        header.prepend(stamp);
        header.append(element('p', 'A secret recipe. Shh.', 'secret-found'));
    }

    if (recipe.photo) {
        const photo = element('img', undefined, 'photo');
        photo.alt = recipe.title;
        photo.addEventListener('error', () => photo.remove());
        photo.src = photoSource(recipe.photo);
        article.append(photo);
    }

    const instructions = element('section');
    const stepList = element('ol', undefined, 'steps');
    stepList.append(...recipe.instructions.map((step) => element('li', step)));
    instructions.append(element('h2', 'Instructions'), recipe.instructions.length ? stepList : element('p', 'No directions yet.'));
    article.append(ingredientSection(recipe.ingredientGroups, (factor) => {
        yieldLine.textContent = `Yield: ${scaledYield(recipe.yield, factor)}${factor === 1 ? '' : ` (${batchLabel(factor)} batch)`}`;
    }), instructions);

    if (recipe.notes) {
        const notes = element('section');
        notes.append(element('h2', 'Notes'), element('p', recipe.notes, 'notes'));
        article.append(notes);
    }
    if (/^https?:\/\//i.test(recipe.sourceUrl)) { // never link to anything but a web page
        const source = link('Original recipe', recipe.sourceUrl);
        source.rel = 'noopener noreferrer';
        article.append(source);
    }

    // From the Recipe Box: the original recipe, if there is a picture of one. Added when the list arrives, just above
    // the suggestions (or last), and only if this recipe is still the one on screen.
    const recipeBoxSpot = document.createComment('recipe box');
    article.append(recipeBoxSpot);
    if (!secret) {
        loadOriginals().then((originals) => {
            const section = recipeBoxSection(recipe, originalFor(originals, recipe.id));
            if (section && recipeBoxSpot.isConnected) recipeBoxSpot.replaceWith(section);
        });
    }

    if (isEditor(book) && !secret) { // secret recipes are not in the cookbook, so nothing to suggest
        const suggestions = suggestionsSection(recipe, book, showCurrentPage);
        if (suggestions) article.append(suggestions);
    }

    document.title = `${recipe.title} | ${SITE_NAME}`;
    container.replaceChildren(savedCopyNotice(book), article);
    // Keep Screen Awake: a sun beside … shows it (filled while the screen is kept on) and switches it.
    const sun = awakeButton();
    if (secret) {
        pageActions.replaceChildren(sun.button);
    } else {
        pageActions.replaceChildren(sun.button, recipeActions({ recipe, book, article, onChanged: showCurrentPage }));
        rememberRecent(recipe.id);
    }
    keepAwakeOnRecipe(sun.show);
}

function renderError(message) {
    const box = element('div', undefined, 'error');
    box.setAttribute('role', 'alert');
    box.append(element('p', 'Sorry, something could not be loaded.'), element('p', message),
        link('Back to all recipes', '#', 'back-link'));
    container.replaceChildren(box);
}

function findRecipe(book, id) {
    const recipe = book.recipes.find((item) => item.id === id);
    if (!recipe) throw new Error(`There is no recipe called "${id}".`);
    return recipe;
}

function renderEditorPage(route, book) {
    if (!book.live) throw new Error('Editing is unavailable right now. Please try again later.');
    if (!isSignedIn()) return container.replaceChildren(loginPage(showCurrentPage));
    const [, page, id] = route.split('/');
    if (page === 'login') location.hash = '#';
    else if (page === 'new') container.replaceChildren(recipeForm(book));
    else if (page === 'edit') {
        const recipe = findRecipe(book, id);
        // Someone who can't change this recipe gets the suggestion form instead.
        container.replaceChildren(recipeForm(book, recipe, { suggest: !canManage(book, recipe) }));
    } else if (page === 'suggest') container.replaceChildren(recipeForm(book, findRecipe(book, id), { suggest: true }));
    else if (page === 'suggestions') container.replaceChildren(suggestionsPage(book, showCurrentPage));
    else if (page === 'manage') {
        if (!isOwner(book)) throw new Error('Only Kaylee or Tim can manage categories.');
        container.replaceChildren(managePage(book, showCurrentPage));
    }
    else if (page === 'archive') container.replaceChildren(archivePage(book, showCurrentPage));
    else throw new Error('There is no page here.');
    document.title = SITE_NAME;
}

async function showCurrentPage() {
    const thisVisit = visit += 1;
    try {
        const route = decodeURIComponent(location.hash.slice(1));
        const book = await loadBook();
        if (thisVisit !== visit) return;
        currentBook = book;
        // Leaving a page closes its menus and lets the screen sleep again.
        shownPages += 1;
        removeCover();
        closeDrawer();
        closeFind();
        stopKeepingAwake();
        pageActions.replaceChildren();
        // A dot on ☰ when suggestions are waiting for this person.
        document.getElementById('menu-button')?.classList.toggle('has-news', isEditor(book) && waitingForMe(book).length > 0);
        delete document.body.dataset.secret; // a secret recipe's look ends when you leave it
        if (!route) renderGallery(book);
        else if (route === '/settings') {
            container.replaceChildren(settingsPage(book, showCurrentPage));
            document.title = `Settings | ${SITE_NAME}`;
        } else if (route === '/about') {
            container.replaceChildren(aboutPage());
            document.title = `About This Cookbook | ${SITE_NAME}`;
        } else if (route === '/whats-new') {
            const page = await whatsNewPage();
            if (thisVisit !== visit) return;
            container.replaceChildren(page);
            document.title = `What's New | ${SITE_NAME}`;
        } else if (route.startsWith('/secret/')) {
            const { secrets } = await loadSurprises();
            const secret = secrets.find((item) => item.id === route.slice('/secret/'.length));
            if (thisVisit !== visit) return;
            if (!secret) throw new Error('There is no page here.');
            renderRecipe({ ingredientGroups: [], instructions: [], ...secret }, book, { secret: true });
            // The last of the set unlocks the Percival Ghost: a card at the top of this page, once.
            if (recordSecret(secret.id, secrets.map((item) => item.id))) container.prepend(achievementCard());
        } else if (route.startsWith('/')) renderEditorPage(route, book);
        else renderRecipe(findRecipe(book, route), book);
        window.scrollTo(0, 0);
    } catch (error) {
        if (thisVisit !== visit) return;
        console.error(error);
        forgetBook(); // allow a retry on the next navigation
        renderError(error.message);
    }
}

window.addEventListener('hashchange', showCurrentPage);
document.getElementById('menu-button')?.addEventListener('click', async () => {
    openDrawer(currentBook ?? await loadBook());
});
showCurrentPage();
