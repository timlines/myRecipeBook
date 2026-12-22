// The pages for signing in and for adding or editing a recipe.
import { archiveRecipe, forgetBook, loadBook, photoSource, readRecipe, saveRecipe, suggestChange, toRow } from './book.js';
import { button, element, field, link, storage } from './dom.js';
import { parseIngredients, parseSteps, slugify, toLine } from './ingredient-text.js';
import { shrinkPhoto } from './photo.js';
import { checkRecipe } from './recipe-format.js';
import { formatIngredient } from './measurements.js';
import { signIn, userId } from './supabase.js';
import { toast } from './nav.js';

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

// takenIds includes archived recipes, whose ids stay reserved.
function uniqueId(title, takenIds) {
    const base = slugify(title);
    let id = base;
    for (let number = 2; takenIds.has(id); number += 1) id = `${base}-${number}`;
    return id;
}

// The latest saved version of a recipe, shown next to someone's draft after a conflict.
// Every field is shown, so a change to any of them can be seen.
function latestVersion(recipe, archived) {
    const box = element('div', undefined, 'latest');
    box.append(element('h3', recipe.title));
    const facts = [
        archived && 'Archived (hidden from the book)',
        `Category: ${recipe.category}`,
        recipe.chef && `Recipe from: ${recipe.chef}`,
        recipe.yield && `Yield: ${recipe.yield}`,
        recipe.photo ? 'Has a photo' : 'No photo',
        recipe.sourceUrl && `Link: ${recipe.sourceUrl}`,
    ].filter(Boolean);
    box.append(...facts.map((fact) => element('p', fact)));
    if (recipe.photo) {
        const image = element('img', undefined, 'photo');
        image.alt = 'Photo in the latest version';
        image.src = photoSource(recipe.photo);
        box.append(image);
    }
    for (const group of recipe.ingredientGroups) {
        if (group.name) box.append(element('h4', group.name));
        const list = element('ul');
        list.append(...group.ingredients.map((item) => element('li', formatIngredient(item))));
        box.append(list);
    }
    const steps = element('ol');
    steps.append(...recipe.instructions.map((step) => element('li', step)));
    box.append(steps);
    if (recipe.notes) box.append(element('p', recipe.notes));
    return box;
}

const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// The same value whatever order its keys are in.
const sortedJson = (value) => JSON.stringify(value, (key, item) => (item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map((name) => [name, item[name]])) : item));

// Shows the form for a new recipe, or for "original" when editing.
// With suggest, nothing is saved to the recipe: the form sends a suggestion for its steward to accept or decline.
export function recipeForm(book, original, { suggest = false } = {}) {
    // Unsaved typing is kept on this device, because phones often reload a page after switching apps.
    // Each person's drafts are kept apart, and a draft remembers the revision it started from.
    const draftKey = `recipes-draft-${userId()}-${original?.id ?? 'new'}${suggest ? '-suggest' : ''}`;
    const olderDraftKey = suggest ? draftKey : `recipes-draft-${original?.id ?? 'new'}`; // drafts saved before revisions existed
    let draft = storage.get(draftKey);
    // A draft saved before revisions existed: its starting revision is unknown, so it is treated as out of date.
    // It is opened only when this person has no newer draft, and kept under its old name until its content
    // is safely saved under the new one. If both exist, the old one is never touched: it may be someone else's.
    const legacyDraft = olderDraftKey !== draftKey ? storage.get(olderDraftKey) : null;
    const openedLegacy = !draft && Boolean(legacyDraft);
    if (openedLegacy) draft = legacyDraft;
    const currentRevision = original && book.revisions.get(original.id);
    // The revision this edit started from. A restored draft keeps its own, even if the book is newer:
    // saving it then is refused instead of silently replacing someone else's change.
    let baseRevision = original && (draft ? draft.baseRevision ?? null : currentRevision);
    const start = draft ?? {
        title: original?.title ?? '',
        category: original?.category ?? '',
        chef: original?.chef ?? '',
        yield: original?.yield ?? '',
        groups: (original?.ingredientGroups ?? [{ name: '', ingredients: [] }])
            .map((group) => ({ name: group.name, text: group.ingredients.map(toLine).join('\n') })),
        steps: (original?.instructions ?? []).join('\n'),
        notes: original?.notes ?? '',
        sourceUrl: original?.sourceUrl ?? '',
        why: '',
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
    const why = field('What did you change, and why? (optional)', 'textarea', { value: start.why ?? '', rows: 2 },
        'The person who looks after this recipe sees this with your suggestion.');
    // Some family recipes came in without directions. They can still be edited before those are added.
    const needsSteps = !original || original.instructions.length > 0;
    [title, category, ...(needsSteps ? [steps] : [])].forEach(markRequired);

    // ---------- Photo ----------
    let photoName = original?.photo ?? '';
    let newPhoto; // a shrunk photo waiting to be uploaded
    let preview;
    const photoMessage = problemMessage();
    const photoBox = element('div', undefined, 'photo-box');
    const photo = suggest
        ? field('Suggest a new photo (optional)', 'input', { type: 'file', accept: 'image/*' },
            'Only the person who looks after this recipe, and Kaylee and Tim, see it until it is accepted.')
        : field('Photo', 'input', { type: 'file', accept: 'image/*' }, 'A new photo is kept only until this page closes, so save soon after choosing one.');
    // A suggestion can offer a new photo but not take the photo away.
    const removePhoto = button(suggest ? 'Keep the current photo' : 'Remove photo', 'secondary', () => {
        if (!suggest) photoName = '';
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
        photoBox.replaceChildren(...(newPhoto || photoName ? [image, ...(!suggest || newPhoto ? [removePhoto] : [])] : []));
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
            ...(suggest ? { why: why.control.value } : {}),
        };
    }
    // Removes a stored draft only if it still holds what this form holds. Another tab's newer typing for the
    // same recipe, or anything this form never showed, is never thrown away.
    const sameDraft = (a, b) => sameJson({ ...a, baseRevision: undefined }, { ...b, baseRevision: undefined });
    const dropDraftIfMine = (key, values = readForm()) => {
        const stored = storage.get(key);
        if (stored && sameDraft(stored, values)) storage.remove(key);
    };
    const draftWarning = element('p', undefined, 'hint');
    const saveDraft = () => {
        const values = readForm();
        if (!storage.set(draftKey, { ...values, baseRevision }) || !sameDraft(storage.get(draftKey) ?? {}, values)) {
            draftWarning.textContent = 'This device cannot keep a draft right now, so unsaved typing may be lost if the page reloads.';
        } else if (openedLegacy) {
            // This form started from the old draft and its continuation is now stored under the new name.
            // The old one goes only if it is still exactly what this form opened.
            dropDraftIfMine(olderDraftKey, legacyDraft);
        }
    };
    form.addEventListener('input', saveDraft);

    // ---------- When the recipe changed since this edit started ----------
    const notice = element('div', undefined, 'notice');
    notice.setAttribute('role', 'status');
    notice.hidden = true;
    // latest: { recipe, revision, archived } as read just now; undefined if the recipe is gone;
    // null if it could not be read (a failed check proves nothing, so it never says the recipe is gone).
    function showChanged(latest) {
        const said = latest === null ? 'We could not check the latest version right now. Your draft is kept below. Try again in a moment.'
            : !latest ? 'This recipe is no longer in the cookbook. Your draft is kept below.'
                : latest.archived ? 'This recipe was archived since you started. Your draft is kept below. Restore it from the Archive page to edit it.'
                    : 'This recipe changed since you started. Your draft is kept below.';
        const parts = [element('p', said)];
        if (latest) {
            const details = element('details');
            details.append(element('summary', 'Show the latest version'), latestVersion(latest.recipe, latest.archived));
            parts.push(details);
        }
        if (latest && !latest.archived) {
            const restart = button('Start again from the latest version', 'secondary', () => attempt(restart, message, async () => {
                if (!confirm('Replace your draft with the latest version? Copy anything you want to keep first.')) return;
                // Read the latest version from the live cookbook first. The saved copy bundled with the site is
                // never "the latest version", so if only that can be read, nothing changes and the draft stays.
                forgetBook();
                const fresh = await loadBook();
                const recipe = fresh.live && fresh.recipes.find((item) => item.id === original.id);
                if (!recipe || !Number.isInteger(fresh.revisions.get(original.id))) {
                    throw new Error('The latest version could not be opened. Your draft is still here.');
                }
                dropDraftIfMine(draftKey);
                dropDraftIfMine(olderDraftKey);
                form.replaceWith(recipeForm(fresh, recipe, { suggest })); // still a suggestion, if it was one
            }));
            parts.push(restart);
        }
        notice.replaceChildren(...parts);
        notice.hidden = false;
        notice.scrollIntoView({ block: 'center' });
    }
    const readLatest = () => readRecipe(original.id).catch(() => null);
    if (original && draft && draft.baseRevision !== currentRevision) showChanged({ recipe: original, revision: currentRevision, archived: false });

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
    save = element('button', suggest ? 'Send suggestion' : 'Save recipe', 'primary');
    const done = original ? `#${original.id}` : '#';
    const cancel = button('Cancel', 'secondary', () => {
        if (storage.get(draftKey) && !confirm('Leave without saving your changes?')) return;
        dropDraftIfMine(draftKey);
        dropDraftIfMine(olderDraftKey);
        location.hash = done;
    });
    const actions = element('div', undefined, 'actions');
    actions.append(save, cancel);
    if (original && !suggest) {
        // Recipes are never deleted. Archiving hides one from the book; it can be restored from the Archive page.
        const archive = button('Archive recipe', 'secondary', () => {
            if (!confirm(`Archive ${original.title}? It will be hidden from the book. You can restore it from the Archive page.`)) return;
            attempt(archive, message, async () => {
                try {
                    await archiveRecipe(original, currentRevision);
                } catch (error) {
                    if (error.hint !== 'revision_conflict') throw error;
                    showChanged(await readLatest());
                    throw new Error('Someone else changed this recipe just now, so it was not archived.');
                }
                dropDraftIfMine(draftKey);
                dropDraftIfMine(olderDraftKey);
                location.hash = '#';
            });
        });
        actions.append(archive);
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
                id: original?.id ?? uniqueId(values.title, book.takenIds),
                title: values.title.trim(), chef: values.chef.trim(), category: values.category,
                yield: values.yield.trim(), photo: photoName, sourceUrl: values.sourceUrl.trim(), notes: values.notes.trim(),
                ingredientGroups: values.groups.filter((group) => group.text.trim())
                    .map((group) => ({ name: group.name, ingredients: parseIngredients(group.text) })),
                instructions: parseSteps(values.steps),
                needsReview: [],
            };
            const { errors } = checkRecipe(recipe, book.categories);
            if (errors.length) throw new Error(`Please fix: ${errors.join('; ')}.`);
            if (suggest) {
                const fields = (item) => sortedJson(toRow(item));
                if (!newPhoto && fields(recipe) === fields(original)) throw new Error('This is the same as the recipe now. Change something before sending.');
                try {
                    await suggestChange(recipe, { baseRevision, newPhoto, note: values.why.trim() });
                } catch (error) {
                    if (error.hint === 'revision_conflict' || error.hint === 'recipe_archived') showChanged(await readLatest());
                    throw error;
                }
                dropDraftIfMine(draftKey, values);
                location.hash = `#${recipe.id}`;
                toast('Suggestion sent. The person who looks after this recipe will see it.');
                return;
            }
            let revision;
            try {
                revision = await saveRecipe(recipe, { isNew: !original, baseRevision, newPhoto });
            } catch (error) {
                // The draft stays exactly as it is. Show what is saved now, so nothing is lost or overwritten.
                if (original && (error.hint === 'revision_conflict' || error.uncertain || error.hint === 'recipe_archived')) showChanged(await readLatest());
                throw error;
            }
            // Typing that happened while it saved is kept, not thrown away by leaving the page.
            if (!sameJson(readForm(), values)) {
                if (!original) {
                    // The new recipe now exists: carry on editing it, with the newest typing as its draft.
                    // The typing moves to the new draft only once it is safely stored there; otherwise the page stays.
                    const latest = readForm();
                    const nextKey = `recipes-draft-${userId()}-${recipe.id}`;
                    if (!storage.set(nextKey, { ...latest, baseRevision: revision }) || !sameDraft(storage.get(nextKey) ?? {}, latest)) {
                        throw new Error(`Saved as ${recipe.title}. You kept typing while it saved, but this device could not keep those newest changes, so copy them before leaving this page.`);
                    }
                    dropDraftIfMine(draftKey, latest);
                    location.hash = `#/edit/${recipe.id}`;
                    return;
                }
                baseRevision = revision;
                saveDraft();
                throw new Error('Saved. You kept typing while it saved, so those newest changes are still here: save again to keep them.');
            }
            // Another tab may have kept newer typing for this recipe. Only the draft that was just saved is removed.
            dropDraftIfMine(draftKey, values);
            dropDraftIfMine(olderDraftKey, values);
            location.hash = `#${recipe.id}`;
        });
    });

    const heading = suggest ? `Suggest a change: ${original.title}` : original ? 'Edit recipe' : 'Add a recipe';
    const intro = suggest ? [element('p', 'Change anything below. Nothing changes in the book until the person who looks after this recipe accepts it.', 'hint')] : [];
    form.append(element('h1', heading), ...intro, notice, draftWarning, title.wrapper, category.wrapper,
        photo.wrapper, photoMessage, photoBox, groups,
        button('Add another group', 'secondary', () => addGroup({ name: '', text: '' })),
        steps.wrapper, chef.wrapper, amount.wrapper, notes.wrapper, source.wrapper, ...(suggest ? [why.wrapper] : []), message, actions);
    return form;
}
