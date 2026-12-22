// The cookbook cover: the first thing someone sees when they open the site. Scrolling down swings the cover
// open on its left edge, like a real book, and the recipes are underneath. The slim bar fades in once it is open.
// Shown once per visit (coming back home from a recipe goes straight to the recipes).
// With Reduce Motion on, the cover is an ordinary first screen that scrolls away, with no turning.
import { button, element } from './dom.js';
import { coverGhost } from './ghost.js';
import { icon } from './nav.js';

let shown = false; // once per page load
let teardown = null;

export function removeCover() {
    teardown?.();
    teardown = null;
}

// Adds the cover in front of the page. onSearch() is called when "Search recipes" on the cover is tapped.
export function showCover(page, onSearch) {
    if (shown) return;
    shown = true;
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

    // The distance scrolled to open the book. The recipes start right after it.
    const runway = element('div', undefined, 'cover-runway');
    runway.setAttribute('aria-hidden', 'true');

    const layer = element('div', undefined, `cover-layer${still ? ' still' : ''}`);
    const book = element('section', undefined, 'cover');
    book.setAttribute('aria-label', "Kaylee's Recipes, a cooking journal");
    const front = element('div', undefined, 'cover-front');
    const label = element('div', undefined, 'cover-label');
    label.append(element('p', "Kaylee's Recipes", 'cover-title'), element('p', 'A Cooking Journal', 'cover-subtitle'));
    const search = button(undefined, 'cover-search', () => { open(); onSearch(); });
    search.append(icon('find'), element('span', 'Search recipes'));
    const hint = button(undefined, 'cover-hint', open);
    hint.append(element('span', 'Scroll to open'), icon('down'));
    front.append(label, search, hint);
    const ghost = coverGhost(); // only for someone who found every secret recipe, now and then
    if (ghost) front.append(ghost);
    const inside = element('div', undefined, 'cover-inside'); // the endpaper, seen as the cover swings past halfway
    inside.setAttribute('aria-hidden', 'true');
    book.append(front, inside);
    const shade = element('div', undefined, 'cover-shade'); // the page under the cover, in its shadow
    shade.setAttribute('aria-hidden', 'true');
    layer.append(shade, book);

    page.before(runway);
    if (still) runway.replaceWith(layer); // an ordinary first screen, in the flow of the page
    else document.body.append(layer);
    document.body.classList.add('has-cover');

    const distance = () => runway.getBoundingClientRect().height || 1;
    // The cover is the size of the page under it, hinged on the page's left edge (rings included), so on a wide
    // screen the recipes stay hidden and the turning cover swings out over the desk, never over the recipes.
    function fit() {
        const box = page.getBoundingClientRect();
        const left = Math.max(8, box.left - 16);
        const right = Math.min(document.documentElement.clientWidth - 8, box.right + 8);
        document.body.style.setProperty('--cover-left', `${Math.round(left)}px`);
        document.body.style.setProperty('--cover-width', `${Math.round(Math.max(0, right - left))}px`);
    }
    function update() {
        const progress = Math.min(1, Math.max(0, window.scrollY / distance()));
        document.body.style.setProperty('--open', progress.toFixed(3));
        document.body.style.setProperty('--bar', Math.min(1, Math.max(0, (progress - 0.7) / 0.3)).toFixed(3));
        layer.classList.toggle('opened', progress >= 1);
    }
    let frame = 0;
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; update(); }); };
    const onResize = () => { fit(); onScroll(); };
    function open() {
        const target = still ? layer.offsetHeight : distance();
        window.scrollTo({ top: target, behavior: still ? 'auto' : 'smooth' });
    }
    if (!still) {
        window.addEventListener('scroll', onScroll, { passive: true });
        window.addEventListener('resize', onResize);
        fit();
        update();
    } else {
        document.body.style.setProperty('--bar', '1');
    }

    teardown = () => {
        window.removeEventListener('scroll', onScroll);
        window.removeEventListener('resize', onResize);
        cancelAnimationFrame(frame);
        runway.remove();
        layer.remove();
        document.body.classList.remove('has-cover');
        document.body.style.removeProperty('--open');
        document.body.style.removeProperty('--bar');
        document.body.style.removeProperty('--cover-left');
        document.body.style.removeProperty('--cover-width');
    };
}
