// Batch size: shows a recipe's amounts for half, double, triple or any other batch.
// View only: nothing saved changes. Amounts are rounded to what a kitchen can measure (measuring cups and
// spoons, quarter pounds) and tidied into the easiest unit, the way Kaylee does it: 3 tsp is 1 tbsp,
// 16 tbsp is 1 cup, 16 oz is 1 lb. Approximate amounts ("~1 tsp") scale too and keep their "~".
// Lines without an amount ("salt to taste") stay exactly as written.
import { formatIngredient, parseAmount } from './measurements.js';

const TSP = { tsp: 1, tbsp: 3, cup: 48, pint: 96, quart: 192, gallon: 768 };
const OZ = { oz: 1, lb: 16 };
const CUP_STEPS = [0, 1 / 4, 1 / 3, 1 / 2, 2 / 3, 3 / 4, 1];
const SPOON_STEPS = [0, 1 / 8, 1 / 4, 1 / 2, 3 / 4, 1];
const HALVES = [0, 1 / 2, 1];
const QUARTERS = [0, 1 / 4, 1 / 2, 3 / 4, 1];
const FRACTIONS = new Map([[1 / 8, '1/8'], [1 / 4, '1/4'], [1 / 3, '1/3'], [1 / 2, '1/2'], [2 / 3, '2/3'], [3 / 4, '3/4']]);

// Rounds to the nearest whole plus one of the allowed fractions. Returns [whole, fraction].
function nearest(value, steps) {
    let whole = Math.floor(value);
    const rest = value - whole;
    const step = steps.reduce((best, item) => (Math.abs(item - rest) < Math.abs(best - rest) ? item : best));
    if (step === 1) { whole += 1; return [whole, 0]; }
    return [whole, step];
}
// "1 1/2", "3/4", "2"
function asText([whole, fraction]) {
    const part = fraction ? FRACTIONS.get(fraction) : '';
    return [whole || '', part].filter(Boolean).join(' ') || '0';
}
const valueOf = ([whole, fraction]) => whole + fraction;

// A volume in teaspoons, as measuring cups and spoons: "1 cup + 2 tbsp", "1 1/2 tsp".
// big: the unit the recipe used was pints, quarts or gallons, so large amounts stay in that unit.
function volume(tsp, big) {
    if (big && tsp >= TSP[big]) return [[asText(nearest(tsp / TSP[big], QUARTERS)), big]];
    if (tsp >= 12) { // a quarter cup or more: cups, and any leftover in tablespoons
        const cups = nearest(tsp / 48, CUP_STEPS);
        const left = tsp - valueOf(cups) * 48;
        const parts = valueOf(cups) ? [[asText(cups), 'cup']] : [];
        if (left >= 1.5) parts.push(...volume(left));
        return parts.length ? parts : volume(left);
    }
    if (tsp >= 3) { // a tablespoon or more: whole tablespoons, and any leftover in teaspoons
        const tbsp = [Math.floor(tsp / 3 + 0.02), 0];
        const left = tsp - valueOf(tbsp) * 3;
        return [[asText(tbsp), 'tbsp'], ...(left >= 0.125 ? volume(left) : [])];
    }
    if (tsp < 1 / 16) return [['1', 'pinch']];
    const spoons = nearest(tsp, SPOON_STEPS);
    return valueOf(spoons) ? [[asText(spoons), 'tsp']] : [['1', 'pinch']];
}

// A weight in ounces: whole and quarter pounds, else pounds and ounces; under a pound, ounces to the half.
function weight(oz) {
    if (oz >= 16) {
        const pounds = nearest(oz / 16, QUARTERS);
        if (Math.abs(valueOf(pounds) * 16 - oz) < 0.5) return [[asText(pounds), 'lb']];
        const whole = Math.floor(oz / 16);
        return [[String(whole), 'lb'], [asText(nearest(oz - whole * 16, HALVES)), 'oz']];
    }
    return [[asText(nearest(oz, HALVES)), 'oz']];
}

// Anything else (eggs, cans, cloves): to the nearest quarter, or the nearest whole from 10 up.
const count = (value) => asText(value >= 10 ? [Math.round(value), 0] : nearest(value, QUARTERS));

// "1 eggs" reads wrong: the first word of a counted ingredient follows the new number.
const NOUNS = { egg: 'eggs', onion: 'onions', potato: 'potatoes', tomato: 'tomatoes', carrot: 'carrots', apple: 'apples',
    banana: 'bananas', lemon: 'lemons', lime: 'limes', orange: 'oranges', clove: 'cloves', yolk: 'yolks', pepper: 'peppers',
    tortilla: 'tortillas', breast: 'breasts', thigh: 'thighs', pie: 'pies', crust: 'crusts', stalk: 'stalks', loaf: 'loaves' };
const NOUN_SINGULARS = Object.fromEntries(Object.entries(NOUNS).map(([one, many]) => [many, one]));
function fitName(name, value) {
    return name.replace(/^([A-Za-z]+)/, (word) => {
        const lower = word.toLowerCase();
        const swap = value > 1 ? NOUNS[lower] : NOUN_SINGULARS[lower];
        return swap ? (word[0] === word[0].toUpperCase() ? swap[0].toUpperCase() + swap.slice(1) : swap) : word;
    });
}

// Returns the ingredient's text for a batch "factor" times the recipe.
export function scaledIngredient(ingredient, factor) {
    if (factor === 1 || !ingredient.amount) return formatIngredient(ingredient);
    const parts = parseAmount(ingredient.amount);
    if (!parts) return formatIngredient(ingredient); // unreadable: as written, never guessed
    const mark = parts.approximate ? '~' : '';
    const { unit, name } = ingredient;
    const values = parts.map(({ value }) => value * factor);
    const show = (pieces) => pieces.map(([amount, part], index) => formatIngredient({
        amount: index === 0 ? `${mark}${amount}` : amount, unit: part, name: '' })).join(pieces[0][1] === 'lb' ? ' ' : ' + ');

    // A range ("1-2 tsp") keeps the recipe's unit, so both ends read the same way.
    if (values.length === 2) {
        const steps = TSP[unit] ? (unit === 'cup' ? CUP_STEPS : SPOON_STEPS) : QUARTERS;
        const [low, high] = values.map((value) => asText(nearest(value, steps)));
        return formatIngredient({ amount: `${mark}${low}-${high}`, unit, name });
    }
    const [value] = values;
    let pieces;
    if (TSP[unit]) pieces = volume(value * TSP[unit], ['pint', 'quart', 'gallon'].includes(unit) ? unit : '');
    else if (OZ[unit]) pieces = weight(value * OZ[unit]);
    else return `${show([[count(value), unit]])} ${unit ? name : fitName(name, nearest(value, QUARTERS).reduce((a, b) => a + b))}`;
    return `${show(pieces)} ${name}`.replace(/^ +/, '');
}

// Singular and plural words that follow a number in a yield.
const PLURALS = { loaf: 'loaves', pie: 'pies', pan: 'pans', gallon: 'gallons', quart: 'quarts', cup: 'cups', serving: 'servings',
    roll: 'rolls', batch: 'batches', ball: 'balls', biscuit: 'biscuits', cookie: 'cookies', burrito: 'burritos',
    meatball: 'meatballs', cupcake: 'cupcakes', person: 'people', piece: 'pieces', bar: 'bars', square: 'squares' };
const SINGULARS = Object.fromEntries(Object.entries(PLURALS).map(([one, many]) => [many, one]));

// "about 24 biscuits" -> "about 48 biscuits". Sizes ("8-inch", "9x13") are not amounts and stay.
export function scaledYield(text, factor) {
    if (factor === 1 || !text) return text;
    return text.replace(/(?<![\d/.x×]\s?)(\d+(?:\s+\d+\/\d+|\/\d+|\.\d+)?)(?![\d/.]|\s*(?:-|–)?\s*(?:inch|in\.|"|x\s*\d|×))(\s*)([A-Za-z]+)?/g,
        (match, number, space, word = '') => {
            const parts = parseAmount(number);
            if (!parts) return match;
            const value = parts[0].value * factor;
            const shown = asText(value >= 10 ? [Math.round(value), 0] : nearest(value, HALVES)).replace(/ ?\b(\d+\/\d+)$/, (all, f) => ({ '1/2': '½' }[f] ?? all)).replace(/^0 ?½$/, '½');
            const lower = word.toLowerCase();
            let next = word;
            if (value > 1 && PLURALS[lower]) next = PLURALS[lower];
            if (value <= 1 && SINGULARS[lower]) next = SINGULARS[lower];
            return `${shown}${space}${next}`;
        });
}

export const BATCH_CHOICES = [0.5, 1, 2, 3];
export const batchLabel = (factor) => `${factor === 0.5 ? '½' : String(factor)}×`;
