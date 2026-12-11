// Single-page cookbook. The URL hash decides what to show:
//   (no hash)         -> recipe gallery built from data/recipes.json
//   #cloud-biscuits   -> that recipe's details
// Hash links work on any static host (Vercel included) with no server routing,
// and the browser's Back button returns to the gallery for free.
import { formatIngredient } from './measurements.js';

const CATALOG_PATH = 'data/recipes.json';
const SITE_NAME = 'myRecipeBook';

const container = document.getElementById('app');
let catalogPromise; // the catalog is fetched once, then reused

async function loadJson(path) {
    const response = await fetch(path);
    if (!response.ok) {
        throw new Error(`Could not load ${path} (HTTP ${response.status}).`);
    }
    return response.json();
}

function loadCatalog() {
    catalogPromise ??= loadJson(CATALOG_PATH);
    return catalogPromise;
}

// Small helper: create an element with text. textContent never interprets HTML.
function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
}

function renderGallery(catalog) {
    const list = element('ul', undefined, 'gallery');
    for (const entry of catalog) {
        const link = element('a', undefined, 'card');
        link.href = `#${encodeURIComponent(entry.id)}`;

        const photo = element('img');
        photo.src = entry.image;
        photo.alt = ''; // decorative here: the title below names the recipe
        photo.loading = 'lazy';

        link.append(photo, element('h2', entry.title, 'card-title'));
        const item = element('li');
        item.append(link);
        list.append(item);
    }

    document.title = SITE_NAME;
    container.replaceChildren(element('h1', 'Recipes', 'visually-hidden'), list);
}

function renderRecipe(recipe) {
    const back = element('a', '← All recipes', 'back-link');
    back.href = '#';

    const header = element('header', undefined, 'recipe-header');
    header.append(element('h1', recipe.title), element('p', `By ${recipe.chef}`, 'chef'));

    const photo = element('img', undefined, 'photo');
    photo.src = recipe.image;
    photo.alt = recipe.imageAlt;

    const ingredients = element('section');
    const ingredientList = element('ul', undefined, 'ingredients');
    for (const ingredient of recipe.ingredients) {
        ingredientList.append(element('li', formatIngredient(ingredient)));
    }
    ingredients.append(element('h2', 'Ingredients'), ingredientList);

    const instructions = element('section');
    const stepList = element('ol', undefined, 'steps');
    for (const step of recipe.instructions) {
        stepList.append(element('li', step));
    }
    instructions.append(element('h2', 'Instructions'), stepList);

    const article = element('article', undefined, 'recipe');
    article.append(back, header, photo, ingredients, instructions);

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
    const recipeId = decodeURIComponent(location.hash.slice(1));
    try {
        const catalog = await loadCatalog();
        if (!recipeId) {
            renderGallery(catalog);
        } else {
            const entry = catalog.find((item) => item.id === recipeId);
            if (!entry) {
                throw new Error(`There is no recipe called "${recipeId}".`);
            }
            renderRecipe(await loadJson(entry.path));
        }
        window.scrollTo(0, 0);
    } catch (error) {
        console.error(error);
        catalogPromise = undefined; // allow a retry on the next navigation
        renderError(error.message);
    }
}

window.addEventListener('hashchange', showCurrentPage);
showCurrentPage();
