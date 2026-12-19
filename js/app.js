// Single-page cookbook. The URL hash decides what to show:
//   (no hash)         -> recipe gallery with search and categories
//   #cloud-biscuits   -> that recipe's details
// Hash links work on any static host (Vercel included) with no server routing,
// and the browser's Back button returns to the gallery for free.
import { formatIngredient } from './measurements.js';
import { findRecipes } from './search.js';

const BOOK_PATH = 'data/recipes.json';
const SITE_NAME = "Kaylee's Recipes";

const container = document.getElementById('app');
const filters = { text: '', category: '' }; // remembered when returning from a recipe
let bookPromise; // the book is fetched once, then reused

async function fetchBook() {
    const response = await fetch(BOOK_PATH);
    if (!response.ok) {
        throw new Error(`Could not load the cookbook (HTTP ${response.status}).`);
    }
    return response.json();
}

function loadBook() {
    bookPromise ??= fetchBook();
    return bookPromise;
}

// Small helper: create an element with text. textContent never interprets HTML.
function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
}

// The recipe's photo, or its first letter when there is no photo or it fails to load.
function cardPhoto(recipe) {
    const placeholder = element('div', recipe.title.charAt(0).toUpperCase(), 'photo-placeholder');
    placeholder.setAttribute('aria-hidden', 'true');
    if (!recipe.photo) return placeholder;

    const photo = element('img');
    photo.alt = ''; // decorative here: the title below names the recipe
    photo.loading = 'lazy';
    photo.addEventListener('error', () => photo.replaceWith(placeholder));
    photo.src = `images/${recipe.photo}`;
    return photo;
}

function recipeCard(recipe) {
    const link = element('a', undefined, 'card');
    link.href = `#${encodeURIComponent(recipe.id)}`;
    link.append(cardPhoto(recipe), element('h2', recipe.title, 'card-title'));
    const item = element('li');
    item.append(link);
    return item;
}

function renderGallery({ categories, recipes }) {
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
        const chip = element('button', name || 'All', 'category');
        chip.type = 'button';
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
    container.replaceChildren(element('h1', 'Recipes', 'visually-hidden'), search, chips, message, list);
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

function renderRecipe(recipe) {
    const back = element('a', '← All recipes', 'back-link');
    back.href = '#';

    const header = element('header', undefined, 'recipe-header');
    header.append(element('h1', recipe.title));
    if (recipe.chef) header.append(element('p', `By ${recipe.chef}`, 'chef'));
    if (recipe.yield) header.append(element('p', `Yield: ${recipe.yield}`, 'yield'));

    const article = element('article', undefined, 'recipe');
    article.append(back, header);

    if (recipe.photo) {
        const photo = element('img', undefined, 'photo');
        photo.alt = recipe.title;
        photo.addEventListener('error', () => photo.remove());
        photo.src = `images/${recipe.photo}`;
        article.append(photo);
    }

    const instructions = element('section');
    const stepList = element('ol', undefined, 'steps');
    stepList.append(...recipe.instructions.map((step) => element('li', step)));
    instructions.append(element('h2', 'Instructions'), stepList);
    article.append(ingredientSection(recipe.ingredientGroups), instructions);

    if (recipe.notes) {
        const notes = element('section');
        notes.append(element('h2', 'Notes'), element('p', recipe.notes, 'notes'));
        article.append(notes);
    }
    if (/^https?:\/\//i.test(recipe.sourceUrl)) { // never link to anything but a web page
        const source = element('a', 'Original recipe');
        source.href = recipe.sourceUrl;
        source.rel = 'noopener noreferrer';
        article.append(source);
    }

    document.title = `${recipe.title} | ${SITE_NAME}`;
    container.replaceChildren(article);
}

function renderError(message) {
    const box = element('div', undefined, 'error');
    box.setAttribute('role', 'alert');
    const back = element('a', 'Back to all recipes', 'back-link');
    back.href = '#';
    box.append(element('p', 'Sorry, something could not be loaded.'), element('p', message), back);
    container.replaceChildren(box);
}

async function showCurrentPage() {
    try {
        const recipeId = decodeURIComponent(location.hash.slice(1));
        const book = await loadBook();
        if (!recipeId) {
            renderGallery(book);
        } else {
            const recipe = book.recipes.find((item) => item.id === recipeId);
            if (!recipe) {
                throw new Error(`There is no recipe called "${recipeId}".`);
            }
            renderRecipe(recipe);
        }
        window.scrollTo(0, 0);
    } catch (error) {
        console.error(error);
        bookPromise = undefined; // allow a retry on the next navigation
        renderError(error.message);
    }
}

window.addEventListener('hashchange', showCurrentPage);
showCurrentPage();
