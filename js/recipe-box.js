// "From the Recipe Box": a picture of the original handwritten or printed recipe, at the bottom of a recipe page.
// Which recipes have one is listed in data/originals.json (recipe id -> picture under images/).
// No entry, a missing file or a picture that fails to load: the section is simply not shown.
import { element } from './dom.js';

let loading = null;

export function loadOriginals() {
    loading ??= fetch('data/originals.json').then((response) => (response.ok ? response.json() : {}))
        .catch(() => ({}))
        .then((data) => (data && typeof data.originals === 'object' && data.originals) || {});
    return loading;
}

// Only plain picture paths inside images/originals/ are used.
export function originalFor(originals, id) {
    const path = Object.hasOwn(originals, id) ? originals[id] : '';
    return typeof path === 'string' && /^originals\/[a-z0-9-]+\.(jpe?g|png|webp)$/.test(path) ? `images/${path}` : '';
}

function viewer(src, alt) {
    const dialog = element('dialog', undefined, 'recipe-box-viewer');
    const close = element('button', '×', 'recipe-box-close');
    close.type = 'button';
    close.setAttribute('aria-label', 'Close');
    const picture = element('img');
    picture.src = src;
    picture.alt = alt;
    dialog.append(close, picture);
    close.addEventListener('click', () => dialog.close());
    dialog.addEventListener('click', (event) => { if (event.target === dialog) dialog.close(); }); // tap outside
    dialog.addEventListener('close', () => dialog.remove());
    return dialog;
}

export function recipeBoxSection(recipe, src) {
    if (!src) return null;
    const section = element('section', undefined, 'recipe-box');
    section.append(element('h2', 'From the Recipe Box'));
    const alt = `The original ${recipe.title} recipe${recipe.chef ? ` by ${recipe.chef}` : ''}`;
    const card = element('button', undefined, 'recipe-box-card');
    card.type = 'button';
    card.setAttribute('aria-label', `${alt}. Tap to enlarge.`);
    const picture = element('img');
    picture.src = src;
    picture.alt = alt;
    picture.loading = 'lazy';
    picture.addEventListener('error', () => section.remove());
    card.append(element('span', undefined, 'recipe-box-tape'), picture);
    if (recipe.chef) card.append(element('span', `By ${recipe.chef}`, 'recipe-box-by'));
    card.append(element('span', 'Tap to enlarge', 'recipe-box-hint'));
    card.addEventListener('click', () => {
        const dialog = viewer(src, alt);
        document.body.append(dialog);
        dialog.showModal();
    });
    section.append(card);
    return section;
}
