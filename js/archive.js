// The Archive page: recipes taken out of the book. Nothing is ever deleted, so any of them can come back.
// Only signed-in editors see this page; visitors never see archived recipes anywhere.
import { canManage, restoreRecipe } from './book.js';
import { button, element, link } from './dom.js';
import { attempt, problemMessage } from './editor.js';

const when = (time) => new Date(time).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

export function archivePage(book, refresh) {
    const page = element('div', undefined, 'manage');
    const message = problemMessage();
    const list = element('ul', undefined, 'category-list');
    for (const { recipe, archivedAt } of book.archived) {
        const item = element('li');
        const restore = button('Restore', 'secondary', () => attempt(restore, message, async () => {
            try {
                await restoreRecipe(recipe, book.revisions.get(recipe.id));
            } catch (error) {
                if (error.hint === 'revision_conflict') throw new Error(`Someone else changed ${recipe.title} just now, so it was not restored. Try again.`);
                throw error;
            }
            await refresh();
        }));
        restore.setAttribute('aria-label', `Restore ${recipe.title}`);
        // Only the recipe's steward or an owner can bring it back.
        item.append(element('span', `${recipe.title} (archived ${when(archivedAt)})`), ...(canManage(book, recipe) ? [restore] : []));
        list.append(item);
    }
    page.append(link('← All recipes', '#', 'back-link'), element('h1', 'Archive'),
        element('p', 'Archived recipes are hidden from the book. Restore one to put it back.', 'hint'), message,
        book.archived.length ? list : element('p', 'Nothing is archived.'));
    return page;
}
