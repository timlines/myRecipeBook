// Turns stored ingredient numbers into kitchen-friendly text.
// Example: { quantity: 0.6666666666666666, unit: "cup", name: "milk" } -> "⅔ cup milk"

// Fractions that match common US measuring cups and spoons.
const FRACTIONS = [
    { value: 1 / 8, symbol: '⅛' },
    { value: 1 / 4, symbol: '¼' },
    { value: 1 / 3, symbol: '⅓' },
    { value: 1 / 2, symbol: '½' },
    { value: 2 / 3, symbol: '⅔' },
    { value: 3 / 4, symbol: '¾' },
];

// How close a number must be to a fraction to show that fraction (absorbs 0.6666... style values).
const TOLERANCE = 0.01;

const PLURAL_UNITS = { cup: 'cups' };

export function formatQuantity(quantity) {
    const whole = Math.floor(quantity + TOLERANCE);
    const remainder = quantity - whole;

    if (Math.abs(remainder) < TOLERANCE) {
        return String(whole);
    }

    const match = FRACTIONS.find((fraction) => Math.abs(fraction.value - remainder) < TOLERANCE);
    if (match) {
        return whole > 0 ? `${whole}${match.symbol}` : match.symbol;
    }

    // No practical fraction fits: show at most two decimals rather than a long float.
    return String(Number(quantity.toFixed(2)));
}

export function formatUnit(unit, quantity) {
    if (!unit) return '';
    return quantity > 1 ? (PLURAL_UNITS[unit] ?? unit) : unit;
}

export function formatIngredient({ quantity, unit, name }) {
    if (typeof quantity !== 'number') {
        return name; // e.g. "salt to taste"
    }
    return [formatQuantity(quantity), formatUnit(unit, quantity), name].filter(Boolean).join(' ');
}
