// The page for organizing categories and for importing or exporting the whole cookbook.
import { addCategory, deleteCategory, importRecipes, orderCategories, renameCategory } from './book.js';
import { button, element, field, link } from './dom.js';
import { attempt, problemMessage } from './editor.js';
import { checkRecipe } from './recipe-format.js';

// Accepts recipe files or a whole exported cookbook. Returns { recipes, problems }.
export function readImport(files, categories) {
    const recipes = new Map();
    const problems = [];
    for (const { name, text } of files) {
        let content;
        try {
            content = JSON.parse(text);
        } catch {
            problems.push(`${name}: not a valid recipe file`);
            continue;
        }
        for (const recipe of Array.isArray(content?.recipes) ? content.recipes : [content]) {
            const { errors } = checkRecipe(recipe, categories);
            const label = recipe?.title || name;
            if (recipes.has(recipe?.id)) errors.push('included more than once');
            if (errors.length) problems.push(`${label}: ${errors.join('; ')}`);
            else recipes.set(recipe.id, recipe);
        }
    }
    return { recipes: [...recipes.values()], problems };
}

function categorySection(book, refresh) {
    const section = element('section');
    const message = problemMessage();
    const list = element('ul', undefined, 'category-list');

    const change = (control, action) => attempt(control, message, async () => { await action(); await refresh(); });
    const move = (index, step) => {
        const names = [...book.categories];
        [names[index], names[index + step]] = [names[index + step], names[index]];
        return orderCategories(names);
    };

    book.categories.forEach((name, index) => {
        // Archived recipes still belong to their category, so it cannot be deleted while they do.
        const count = [...book.recipes, ...book.archived.map(({ recipe }) => recipe)].filter((recipe) => recipe.category === name).length;
        const item = element('li');
        const up = button('↑', 'secondary', () => change(up, () => move(index, -1)));
        up.setAttribute('aria-label', `Move ${name} up`);
        up.hidden = index === 0;
        const rename = button('Rename', 'secondary', () => {
            const newName = prompt('New category name', name)?.trim();
            if (newName && newName !== name) change(rename, () => renameCategory(name, newName));
        });
        rename.setAttribute('aria-label', `Rename ${name}`);
        item.append(element('span', `${name} (${count})`), up, rename);
        if (!count) { // a category in use cannot be deleted
            const remove = button('Delete', 'secondary', () => {
                if (confirm(`Delete the ${name} category?`)) change(remove, () => deleteCategory(name));
            });
            remove.setAttribute('aria-label', `Delete ${name}`);
            item.append(remove);
        }
        list.append(item);
    });

    const form = element('form', undefined, 'form');
    const input = field('New category', 'input', { required: true });
    const add = element('button', 'Add category', 'primary');
    form.append(input.wrapper, add);
    form.addEventListener('submit', (event) => {
        event.preventDefault();
        const name = input.control.value.trim();
        if (name) change(add, () => addCategory(name, book.categories.length + 1));
    });
    section.append(element('h2', 'Categories'), message, list, form);
    return section;
}

function copySection(book, refresh) {
    const section = element('section');
    const message = problemMessage();
    const download = button('Download all recipes', 'secondary', () => {
        const { categories, recipes } = book;
        const file = new Blob([`${JSON.stringify({ categories, recipes }, null, 2)}\n`], { type: 'application/json' });
        const save = link('', URL.createObjectURL(file));
        save.download = 'recipes.json';
        save.click();
        setTimeout(() => URL.revokeObjectURL(save.href), 10000);
    });

    const input = field('Import recipe files', 'input', { type: 'file', accept: '.json,application/json', multiple: true });
    input.control.addEventListener('change', () => attempt(input.control, message, async () => {
        const files = await Promise.all([...input.control.files].map(async (file) => ({ name: file.name, text: await file.text() })));
        input.control.value = '';
        const { recipes, problems } = readImport(files, book.categories);
        if (problems.length) throw new Error(`Nothing was imported. ${problems.join('\n')}`);
        // Import only adds. A recipe already in the cookbook (archived ones included) is left as it is and listed.
        if (!recipes.length || !confirm(`Add ${recipes.length} recipe(s)? Any that are already in the cookbook will be skipped, not replaced.`)) return;
        const { added, skipped } = await importRecipes(recipes);
        await refresh();
        const left = skipped.map(({ title, archived }) => `${title}${archived ? ' (archived)' : ''}`);
        const note = document.querySelector('.manage .import-result');
        if (note) note.textContent = `Added ${added.length}.${left.length ? ` Skipped ${left.length} already in the cookbook: ${left.join(', ')}.` : ''}`;
    }));
    section.append(element('h2', 'Import and export'), message, element('p', undefined, 'import-result'), input.wrapper, download);
    return section;
}

export function managePage(book, refresh) {
    const page = element('div', undefined, 'manage');
    page.append(link('← All recipes', '#', 'back-link'), element('h1', 'Manage cookbook'),
        categorySection(book, refresh), copySection(book, refresh));
    return page;
}
