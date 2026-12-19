// Lets people type ingredients naturally, one per line, and turns each line into amount, unit and name.
// Anything it cannot read with certainty stays in the name exactly as typed, so nothing is guessed.
import { KNOWN_UNITS, parseAmount } from './measurements.js';

const ALIASES = {
    teaspoon: 'tsp', tsps: 'tsp', tablespoon: 'tbsp', tbsps: 'tbsp', tbs: 'tbsp', c: 'cup',
    ounce: 'oz', pound: 'lb', lbs: 'lb', gram: 'g', pkg: 'package', pt: 'pint', qt: 'quart', gal: 'gallon',
};

function readUnit(word) {
    const bare = word.replace(/\.$/, '');
    if (bare === 'T') return 'tbsp';
    if (bare === 't') return 'tsp';
    const lower = bare.toLowerCase();
    for (const form of [lower, lower.replace(/s$/, ''), lower.replace(/es$/, '')]) {
        if (KNOWN_UNITS.includes(form)) return form;
        if (Object.hasOwn(ALIASES, form)) return ALIASES[form];
    }
    return '';
}

export function parseIngredient(line) {
    const words = line.trim().split(/\s+/);
    // Take the longest start that reads as an amount, such as "1 1/2 - 2".
    let count = Math.min(5, words.length - 1);
    while (count > 0 && !parseAmount(words.slice(0, count).join(' '))) count -= 1;
    if (!count) return { amount: '', unit: '', name: words.join(' ') };

    const amount = words.slice(0, count).join(' ');
    const rest = words.slice(count);
    if (rest.length > 2 && /^fl\.?$/i.test(rest[0]) && readUnit(rest[1]) === 'oz') {
        return { amount, unit: 'fl oz', name: rest.slice(2).join(' ') };
    }
    const unit = rest.length > 1 ? readUnit(rest[0]) : ''; // "3 cloves" is three of the spice, not a unit
    return { amount, unit, name: rest.slice(unit ? 1 : 0).join(' ') };
}

export const toLine = ({ amount, unit, name }) => [amount, unit, name].filter(Boolean).join(' ');

const toLines = (text) => text.split('\n').map((line) => line.trim()).filter(Boolean);

export const parseIngredients = (text) => toLines(text).map((line) => parseIngredient(line.replace(/^[•*▢☐]\s*/, '')));

// Pasted recipes often number their steps. The app adds its own numbers.
export const parseSteps = (text) => toLines(text).map((line) => line.replace(/^\d{1,2}[.)]\s+/, ''));

export const slugify = (title) => title.normalize('NFKD').replace(/[\u0300-\u036f'’]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'recipe';
