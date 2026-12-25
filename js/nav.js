// Navigation, modeled on the Claude and ChatGPT phone apps:
//   ☰ (top left, every page) opens a drawer: Pinned, Recent, All recipes, More (editors), and along the
//     bottom Settings, a search box and, for editors, New recipe.
//   … (top right, recipe pages) opens that recipe's actions: Pin, Find in recipe, Share, Keep screen awake,
//     and for family editors New recipe plus Edit and Archive (their own recipes; owners: any) or Suggest a change.
// Pins and recent recipes are per device, kept in this browser.
import { archiveRecipe, canManage, isEditor, isOwner, waitingForMe } from './book.js';
import { button, element, link, storage } from './dom.js';
import { findRecipes } from './search.js';
import { isSignedIn } from './supabase.js';
import { readSettings, saveSettings, supported } from './wake-lock.js';

const PINNED = 'recipes-pinned';
const RECENT = 'recipes-recent';
const RECENT_LIMIT = 8;

const ids = (key) => (Array.isArray(storage.get(key)) ? storage.get(key).filter((id) => typeof id === 'string') : []);
export const isPinned = (id) => ids(PINNED).includes(id);
export function togglePin(id) {
    const pinned = ids(PINNED);
    storage.set(PINNED, pinned.includes(id) ? pinned.filter((item) => item !== id) : [id, ...pinned]);
    return !pinned.includes(id);
}
export function rememberRecent(id) {
    storage.set(RECENT, [id, ...ids(RECENT).filter((item) => item !== id)].slice(0, RECENT_LIMIT));
}

const ICONS = {
    menu: 'M4 7h16M4 12h11M4 17h16',
    more: '',
    pin: 'M9 4h6l-1 6 4 3H6l4-3zM12 13v7',
    find: 'M20 20l-4.5-4.5M11 17a6 6 0 1 0 0-12 6 6 0 0 0 0 12z',
    share: 'M12 15V4M8 8l4-4 4 4M5 13v6h14v-6',
    sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
    edit: 'M4 20h4L19 9l-4-4L4 16z',
    plus: 'M12 5v14M5 12h14',
    archive: 'M4 5h16v4H4zM6 9v10h12V9M10 13h4',
    settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z',
    close: 'M6 6l12 12M18 6 6 18',
    down: 'M6 9l6 6 6-6',
    filter: 'M4 7h16M7 12h10M10 17h4',
    // Categories (unknown names fall back to the star).
    'All recipes': 'M3 6c3-1.5 6-1.5 9 1 3-2.5 6-2.5 9-1v12c-3-1-6-1-9 1-3-2-6-2-9-1zM12 7v13',
    Appetizers: 'M3 18L13 6l8 5v7zM8 15.5a1 1 0 1 0 .1 0M15 14a1.5 1.5 0 1 0 .1 0M12 11a.8.8 0 1 0 .1 0',
    Breads: 'M5 11a3.5 3.5 0 0 1 1-7h12a3.5 3.5 0 0 1 1 7v8H5zM9.5 7.5l1 2M13.5 7.5l1 2',
    Breakfast: 'M2.5 12a6.5 6.5 0 1 0 13 0 6.5 6.5 0 1 0-13 0M15.5 12h6M7 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0',
    'Main Dishes': 'M3 10h18M5 10v6a4 4 0 0 0 4 4h6a4 4 0 0 0 4-4v-6M9 7c0-2.5 6-2.5 6 0M2 12h3M19 12h3',
    'Soups & Salads': 'M3 11h18a9 9 0 0 1-18 0zM9 7c0-1.5 1.5-1.5 1.5-3M14 7c0-1.5 1.5-1.5 1.5-3',
    Sides: 'M15 6l3 3L7 20l-3 1 1-3zM10 12l1.5 1.5M7.5 15l1.5 1.5M16 5c0-1.5 1-2.5 3-2.5M19 8c1.5 0 2.5-1 2.5-3',
    Desserts: 'M3 19h18v-6L3 15zM3 15l18-8v6M17 4.5a1.2 1.2 0 1 0 .1 0',
    Other: 'M12 3l2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 16.4 6.8 19.2l1-5.9-4.3-4.1 5.9-.8z',
};
export function icon(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.classList.add('icon');
    if (name === 'more') {
        for (const x of [5, 12, 19]) {
            const dot = document.createElementNS(svg.namespaceURI, 'circle');
            dot.setAttribute('cx', x); dot.setAttribute('cy', 12); dot.setAttribute('r', 2);
            dot.setAttribute('fill', 'currentColor');
            svg.append(dot);
        }
    } else {
        const path = document.createElementNS(svg.namespaceURI, 'path');
        path.setAttribute('d', ICONS[name] ?? ICONS.Other);
        svg.append(path);
    }
    return svg;
}

// A short message at the bottom of the screen.
export function toast(text) {
    const box = element('p', text, 'toast');
    box.setAttribute('role', 'status');
    document.body.append(box);
    setTimeout(() => box.remove(), 3500);
}

function menuRow(label, iconName, action, className = '') {
    const row = button(undefined, `menu-row ${className}`.trim(), action);
    row.append(icon(iconName), element('span', label));
    return row;
}

// ---------- ☰ drawer ----------

let drawer = null;
let openedFrom = null;

export function closeDrawer() {
    if (!drawer) return;
    drawer.remove();
    drawer = null;
    document.getElementById('menu-button')?.setAttribute('aria-expanded', 'false');
    document.removeEventListener('keydown', onDrawerKey);
    openedFrom?.focus();
}
function onDrawerKey(event) {
    if (event.key === 'Escape') closeDrawer();
}

function recipeLinks(recipes) {
    const list = element('ul', undefined, 'drawer-list');
    list.append(...recipes.map((recipe) => {
        const item = element('li');
        item.append(link(recipe.title, `#${encodeURIComponent(recipe.id)}`, 'menu-row'));
        return item;
    }));
    return list;
}

export function openDrawer(book) {
    if (drawer) return closeDrawer();
    openedFrom = document.activeElement;
    const signedIn = isEditor(book);
    const byId = new Map(book.recipes.map((recipe) => [recipe.id, recipe]));
    const pick = (key) => ids(key).map((id) => byId.get(id)).filter(Boolean);

    const backdrop = button(undefined, 'drawer-backdrop', closeDrawer);
    backdrop.setAttribute('aria-label', 'Close menu');
    backdrop.tabIndex = -1;

    const panel = element('nav', undefined, 'drawer');
    panel.id = 'drawer';
    panel.setAttribute('aria-label', 'Cookbook');
    const heading = element('div', undefined, 'drawer-heading');
    // The title goes home, like the one on the page.
    heading.append(link("Kaylee's Recipes", '#', 'drawer-title'), element('p', 'A Cooking Journal', 'drawer-subtitle'));

    const body = element('div', undefined, 'drawer-body');
    const browse = element('div');
    const pinned = pick(PINNED);
    const recent = pick(RECENT).filter((recipe) => !pinned.includes(recipe));
    if (pinned.length) browse.append(element('h2', 'Pinned', 'drawer-label'), recipeLinks(pinned));
    if (recent.length) browse.append(element('h2', 'Recent', 'drawer-label'), recipeLinks(recent));
    if (!pinned.length && !recent.length) browse.append(element('p', 'Recipes you open or pin appear here.', 'drawer-empty'));
    browse.append(link(`All recipes (${book.recipes.length})`, '#', 'menu-row all-recipes'), link("What's New", '#/whats-new', 'menu-row'), link('About This Cookbook', '#/about', 'menu-row'));
    if (signedIn) {
        const waiting = waitingForMe(book).length;
        const suggestions = link('Suggestions', '#/suggestions', 'menu-row');
        if (waiting) suggestions.append(element('span', String(waiting), 'badge'));
        suggestions.setAttribute('aria-label', waiting ? `Suggestions, ${waiting} waiting for you` : 'Suggestions');
        browse.append(element('h2', 'More', 'drawer-label'), suggestions, link('Archive', '#/archive', 'menu-row'));
        if (isOwner(book)) browse.append(link('Manage', '#/manage', 'menu-row'));
    } else if (book.live && !isSignedIn()) {
        browse.append(link('Sign in to edit', '#/login', 'menu-row'));
    }
    const results = element('div');
    results.hidden = true;
    body.append(browse, results);

    const bottom = element('div', undefined, 'drawer-bottom');
    const settings = link(undefined, '#/settings', 'round-button');
    settings.setAttribute('aria-label', 'Settings');
    settings.append(icon('settings'));
    const search = element('input', undefined, 'drawer-search');
    search.type = 'search';
    search.placeholder = 'Search recipes';
    search.setAttribute('aria-label', 'Search recipes');
    search.addEventListener('input', () => {
        const text = search.value.trim();
        browse.hidden = Boolean(text);
        results.hidden = !text;
        if (!text) return;
        const found = findRecipes(book.recipes, { text }).slice(0, 25);
        results.replaceChildren(element('h2', 'Matches', 'drawer-label'),
            found.length ? recipeLinks(found) : element('p', 'No recipes found.', 'drawer-empty'));
    });
    bottom.append(settings, search);
    if (signedIn) {
        const add = link(undefined, '#/new', 'round-button dark');
        add.setAttribute('aria-label', 'New recipe');
        add.append(icon('plus'));
        bottom.append(add);
    }

    panel.append(heading, body, bottom);
    drawer = element('div', undefined, 'drawer-layer');
    drawer.append(backdrop, panel);
    document.body.append(drawer);
    document.getElementById('menu-button')?.setAttribute('aria-expanded', 'true');
    document.addEventListener('keydown', onDrawerKey);
    // Every link in the drawer leads somewhere: close it on the way.
    panel.addEventListener('click', (event) => { if (event.target.closest('a')) closeDrawer(); });
    (panel.querySelector('a.menu-row') ?? search).focus();
}

// ---------- ☀ Keep Screen Awake ----------

// A round sun button beside …: filled while the screen is being kept on, an outline otherwise.
// Tapping it turns the setting on or off for this device. Hidden where the browser can't keep the screen on.
export function awakeButton() {
    const sun = button(undefined, 'round-button awake-button', () => {
        const on = !readSettings().keepAwake;
        saveSettings({ keepAwake: on });
        toast(on ? 'The screen will stay on while a recipe is open.' : 'The screen can sleep as usual.');
    });
    sun.append(icon('sun'));
    sun.hidden = !supported();
    const show = (state) => {
        const on = state === 'on';
        sun.classList.toggle('on', on);
        sun.setAttribute('aria-pressed', String(readSettings().keepAwake));
        sun.setAttribute('aria-label', on ? 'Keep screen awake: on' : state === 'paused'
            ? 'Keep screen awake: paused, touch the page to resume' : 'Keep screen awake: off');
        sun.title = sun.getAttribute('aria-label');
    };
    show('off');
    return { button: sun, show };
}

// ---------- … recipe actions ----------

let popover = null;
function closeActions() {
    if (!popover) return;
    popover.remove();
    popover = null;
    document.removeEventListener('keydown', onActionsKey);
    const more = document.getElementById('page-actions-button');
    more?.setAttribute('aria-expanded', 'false');
    more?.focus();
}
function onActionsKey(event) {
    if (event.key === 'Escape') closeActions();
}

// The … button for a recipe page. onChanged() reloads the page after an action that changes the cookbook.
export function recipeActions({ recipe, book, article, onChanged }) {
    const signedIn = isEditor(book);
    const more = button(undefined, 'round-button');
    more.id = 'page-actions-button';
    more.setAttribute('aria-label', 'Recipe actions');
    more.setAttribute('aria-haspopup', 'menu');
    more.setAttribute('aria-expanded', 'false');
    more.append(icon('more'));
    more.addEventListener('click', () => {
        if (popover) return closeActions();
        const menu = element('div', undefined, 'actions-menu');
        menu.setAttribute('role', 'menu');
        const act = (fn) => async () => { closeActions(); await fn(); };
        menu.append(
            menuRow(isPinned(recipe.id) ? 'Unpin' : 'Pin', 'pin', act(() => toast(togglePin(recipe.id) ? 'Pinned to your menu.' : 'Unpinned.'))),
            menuRow('Find in recipe', 'find', act(() => findInRecipe(article))),
            menuRow('Share', 'share', act(() => share(recipe))),
        );
        if (signedIn && canManage(book, recipe)) {
            menu.append(element('hr'),
                menuRow('Edit recipe', 'edit', act(() => { location.hash = `#/edit/${encodeURIComponent(recipe.id)}`; })),
                menuRow('New recipe', 'plus', act(() => { location.hash = '#/new'; })),
                menuRow('Archive', 'archive', act(() => archive(recipe, book, onChanged)), 'danger-row'));
        } else if (signedIn) {
            menu.append(element('hr'),
                menuRow('Suggest a change', 'edit', act(() => { location.hash = `#/suggest/${encodeURIComponent(recipe.id)}`; })),
                menuRow('New recipe', 'plus', act(() => { location.hash = '#/new'; })));
        }
        for (const row of menu.querySelectorAll('button')) row.setAttribute('role', 'menuitem');
        const backdrop = button(undefined, 'actions-backdrop', closeActions);
        backdrop.setAttribute('aria-label', 'Close recipe actions');
        backdrop.tabIndex = -1;
        popover = element('div', undefined, 'actions-layer');
        popover.append(backdrop, menu);
        document.body.append(popover);
        more.setAttribute('aria-expanded', 'true');
        document.addEventListener('keydown', onActionsKey);
        menu.querySelector('button').focus();
    });
    return more;
}

async function archive(recipe, book, onChanged) {
    if (!confirm(`Archive "${recipe.title}"? It leaves the cookbook, and can be restored from the Archive page.`)) return;
    try {
        await archiveRecipe(recipe, book.revisions.get(recipe.id));
        toast(`"${recipe.title}" was archived.`);
        location.hash = '#';
        onChanged?.();
    } catch (error) {
        toast(error.message);
    }
}

async function share(recipe) {
    const url = location.href;
    if (navigator.share) {
        try { await navigator.share({ title: recipe.title, url }); } catch { /* closed without sharing */ }
        return;
    }
    try {
        await navigator.clipboard.writeText(url);
        toast('Link copied.');
    } catch {
        toast(`Copy this link: ${url}`);
    }
}

// ---------- Find in recipe ----------

function clearMarks(root) {
    for (const mark of root.querySelectorAll('mark.found')) mark.replaceWith(document.createTextNode(mark.textContent));
    root.normalize();
}

function markMatches(root, text) {
    clearMarks(root);
    if (!text) return [];
    const needle = text.toLowerCase();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) if (walker.currentNode.textContent.toLowerCase().includes(needle)) nodes.push(walker.currentNode);
    const marks = [];
    for (const node of nodes) {
        const parts = [];
        let rest = node.textContent;
        let at;
        while ((at = rest.toLowerCase().indexOf(needle)) !== -1) {
            if (at) parts.push(document.createTextNode(rest.slice(0, at)));
            const mark = element('mark', rest.slice(at, at + needle.length), 'found');
            parts.push(mark);
            marks.push(mark);
            rest = rest.slice(at + needle.length);
        }
        if (rest) parts.push(document.createTextNode(rest));
        node.replaceWith(...parts);
    }
    return marks;
}

let findBar = null;
export function closeFind() {
    if (!findBar) return;
    clearMarks(findBar.article);
    findBar.remove();
    findBar = null;
}

function findInRecipe(article) {
    if (findBar) return findBar.querySelector('input').focus();
    findBar = element('div', undefined, 'find-bar');
    findBar.article = article;
    const input = element('input');
    input.type = 'search';
    input.placeholder = 'Find in recipe';
    input.setAttribute('aria-label', 'Find in recipe');
    const count = element('span', '', 'find-count');
    count.setAttribute('role', 'status');
    let marks = [];
    let current = 0;
    const show = () => {
        marks.forEach((mark, index) => mark.classList.toggle('current', index === current));
        if (marks[current]) marks[current].scrollIntoView({ block: 'center', behavior: 'smooth' });
        count.textContent = input.value ? (marks.length ? `${current + 1} of ${marks.length}` : 'Not found') : '';
    };
    input.addEventListener('input', () => { marks = markMatches(article, input.value.trim()); current = 0; show(); });
    input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' && marks.length) { current = (current + 1) % marks.length; show(); }
        if (event.key === 'Escape') closeFind();
    });
    const next = button(undefined, 'round-button small', () => { if (marks.length) { current = (current + 1) % marks.length; show(); } });
    next.setAttribute('aria-label', 'Next match');
    next.textContent = '↓';
    const done = button(undefined, 'round-button small', closeFind);
    done.setAttribute('aria-label', 'Close find');
    done.append(icon('close'));
    findBar.append(input, count, next, done);
    document.body.append(findBar);
    input.focus();
}
