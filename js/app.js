// Single-page cookbook. The URL hash decides what to show:
//   (no hash)         -> recipe gallery with search and categories
//   #cloud-biscuits   -> that recipe's details
//   #/new, #/edit/cloud-biscuits, #/manage, #/archive, #/login -> pages for the cookbook's editors
// Hash links work on any static host (Vercel included) with no server routing,
// and the browser's Back button returns to the gallery for free.
import { archivePage } from './archive.js';
import { forgetBook, loadBook, photoSource } from './book.js';
import { button, element, link } from './dom.js';
import { loginPage, recipeForm } from './editor.js';
import { managePage } from './manage.js';
import { formatIngredient } from './measurements.js';
import { findRecipes } from './search.js';
import { isSignedIn, signOut } from './supabase.js';

const SITE_NAME = "Kaylee's Recipes";

const container = document.getElementById('app');
const filters = { text: '', category: '' }; // remembered when returning from a recipe
let visit = 0; // counts page changes, so a slow page cannot replace a newer one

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

// Sign-in links for readers, editing links for editors.
function editorBar(book) {
    const bar = element('nav', undefined, 'editor-bar');
    bar.setAttribute('aria-label', 'Editing');
    if (!book.live) {
        const date = book.builtAt && new Date(book.builtAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
        bar.append(element('p', `Showing a saved copy${date ? ` from ${date}` : ''}. Recent changes may be missing, and editing is unavailable right now.`));
    } else if (isSignedIn()) {
        bar.classList.add('signed-in');
        bar.append(link('Add a recipe', '#/new', 'primary'), link('Manage', '#/manage'), link('Archive', '#/archive'), button('Sign out', 'secondary', async () => {
            await signOut();
            showCurrentPage();
        }));
    } else {
        bar.append(link('Sign in to edit', '#/login'));
    }
    return bar;
}

function renderGallery(book) {
    const { categories, recipes } = book;
    if (!categories.includes(filters.category)) filters.category = ''; // it may have been renamed
    const search = element('input', undefined, 'search');
    search.type = 'search';
    search.placeholder = 'Search recipes or ingredients';
    search.setAttribute('aria-label', 'Search recipes or ingredients');
    search.value = filters.text;

    const list = element('ul', undefined, 'gallery');
    const message = element('p', undefined, 'status');
    message.setAttribute('role', 'status');

    function showMatches() {
        const matches = findRecipes(recipes, filters);
        list.replaceChildren(...matches.map(recipeCard));
        message.textContent = matches.length ? '' : 'No recipes found.';
    }

    const chips = element('div', undefined, 'categories');
    chips.setAttribute('role', 'group');
    chips.setAttribute('aria-label', 'Categories');
    // Empty categories are left out so every button leads somewhere.
    const used = categories.filter((name) => recipes.some((recipe) => recipe.category === name));
    for (const name of ['', ...used]) {
        const chip = button(name || 'All', 'category');
        chip.setAttribute('aria-pressed', String(filters.category === name));
        chip.addEventListener('click', () => {
            filters.category = name;
            for (const other of chips.children) other.setAttribute('aria-pressed', String(other === chip));
            showMatches();
        });
        chips.append(chip);
    }

    search.addEventListener('input', () => {
        filters.text = search.value;
        showMatches();
    });

    showMatches();
    document.title = SITE_NAME;
    container.replaceChildren(element('h1', 'Recipes', 'visually-hidden'), search, chips, message, list, editorBar(book));
}

function ingredientSection(groups) {
    const section = element('section');
    section.append(element('h2', 'Ingredients'));
    for (const group of groups) {
        if (group.name) section.append(element('h3', group.name));
        const list = element('ul', undefined, 'ingredients');
        list.append(...group.ingredients.map((ingredient) => element('li', formatIngredient(ingredient))));
        section.append(list);
    }
    return section;
}

function renderRecipe(recipe, canEdit) {
    const back = link('← All recipes', '#', 'back-link');

    const header = element('header', undefined, 'recipe-header');
    header.append(element('h1', recipe.title));
    if (recipe.chef) header.append(element('p', `By ${recipe.chef}`, 'chef'));
    if (recipe.yield) header.append(element('p', `Yield: ${recipe.yield}`, 'yield'));

    const article = element('article', undefined, 'recipe');
    article.append(back);
    if (canEdit) article.append(link('Edit', `#/edit/${recipe.id}`, 'edit-link'));
    article.append(header);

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
    article.append(ingredientSection(recipe.ingredientGroups), instructions);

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

    document.title = `${recipe.title} | ${SITE_NAME}`;
    container.replaceChildren(article);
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
    else if (page === 'edit') container.replaceChildren(recipeForm(book, findRecipe(book, id)));
    else if (page === 'manage') container.replaceChildren(managePage(book, showCurrentPage));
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
        if (!route) renderGallery(book);
        else if (route.startsWith('/')) renderEditorPage(route, book);
        else renderRecipe(findRecipe(book, route), book.live && isSignedIn());
        window.scrollTo(0, 0);
    } catch (error) {
        if (thisVisit !== visit) return;
        console.error(error);
        forgetBook(); // allow a retry on the next navigation
        renderError(error.message);
    }
}

window.addEventListener('hashchange', showCurrentPage);
showCurrentPage();
