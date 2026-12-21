// Small helper: create an element with text. textContent never interprets HTML.
export function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
}

export function button(text, className, onClick) {
    const node = element('button', text, className);
    node.type = 'button';
    if (onClick) node.addEventListener('click', onClick);
    return node;
}

export function link(text, href, className) {
    const node = element('a', text, className);
    node.href = href;
    return node;
}

// A labelled input, select or textarea. Extra properties are copied onto the control.
export function field(label, tag, properties = {}, hint = '') {
    const wrapper = element('label', undefined, 'field');
    const control = Object.assign(element(tag), properties);
    wrapper.append(element('span', label, 'field-label'));
    if (hint) wrapper.append(element('span', hint, 'hint'));
    wrapper.append(control);
    return { wrapper, control };
}

// localStorage can be blocked or full. The app must keep working without it.
export const storage = {
    get(key) {
        try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
    },
    // Returns false when it could not be saved, so the page can say so.
    set(key, value) {
        try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch { return false; }
    },
    remove(key) {
        try { localStorage.removeItem(key); } catch { /* nothing to remove */ }
    },
};
