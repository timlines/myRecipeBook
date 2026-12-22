// The Photos page, for owners: every photo in storage, what uses it, and removing the ones nobody needs.
// The database decides what may be removed (docs/photo-removal.md); this page only asks and shows.
//   Cleanup   photos nothing uses. Photos used by recipes, history or open suggestions cannot be chosen.
//   Privacy   a personal photo uploaded by mistake, even if recipes use them. Needs a reason.
// Either way: choose, look at the preview, give a reason, and confirm once.
import { cancelRemoval, carryOutRemoval, photoInventory, prepareRemoval, readRemovals } from './book.js';
import { photoUrl, readSuggestedPhoto } from './supabase.js';
import { attempt, problemMessage } from './editor.js';
import { button, element, field } from './dom.js';
import { usedBy } from './photos-words.js';

const NOT_NEEDED = ['unused', 'stray copy', 'abandoned upload', 'declined', 'withdrawn', 'private original'];
const LABELS = {
    'in use': 'In use', unused: 'Unused', 'stray copy': 'Stray copy', 'abandoned upload': 'Abandoned upload',
    declined: 'Declined suggestion', withdrawn: 'Withdrawn suggestion', 'private original': 'Private original', duplicate: 'Duplicate',
};
const when = (stamp) => new Date(stamp).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const size = (bytes) => (bytes ? `${Math.max(1, Math.round(bytes / 1024))} KB` : '');
const key = (photo) => `${photo.bucket_id}/${photo.name}`;

function thumbnail(photo) {
    const image = element('img', undefined, 'photo-thumb');
    image.alt = '';
    image.loading = 'lazy';
    image.addEventListener('error', () => image.replaceWith(element('div', 'Cannot show', 'photo-thumb photo-placeholder')));
    if (photo.bucket_id === 'recipe-photos') image.src = photoUrl(photo.name);
    else readSuggestedPhoto(photo.name).then((blob) => { image.src = URL.createObjectURL(blob); },
        () => image.dispatchEvent(new Event('error'))); // private: read with the owner's own login
    return image;
}

function tile(photo, { checked, disabled, onChange }) {
    const box = element('label', undefined, 'photo-tile');
    const choose = Object.assign(element('input'), { type: 'checkbox', checked, disabled });
    choose.setAttribute('aria-label', `Choose ${photo.name}`);
    choose.addEventListener('change', () => onChange(choose.checked));
    const labels = element('p', undefined, 'photo-labels');
    labels.append(...photo.labels.map((label) => element('span', LABELS[label] ?? label, `chip ${label === 'in use' ? 'in-use' : ''}`)));
    box.append(choose, thumbnail(photo), labels, element('p', usedBy(photo.uses), 'hint'),
        element('p', [size(photo.size), photo.bucket_id === 'suggested-photos' ? 'private' : 'public'].filter(Boolean).join(' · '), 'hint'));
    if (photo.waiting_removal) box.append(element('p', `In removal #${photo.waiting_removal}`, 'hint'));
    return box;
}

// After a removal: what was removed, and anything that was not, with why.
function reportOf(report) {
    const box = element('section', undefined, 'removal-report');
    box.setAttribute('role', 'status');
    const total = report.removed.length + report.waiting.length + report.not_removed.length;
    box.append(element('h2', `Removed ${report.removed.length} of ${total} photo${total === 1 ? '' : 's'}`));
    if (report.waiting.length) box.append(element('p', `Not removed yet: ${report.waiting.join(', ')}. The approval lasts 24 hours; try again below.`));
    for (const item of report.not_removed) box.append(element('p', `Not removed: ${item.name}${item.why ? ` (${item.why})` : ''}`));
    if (report.problem) box.append(element('p', report.problem, 'problem'));
    return box;
}

// The removal's own record, as kept for ever.
function removalRow(removal, refresh, message) {
    const files = removal.photo_removal_items ?? [];
    const row = element('li', undefined, 'removal-row');
    const removed = files.filter((file) => file.status === 'removed').length;
    row.append(element('p', `#${removal.id} ${removal.kind === 'privacy' ? 'Privacy removal' : 'Cleanup'}: ${removal.reason}`, 'removal-title'),
        element('p', [`Prepared by ${removal.prepared_by_name}, ${when(removal.prepared_at)}`,
            removal.approved_at && `approved by ${removal.approved_by_name}, ${when(removal.approved_at)}`,
            removal.status === 'cancelled' ? `cancelled by ${removal.cancelled_by_name}` : `${removed} of ${files.length} removed`]
            .filter(Boolean).join(' · '), 'hint'));
    const photos = files.map(({ bucket_id, name }) => ({ bucket_id, name }));
    if (removal.status === 'prepared') {
        // Prepared by the agent (or earlier): an owner looks at it and approves it here.
        const review = button(`Review ${files.length} photo${files.length === 1 ? '' : 's'}`, 'secondary', () => {
            row.replaceWith(preview({ ...removal, photos, uses: files }, refresh));
        });
        const cancel = button('Cancel', 'secondary', () => attempt(cancel, message, async () => { await cancelRemoval(removal.id); await refresh(); }));
        row.append(review, cancel);
    } else if (removal.status === 'approved') {
        const again = button('Finish removing', 'primary', () => attempt(again, message, async () => {
            const waiting = files.filter((file) => file.status === 'waiting').map(({ bucket_id, name }) => ({ bucket_id, name }));
            const report = await carryOutRemoval({ id: removal.id, photos: waiting }, { approved: true });
            await refresh(reportOf(report));
        }));
        row.append(again);
    }
    return row;
}

// The last step: the chosen photos, large enough to recognize, and one button that removes them all.
function preview(removal, refresh) {
    const section = element('section', undefined, 'removal-preview');
    const message = problemMessage();
    const privacy = removal.kind === 'privacy';
    section.append(element('h2', `Remove ${removal.photos.length} photo${removal.photos.length === 1 ? '' : 's'} for good?`),
        element('p', privacy
            ? 'Privacy removal. These photos are removed even though recipes or history use them. Recipes and their history stay exactly as they are and show "Photo removed" instead. This cannot be undone.'
            : 'Nothing uses these photos. Recipes and history are not touched. This cannot be undone.', 'hint'));
    if (removal.reason) section.append(element('p', `Reason: ${removal.reason}`));
    const grid = element('div', undefined, 'photo-grid');
    removal.photos.forEach((photo, index) => {
        const item = element('figure', undefined, 'photo-tile');
        item.append(thumbnail(photo), element('figcaption', usedBy(removal.uses?.[index]?.uses ?? photo.uses), 'hint'));
        grid.append(item);
    });
    const confirm = button(`Remove ${removal.photos.length} permanently`, 'danger', () => attempt(confirm, message, async () => {
        await refresh(reportOf(await carryOutRemoval(removal)));
    }));
    // Back from a removal made on this page cancels it; one the agent prepared stays waiting.
    const back = button('Back', 'secondary', () => attempt(back, message, async () => {
        if (removal.madeHere) await cancelRemoval(removal.id);
        await refresh();
    }));
    section.append(grid, message, confirm, back);
    return section;
}

export function photosPage() {
    const page = element('section', undefined, 'photos-page');
    const message = problemMessage();
    page.append(element('h1', 'Photos'), element('p', 'Loading photos…', 'hint'));

    async function show(notice) {
        const [photos, removals] = await Promise.all([photoInventory(), readRemovals()]);
        const chosen = new Set();
        let kind = 'cleanup';
        const content = [element('h1', 'Photos')];
        if (notice) content.push(notice);

        const open = removals.filter((removal) => ['prepared', 'approved'].includes(removal.status));
        if (open.length) {
            const list = element('ul', undefined, 'removal-list');
            list.append(...open.map((removal) => removalRow(removal, show, message)));
            content.push(element('h2', 'Waiting for you'), list);
        }

        const bar = element('div', undefined, 'removal-bar');
        const count = element('span', 'Nothing chosen');
        const reason = field('Why remove them?', 'input', { maxLength: 500, placeholder: 'Test shots, blurry duplicates…' });
        const next = button('Remove…', 'primary', () => attempt(next, message, async () => {
            const picked = photos.filter((photo) => chosen.has(key(photo)));
            const prepared = await prepareRemoval(picked.map(({ bucket_id, name }) => ({ bucket_id, name })), kind, reason.control.value);
            page.replaceChildren(preview({ ...prepared, madeHere: true }, show));
        }));
        next.disabled = true;
        const update = () => {
            count.textContent = chosen.size ? `${chosen.size} chosen` : 'Nothing chosen';
            next.disabled = !chosen.size;
        };

        const grids = element('div');
        const draw = () => {
            grids.replaceChildren();
            const notNeeded = photos.filter((photo) => !photo.labels.includes('in use'));
            const inUse = photos.filter((photo) => photo.labels.includes('in use'));
            const section = (title, list, disabled) => {
                const grid = element('div', undefined, 'photo-grid');
                grid.append(...list.map((photo) => tile(photo, {
                    checked: chosen.has(key(photo)), disabled: disabled || Boolean(photo.waiting_removal),
                    onChange: (on) => { if (on) chosen.add(key(photo)); else chosen.delete(key(photo)); update(); },
                })));
                grids.append(element('h2', `${title} (${list.length})`), list.length ? grid : element('p', 'None.', 'hint'));
            };
            section('Not needed', notNeeded.sort((a, b) => NOT_NEEDED.indexOf(a.labels[0]) - NOT_NEEDED.indexOf(b.labels[0])), false);
            section('In use', inUse, kind !== 'privacy');
        };

        const mode = button('Privacy removal…', 'secondary', () => {
            kind = kind === 'privacy' ? 'cleanup' : 'privacy';
            chosen.clear();
            mode.textContent = kind === 'privacy' ? 'Back to cleanup' : 'Privacy removal…';
            explain.textContent = kind === 'privacy'
                ? 'Privacy removal: for a personal photo uploaded by mistake. You can choose photos that are in use. Recipes keep their history and show "Photo removed".'
                : 'Choose photos nothing uses. Photos in use can only go with a privacy removal.';
            reason.control.placeholder = kind === 'privacy' ? 'Required: what the photo shows and why it must go' : 'Test shots, blurry duplicates…';
            update();
            draw();
        });
        const explain = element('p', 'Choose photos nothing uses. Photos in use can only go with a privacy removal.', 'hint');
        bar.append(count, reason.wrapper, next, message); // problems show beside the button that caused them
        draw();
        update();

        const history = removals.filter((removal) => !open.includes(removal));
        const past = element('ul', undefined, 'removal-list');
        past.append(...history.map((removal) => removalRow(removal, show, message)));
        content.push(explain, mode, grids, bar, element('h2', 'Earlier removals'), history.length ? past : element('p', 'None yet.', 'hint'));
        page.replaceChildren(...content);
    }

    show().catch((error) => { message.textContent = error.message; page.replaceChildren(element('h1', 'Photos'), message); });
    return page;
}
