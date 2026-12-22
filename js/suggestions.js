// Suggestions: family members suggest changes to recipes they don't look after; the recipe's steward
// (the person who added it) or an owner accepts or declines. Only signed-in editors ever see these.
import { acceptSuggestion, canManage, declineSuggestion, openSuggestions, photoSource, toRecipe, waitingForMe, withdrawSuggestion } from './book.js';
import { readSuggestedPhoto } from './supabase.js';
import { attempt, problemMessage } from './editor.js';
import { button, element, link } from './dom.js';
import { formatIngredient } from './measurements.js';
import { toast } from './nav.js';

const FIELDS = [
    ['title', 'Name'], ['category', 'Category'], ['chef', 'Recipe from'], ['yield', 'Yield'], ['photo', 'Photo'],
    ['ingredientGroups', 'Ingredients'], ['instructions', 'Instructions'], ['notes', 'Notes'], ['sourceUrl', 'Link'],
];
// Equal whatever order the keys are in (the database keeps them in its own order).
const sortedJson = (value) => JSON.stringify(value ?? '', (key, item) => (item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map((name) => [name, item[name]])) : item));
const same = (a, b) => sortedJson(a) === sortedJson(b);
const when = (stamp) => new Date(stamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

// The suggested recipe, and which parts differ from the recipe as it is now.
// A suggested photo is kept apart (suggestion.photo, in the private bucket) until accepted.
function compare(suggestion, recipe) {
    const proposed = toRecipe({ id: suggestion.recipe_id, ...suggestion.proposed, photo: recipe.photo });
    const changed = FIELDS.filter(([key]) => key !== 'photo' && !same(proposed[key], recipe[key]));
    if (suggestion.photo) changed.unshift(['photo', 'Photo']);
    return { proposed, changed };
}

// The suggested photo, fetched with the reviewer's own login when they open the change. No public link exists.
function privatePhoto(suggestion) {
    const box = element('div', undefined, 'suggested-photo');
    const image = element('img', undefined, 'photo');
    image.alt = `Photo suggested by ${suggestion.author_name}`;
    const message = element('p', 'Loading the photo…', 'hint');
    box.append(message);
    box.load = async () => {
        if (box.loaded) return;
        box.loaded = true;
        try {
            image.src = URL.createObjectURL(await readSuggestedPhoto(suggestion.photo));
            box.replaceChildren(image);
        } catch (error) {
            box.loaded = false;
            message.textContent = error.message;
        }
    };
    return box;
}

// Shows the parts that change: what it says now, and what the suggestion says.
function changeDetails(proposed, recipe, changed, suggestion) {
    const box = element('div', undefined, 'suggested');
    const show = (key, value, suggested) => {
        if (key === 'photo' && suggested) return box.photo;
        if (key === 'photo') {
            if (!value) return element('p', 'No photo');
            const image = element('img', undefined, 'photo');
            image.alt = 'The photo now';
            image.src = photoSource(value);
            return image;
        }
        if (key === 'ingredientGroups') {
            const list = element('ul');
            for (const group of value) {
                if (group.name) list.append(element('li', `${group.name}:`, 'group-name'));
                list.append(...group.ingredients.map((item) => element('li', formatIngredient(item))));
            }
            return list;
        }
        if (key === 'instructions') {
            const list = element('ol');
            list.append(...value.map((step) => element('li', step)));
            return list;
        }
        return element('p', value || '(empty)');
    };
    if (suggestion.photo) box.photo = privatePhoto(suggestion);
    for (const [key, label] of changed) {
        const part = element('div', undefined, 'suggested-part');
        const now = element('div', undefined, 'was');
        now.append(element('p', 'Now', 'suggested-label'), show(key, recipe[key]));
        const then = element('div', undefined, 'becomes');
        then.append(element('p', 'Suggested', 'suggested-label'), show(key, proposed[key], true));
        part.append(element('h4', label), now, then);
        box.append(part);
    }
    return box;
}

function suggestionCard(suggestion, recipe, book, onChanged, { showRecipe = false } = {}) {
    const card = element('article', undefined, `suggestion ${suggestion.status}`);
    const { proposed, changed } = compare(suggestion, recipe);
    const head = element('p', undefined, 'suggestion-head');
    head.append(element('strong', suggestion.author_name), ` suggested ${changed.length ? changed.map(([, label]) => label.toLowerCase()).join(', ') : 'a change'} · ${when(suggestion.created_at)}`);
    if (showRecipe) card.append(link(recipe.title, `#${encodeURIComponent(recipe.id)}`, 'suggestion-recipe'));
    card.append(head);
    if (suggestion.note) card.append(element('p', `“${suggestion.note}”`, 'suggestion-note'));

    if (suggestion.status !== 'open') {
        const word = { accepted: 'Accepted', declined: 'Declined', withdrawn: 'Withdrawn' }[suggestion.status];
        const who = suggestion.status === 'withdrawn' ? '' : ` by ${suggestion.decided_by_name}`;
        card.append(element('p', `${word}${who} · ${when(suggestion.decided_at)}${suggestion.decision_note ? `: “${suggestion.decision_note}”` : ''}`, 'suggestion-status'));
        return card;
    }

    const details = element('details');
    const change = changed.length ? changeDetails(proposed, recipe, changed, suggestion) : null;
    details.append(element('summary', suggestion.photo ? 'See the change and the photo' : 'See the change'),
        change ?? element('p', 'This matches the recipe as it is now.', 'hint'));
    details.addEventListener('toggle', () => { if (details.open) change?.photo?.load(); });
    card.append(details);
    if (book.revisions.get(recipe.id) !== suggestion.base_revision) {
        card.append(element('p', 'The recipe has changed since this was suggested. Accepting it replaces those newer changes.', 'hint warning'));
    }

    const message = problemMessage();
    const actions = element('div', undefined, 'actions');
    if (canManage(book, recipe)) {
        const accept = button('Accept', 'primary', () => attempt(accept, message, async () => {
            const revision = book.revisions.get(recipe.id);
            try {
                await acceptSuggestion(suggestion, revision);
            } catch (error) {
                if (error.hint !== 'suggestion_outdated') throw error;
                if (!confirm(`${recipe.title} changed after ${suggestion.author_name} made this suggestion. Accepting it will replace those newer changes with the suggested version. Accept anyway?`)) return;
                await acceptSuggestion(suggestion, revision, { overNewerChanges: true });
            }
            toast(`Accepted. ${recipe.title} is updated.`);
            onChanged();
        }));
        const decline = button('Decline', 'secondary', () => attempt(decline, message, async () => {
            const note = prompt(`Decline ${suggestion.author_name}'s suggestion? You can add a short note for them (optional).`, '');
            if (note === null) return;
            await declineSuggestion(suggestion, note.trim());
            toast('Declined.');
            onChanged();
        }));
        actions.append(accept, decline);
    }
    if (suggestion.author_id === book.rights?.person) {
        const withdraw = button('Withdraw', 'secondary', () => attempt(withdraw, message, async () => {
            if (!confirm('Withdraw your suggestion?')) return;
            await withdrawSuggestion(suggestion);
            toast('Withdrawn.');
            onChanged();
        }));
        actions.append(withdraw);
    }
    if (actions.children.length) card.append(actions, message);
    return card;
}

// The Suggestions part of a recipe page: open ones first, then the last few decided. Editors only.
export function suggestionsSection(recipe, book, onChanged) {
    const all = book.suggestions.filter((item) => item.recipe_id === recipe.id);
    if (!all.length) return null;
    const section = element('section', undefined, 'suggestions');
    section.id = 'suggestions';
    const open = all.filter((item) => item.status === 'open');
    const decided = all.filter((item) => item.status !== 'open').slice(0, 5);
    section.append(element('h2', open.length ? `Suggestions (${open.length})` : 'Suggestions'),
        element('p', 'Only signed-in family see suggestions.', 'hint'),
        ...open.map((item) => suggestionCard(item, recipe, book, onChanged)));
    if (decided.length) {
        const history = element('details', undefined, 'suggestion-history');
        history.append(element('summary', 'Earlier suggestions'), ...decided.map((item) => suggestionCard(item, recipe, book, onChanged)));
        section.append(history);
    }
    return section;
}

// The Suggestions page (☰ › Suggestions): what waits for you, then your own open suggestions.
export function suggestionsPage(book, onChanged) {
    const byId = new Map([...book.recipes, ...book.archived.map((item) => item.recipe)].map((recipe) => [recipe.id, recipe]));
    const page = element('div', undefined, 'suggestions-page');
    page.append(element('h1', 'Suggestions'));
    const waiting = waitingForMe(book);
    const mine = openSuggestions(book).filter((item) => item.author_id === book.rights?.person && !waiting.includes(item));
    const list = (items) => items.filter((item) => byId.has(item.recipe_id))
        .map((item) => suggestionCard(item, byId.get(item.recipe_id), book, onChanged, { showRecipe: true }));
    page.append(element('h2', 'Waiting for you'),
        ...(waiting.length ? list(waiting) : [element('p', 'Nothing waiting. Suggestions on recipes you look after show up here.', 'hint')]));
    page.append(element('h2', 'Your suggestions'),
        ...(mine.length ? list(mine) : [element('p', 'You have no open suggestions. Open any recipe and choose … › Suggest a change.', 'hint')]));
    return page;
}
