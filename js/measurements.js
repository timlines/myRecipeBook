// Turns stored ingredients into kitchen-friendly text.
// Example: { amount: "2/3", unit: "cup", name: "milk" } -> "⅔ cup milk"
// Amounts are stored as text, exactly as the recipe gives them, so nothing is lost to rounding.

const FRACTION_SYMBOLS = {
    '1/8': '⅛', '1/4': '¼', '1/3': '⅓', '3/8': '⅜', '1/2': '½',
    '5/8': '⅝', '2/3': '⅔', '3/4': '¾', '7/8': '⅞',
};
const SYMBOL_TO_FRACTION = Object.fromEntries(
    Object.entries(FRACTION_SYMBOLS).map(([fraction, symbol]) => [symbol, fraction]),
);
const SYMBOLS = new RegExp(`\\s*([${Object.values(FRACTION_SYMBOLS).join('')}])`, 'g');

// Units that change when there is more than one. Abbreviations (tsp, tbsp, oz, lb) stay the same.
const PLURAL_UNITS = {
    cup: 'cups', pint: 'pints', quart: 'quarts', gallon: 'gallons',
    stick: 'sticks', can: 'cans', jar: 'jars', package: 'packages', box: 'boxes', bag: 'bags',
    clove: 'cloves', slice: 'slices', piece: 'pieces', bunch: 'bunches', stalk: 'stalks',
    sprig: 'sprigs', head: 'heads', pinch: 'pinches', dash: 'dashes',
};
export const KNOWN_UNITS = ['tsp', 'tbsp', 'fl oz', 'oz', 'lb', 'g', 'kg', 'ml', 'l', ...Object.keys(PLURAL_UNITS)];

// One number: "2", "1.5", "2/3" or "1 1/2". Returns null for anything else.
function parseNumber(text) {
    const match = /^(?:(\d+(?:\.\d+)?)|(?:(\d+) )?(\d+)\/(\d+))$/.exec(text);
    if (!match) return null;
    const [, plain, whole = 0, top, bottom] = match;
    const value = plain !== undefined ? Number(plain) : Number(whole) + Number(top) / Number(bottom);
    return Number.isFinite(value) && value > 0 ? value : null;
}

// Splits an amount into one number, or two for a range such as "2-3". Returns null if unreadable.
// A leading "~" marks an approximate amount ("~1" tsp salt, for "to taste"): parts.approximate is then true.
export function parseAmount(amount) {
    const approximate = /^\s*~/.test(amount);
    const parts = amount
        .replace(/^\s*~\s*/, '')
        .replace(SYMBOLS, (_, symbol) => ` ${SYMBOL_TO_FRACTION[symbol]}`)
        .trim()
        .split(/\s*[-–]\s*/)
        .map((text) => ({ text, value: parseNumber(text) }));
    if (parts.length > 2 || parts.some((part) => part.value === null)) return null;
    if (parts.length === 2 && parts[0].value >= parts[1].value) return null;
    parts.approximate = approximate;
    return parts;
}

export function formatAmount(amount) {
    const parts = parseAmount(amount);
    if (!parts) return amount; // show unexpected text as written rather than hide it
    return (parts.approximate ? '~' : '') + parts
        .map(({ text }) => text.replace(/ ?\b(\d+\/\d+)$/, (original, fraction) => FRACTION_SYMBOLS[fraction] ?? original))
        .join('–');
}

export function formatIngredient({ amount, unit, name }) {
    if (!amount) return name; // e.g. "salt to taste"
    const largest = parseAmount(amount)?.at(-1).value ?? 1;
    const shownUnit = largest > 1 ? (PLURAL_UNITS[unit] ?? unit) : unit;
    return [formatAmount(amount), shownUnit, name].filter(Boolean).join(' ');
}
