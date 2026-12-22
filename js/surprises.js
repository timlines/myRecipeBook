// Family surprises from data/surprises.json: a splash line on the home page and secret recipes.
// They are not recipes: nothing here is counted, listed, imported, backed up or seen by the agent tool.
// If the file is missing or broken, the site simply has no surprises.
const LAST_SPLASH = 'cookbook-last-splash';

let loading = null;
let splash = null; // chosen once per page load, so it stays put while browsing

export function loadSurprises() {
    loading ??= fetch('data/surprises.json').then((response) => (response.ok ? response.json() : {}))
        .catch(() => ({}))
        .then((data) => ({
            splash: Array.isArray(data.splash) ? data.splash : [],
            splashChance: Number.isFinite(data.splashChance) ? Math.min(1, Math.max(0, data.splashChance)) : 0.2,
            secrets: Array.isArray(data.secrets) ? data.secrets : [],
        }));
    return loading;
}

// A line for this visit: weighted (weight 0.5 is half as likely), and never the one this device saw last time.
export function chooseSplash(lines, random = Math.random) {
    let last = '';
    try { last = localStorage.getItem(LAST_SPLASH) ?? ''; } catch { /* private mode: no memory */ }
    const options = lines.filter((line) => line?.text && (lines.length < 2 || line.text !== last));
    if (!options.length) return '';
    const total = options.reduce((sum, line) => sum + (line.weight ?? 1), 0);
    let roll = random() * total;
    const picked = options.find((line) => (roll -= line.weight ?? 1) < 0) ?? options.at(-1);
    try { localStorage.setItem(LAST_SPLASH, picked.text); } catch { /* fine */ }
    return picked.text;
}

// Most page loads show no line at all: it turns up now and then, like a happy accident, and is gone on refresh.
export async function splashLine(random = Math.random) {
    if (splash === null) {
        const { splash: lines, splashChance } = await loadSurprises();
        splash = random() < splashChance ? chooseSplash(lines) : '';
    }
    return splash;
}

// Search words are compared whole: case, spaces and "&" spacing don't matter, but "spa" finds nothing.
const plain = (text) => String(text).toLowerCase().replace(/\s+/g, ' ').replace(/ ?& ?/g, '&').trim();

export function findSecret(secrets, text) {
    const wanted = plain(text);
    return wanted ? secrets.find((secret) => (secret.words ?? []).some((word) => plain(word) === wanted)) ?? null : null;
}
