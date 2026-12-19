// The pages for signing in and for adding or editing a recipe.
import { deleteRecipe, photoSource, saveRecipe } from './book.js';
import { button, element, field, link, storage } from './dom.js';
import { parseIngredients, parseSteps, slugify, toLine } from './ingredient-text.js';
import { shrinkPhoto } from './photo.js';
import { checkRecipe } from './recipe-format.js';
import { signIn } from './supabase.js';

// Runs an action with its button disabled, showing any problem in "message".
export async function attempt(control, message, action) {
    control.disabled = true;
    message.textContent = '';
    try {
        await action();
    } catch (error) {
        message.textContent = error.message;
    } finally {
        control.disabled = false;
    }
}

export function problemMessage() {
    const message = element('p', undefined, 'problem');
    message.setAttribute('role', 'alert');
    return message;
}

// Shows "Required" in red inside the field while it is empty.
function markRequired({ control }) {
    control.required = true;
    if (control.options) control.options[0].textContent = 'Required';
    else control.placeholder = 'Required';
}

// Highlights a field and explains the problem beneath it until the person changes it.
function showFieldProblem(control, text) {
    const wrapper = control.closest('.field');
    wrapper.querySelector('.field-problem')?.remove();
    wrapper.append(element('span', text, 'field-problem'));
    control.setAttribute('aria-invalid', 'true');
    control.addEventListener('input', () => {
        control.removeAttribute('aria-invalid');
        wrapper.querySelector('.field-problem')?.remove();
    }, { once: true });
}

export function loginPage(onSignedIn) {
    const form = element('form', undefined, 'form');
    const email = field('Email', 'input', { type: 'email', autocomplete: 'username', required: true });
    const password = field('Password', 'input', { type: 'password', autocomplete: 'current-password', required: true });
    const submit = element('button', 'Sign in', 'primary');
    const message = problemMessage();
    form.append(element('h1', 'Sign in'), email.wrapper, password.wrapper, message, submit, link('Back to recipes', '#'));
    form.addEventListener('submit', (event) => {
        event.preventDefault();
        attempt(submit, message, async () => {
            await signIn(email.control.value.trim(), password.control.value);
            onSignedIn();
        });
    });
    return form;
}

function uniqueId(title, recipes) {
    const base = slugify(title);
    let id = base;
    for (let number = 2; recipes.some((recipe) => recipe.id === id); number += 1) id = `${base}-${number}`;
    return id;
}

// Shows the form for a new recipe, or for "original" when editing.
export function recipeForm(book, original) {
    // Unsaved typing is kept on this device, because phones often reload a page after switching apps.
    const draftKey = `recipes-draft-${original?.id ?? 'new'}`;
    const start = storage.get(draftKey) ?? {
        title: original?.title ?? '',
        category: original?.category ?? '',
        chef: original?.chef ?? '',
        yield: original?.yield ?? '',
        groups: (original?.ingredientGroups ?? [{ name: '', ingredients: [] }])
            .map((group) => ({ name: group.name, text: group.ingredients.map(toLine).join('\n') })),
        steps: (original?.instructions ?? []).join('\n'),
        notes: original?.notes ?? '',
        sourceUrl: original?.sourceUrl ?? '',
    };

    const form = element('form', undefined, 'form');
    form.noValidate = true; // problems are highlighted by findProblems below, the same way in every browser
    const title = field('Recipe name', 'input', { value: start.title });
    const category = field('Category', 'select');
    category.control.append(new Option('', ''), ...book.categories.map((name) => new Option(name)));
    category.control.value = book.categories.includes(start.category) ? start.category : '';
    const chef = field('Recipe from', 'input', { value: start.chef });
    const amount = field('Yield', 'input', { value: start.yield, placeholder: 'about 24 biscuits' });
    const steps = field('Instructions', 'textarea', { value: start.steps, rows: 8 }, 'One step per line');
    const notes = field('Notes', 'textarea', { value: start.notes, rows: 3 });
    const source = field('Link to original', 'input', { type: 'url', value: start.sourceUrl, placeholder: 'https://' });
    // Some family recipes came in without directions. They can still be edited before those are added.
    const needsSteps = !original || original.instructions.length > 0;
    [title, category, ...(needsSteps ? [steps] : [])].forEach(markRequired);

    // ---------- Photo ----------
    let photoName = original?.photo ?? '';
    let newPhoto; // a shrunk photo waiting to be uploaded
    let preview;
    const photoMessage = problemMessage();
    const photoBox = element('div', undefined, 'photo-box');
    const photo = field('Photo', 'input', { type: 'file', accept: 'image/*' });
    const removePhoto = button('Remove photo', 'secondary', () => {
        photoName = '';
        newPhoto = undefined;
        photo.control.value = '';
        showPhoto();
    });
    function showPhoto() {
        if (preview) URL.revokeObjectURL(preview);
        preview = newPhoto && URL.createObjectURL(newPhoto);
        const image = element('img', undefined, 'photo');
        image.alt = 'Chosen photo';
        image.src = preview ?? (photoName && photoSource(photoName));
        photoBox.replaceChildren(...(newPhoto || photoName ? [image, removePhoto] : []));
    }
    let save;
    photo.control.addEventListener('change', () => {
        const [file] = photo.control.files;
        if (file) attempt(save, photoMessage, async () => { newPhoto = await shrinkPhoto(file); showPhoto(); });
    });
    showPhoto();

    // ---------- Ingredient groups ----------
    const groups = element('div');
    function addGroup({ name, text }) {
        const box = element('fieldset', undefined, 'group');
        const heading = field('Group name (optional)', 'input', { value: name, placeholder: 'Frosting' });
        const lines = field('Ingredients', 'textarea', { value: text, rows: 6 }, 'One per line, like 1 1/2 cups flour');
        const remove = button('Remove group', 'secondary remove-group', () => {
            if (!lines.control.value.trim() || confirm('Remove this group and its ingredients?')) {
                box.remove();
                saveDraft();
            }
        });
        if (!groups.children.length) markRequired(lines); // at least one group needs ingredients
        box.append(heading.wrapper, lines.wrapper, remove);
        groups.append(box);
    }
    const readGroups = () => [...groups.children].map((box) => ({
        name: box.querySelector('input').value.trim(), text: box.querySelector('textarea').value,
    }));
    start.groups.forEach(addGroup);

    function readForm() {
        return {
            title: title.control.value, category: category.control.value, chef: chef.control.value,
            yield: amount.control.value, groups: readGroups(), steps: steps.control.value,
            notes: notes.control.value, sourceUrl: source.control.value,
        };
    }
    const saveDraft = () => storage.set(draftKey, readForm());
    form.addEventListener('input', saveDraft);

    // Returns [control, problem] for everything to fix, in the order shown on the page.
    function findProblems() {
        const ingredients = [...groups.querySelectorAll('textarea')];
        const link = source.control.value.trim();
        return [
            !title.control.value.trim() && [title.control, 'Enter a recipe name.'],
            !category.control.value && [category.control, 'Choose a category.'],
            !ingredients.some((box) => box.value.trim()) && [ingredients[0], 'Add at least one ingredient.'],
            needsSteps && !steps.control.value.trim() && [steps.control, 'Add at least one step.'],
            link && !/^https?:\/\/\S+$/i.test(link) && [source.control, 'Enter a full link that starts with https://'],
        ].filter(Boolean);
    }

    // ---------- Buttons ----------
    const message = problemMessage();
    save = element('button', 'Save recipe', 'primary');
    const done = original ? `#${original.id}` : '#';
    const cancel = button('Cancel', 'secondary', () => {
        if (storage.get(draftKey) && !confirm('Leave without saving your changes?')) return;
        storage.remove(draftKey);
        location.hash = done;
    });
    const actions = element('div', undefined, 'actions');
    actions.append(save, cancel);
    if (original) {
        const remove = button('Delete recipe', 'danger', () => {
            if (!confirm(`Delete ${original.title}? This cannot be undone.`)) return;
            attempt(remove, message, async () => {
                await deleteRecipe(original);
                storage.remove(draftKey);
                location.hash = '#';
            });
        });
        actions.append(remove);
    }

    form.addEventListener('submit', (event) => {
        event.preventDefault();
        const problems = findProblems();
        problems.forEach(([control, text]) => showFieldProblem(control, text));
        if (problems.length) {
            message.textContent = 'Please fix the highlighted fields.';
            problems[0][0].focus({ preventScroll: true });
            problems[0][0].closest('.field').scrollIntoView({ block: 'center' });
            return;
        }
        attempt(save, message, async () => {
            const values = readForm();
            const recipe = {
                id: original?.id ?? uniqueId(values.title, book.recipes),
                title: values.title.trim(), chef: values.chef.trim(), category: values.category,
                yield: values.yield.trim(), photo: photoName, sourceUrl: values.sourceUrl.trim(), notes: values.notes.trim(),
                ingredientGroups: values.groups.filter((group) => group.text.trim())
                    .map((group) => ({ name: group.name, ingredients: parseIngredients(group.text) })),
                instructions: parseSteps(values.steps),
                needsReview: [],
            };
            const { errors } = checkRecipe(recipe, book.categories);
            if (errors.length) throw new Error(`Please fix: ${errors.join('; ')}.`);
            await saveRecipe(recipe, original, newPhoto);
            storage.remove(draftKey);
            location.hash = `#${recipe.id}`;
        });
    });

    form.append(element('h1', original ? 'Edit recipe' : 'Add a recipe'), title.wrapper, category.wrapper,
        photo.wrapper, photoMessage, photoBox, groups,
        button('Add another group', 'secondary', () => addGroup({ name: '', text: '' })),
        steps.wrapper, chef.wrapper, amount.wrapper, notes.wrapper, source.wrapper, message, actions);
    return form;
}
