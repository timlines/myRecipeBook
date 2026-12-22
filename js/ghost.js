// The Percival Ghost: a hidden achievement. Opening every secret recipe page (data/surprises.json) unlocks it.
// Found secrets are remembered on this device only, by their ids, so each counts once however it was found.
// Nothing hints at it beforehand. Once unlocked, the ghost now and then peeks around the edge of the cover.
import { button, element } from './dom.js';

const FOUND = 'cookbook-secrets-found';
const UNLOCKED = 'cookbook-percival-ghost';

function read(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function write(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode: nothing is remembered */ }
}

export const ghostUnlocked = () => Boolean(read(UNLOCKED, null));

// Records that this secret was opened. allIds: every secret's id. Returns true only on the visit that unlocks it.
export function recordSecret(id, allIds) {
    const found = new Set(read(FOUND, []).filter((item) => typeof item === 'string'));
    found.add(id);
    write(FOUND, [...found].sort());
    if (ghostUnlocked() || !allIds.length || !allIds.every((each) => found.has(each))) return false;
    write(UNLOCKED, new Date().toISOString());
    return true;
}

// Santa hat and a Christmas greeting from December 1 to January 6.
export const christmasTime = (date = new Date()) => date.getMonth() === 11 || (date.getMonth() === 0 && date.getDate() <= 6);

const SVG = 'http://www.w3.org/2000/svg';
function draw(tag, attributes) {
    const node = document.createElementNS(SVG, tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    return node;
}

// The ghost itself, drawn in code: a little sheet ghost, wavy hem, two dot eyes and a smile.
export function ghostPicture({ hat = christmasTime() } = {}) {
    const svg = draw('svg', { viewBox: '0 0 64 72', width: '64', height: '72', class: 'ghost-picture', 'aria-hidden': 'true' });
    svg.append(
        draw('path', { d: 'M10 66V30a22 22 0 0 1 44 0v36l-7.3-6-7.4 6-7.3-6-7.3 6-7.4-6z', fill: '#fffaf0', stroke: '#5b4f45', 'stroke-width': '2', 'stroke-linejoin': 'round' }),
        draw('circle', { cx: '25', cy: '32', r: '3', fill: '#2b2420' }),
        draw('circle', { cx: '39', cy: '32', r: '3', fill: '#2b2420' }),
        draw('path', { d: 'M27 41q5 4 10 0', fill: 'none', stroke: '#2b2420', 'stroke-width': '2', 'stroke-linecap': 'round' }),
    );
    if (hat) {
        svg.append(
            draw('path', { d: 'M14 16q16-20 34-2l8 6-9-1q-17-8-33 2z', fill: '#b23a2e' }),
            draw('rect', { x: '11', y: '14', width: '38', height: '7', rx: '3.5', fill: '#fffaf0', stroke: '#d8cbb5' }),
            draw('circle', { cx: '57', cy: '20', r: '4', fill: '#fffaf0', stroke: '#d8cbb5' }),
        );
    }
    return svg;
}

// The card shown once, at the top of the page that completed the set. It sits in the page (nothing covers the
// recipe), and the × puts it away for good.
export function achievementCard(when = new Date()) {
    const card = element('section', undefined, 'achievement');
    card.setAttribute('role', 'status');
    card.setAttribute('aria-label', 'Secret achievement unlocked: The Percival Ghost');
    const close = button('×', 'achievement-close', () => card.remove());
    close.setAttribute('aria-label', 'Put this away');
    card.append(close, element('p', 'Secret achievement unlocked', 'achievement-kicker'), ghostPicture({ hat: christmasTime(when) }),
        element('h2', 'The Percival Ghost'), element('p', 'You found all four family secrets. You know too much.', 'achievement-text'));
    if (christmasTime(when)) {
        card.append(element('p', 'Merry Christmas!', 'achievement-greeting'), element('p', 'From our crazy family to yours.', 'achievement-text'));
    }
    return card;
}

// On the cover, once unlocked: about 1 visit in 3 the ghost peeks around the cover's right edge. Decoration only.
export function coverGhost(random = Math.random) {
    if (!ghostUnlocked() || random() >= 1 / 3) return null;
    const peek = element('div', undefined, 'cover-ghost');
    peek.setAttribute('aria-hidden', 'true');
    peek.append(ghostPicture());
    return peek;
}
