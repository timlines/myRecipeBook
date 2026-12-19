// The rules for a valid recipe, described for people in docs/recipe-format.md.
import { KNOWN_UNITS, parseAmount } from './measurements.js';

const TEXT_FIELDS = ['id', 'title', 'chef', 'category', 'yield', 'photo', 'sourceUrl', 'notes'];
const REQUIRED_TEXT = ['id', 'title', 'category'];
const LIST_FIELDS = ['ingredientGroups', 'instructions', 'needsReview'];

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isFilled = (value) => typeof value === 'string' && value.trim() !== '';

function checkKeys(object, allowed, label, errors) {
    for (const key of allowed) if (!(key in object)) errors.push(`${label}: "${key}" is missing`);
    for (const key of Object.keys(object)) if (!allowed.includes(key)) errors.push(`${label}: unknown field "${key}"`);
}

function checkIngredient(ingredient, label, errors, warnings) {
    if (!isObject(ingredient)) return errors.push(`${label}: must have amount, unit and name`);
    const fields = ['amount', 'unit', 'name'];
    checkKeys(ingredient, fields, label, errors);
    if (fields.some((field) => typeof ingredient[field] !== 'string')) {
        return errors.push(`${label}: amount, unit and name must all be text in quotes`);
    }
    const { amount, unit, name } = ingredient;
    if (!isFilled(name)) errors.push(`${label}: name is empty`);
    if (amount && !parseAmount(amount)) errors.push(`${label}: cannot read amount "${amount}"`);
    if (!amount && unit) errors.push(`${label}: has unit "${unit}" but no amount`);
    if (unit && !KNOWN_UNITS.includes(unit)) warnings.push(`${label}: unusual unit "${unit}"`);
}

// Returns { errors, warnings }. A recipe with any errors must not be published.
export function checkRecipe(recipe, categories) {
    const errors = [];
    const warnings = [];
    if (!isObject(recipe)) return { errors: ['the file must contain one recipe'], warnings };

    checkKeys(recipe, [...TEXT_FIELDS, ...LIST_FIELDS], 'recipe', errors);
    for (const field of TEXT_FIELDS) {
        if (field in recipe && typeof recipe[field] !== 'string') errors.push(`"${field}" must be text`);
    }
    for (const field of REQUIRED_TEXT) if (!isFilled(recipe[field])) errors.push(`"${field}" cannot be empty`);
    if (isFilled(recipe.id) && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(recipe.id)) {
        errors.push(`id "${recipe.id}" must be lowercase words joined by hyphens`);
    }
    if (isFilled(recipe.category) && !categories.includes(recipe.category)) {
        errors.push(`category "${recipe.category}" is not one of: ${categories.join(', ')}`);
    }
    if (isFilled(recipe.photo) && !/^[\w-]+\.(jpe?g|png|webp)$/i.test(recipe.photo)) {
        errors.push(`photo "${recipe.photo}" must be a simple .jpg, .jpeg, .png or .webp file name`);
    }
    if (isFilled(recipe.sourceUrl) && !/^https?:\/\/\S+$/i.test(recipe.sourceUrl)) {
        errors.push('"sourceUrl" must start with http:// or https://');
    }

    for (const field of LIST_FIELDS) {
        if (field in recipe && !Array.isArray(recipe[field])) errors.push(`"${field}" must be a list`);
    }
    const listOf = (field) => (Array.isArray(recipe[field]) ? recipe[field] : []);

    if (!listOf('ingredientGroups').length) errors.push('needs at least one ingredient group');
    listOf('ingredientGroups').forEach((group, index) => {
        const label = `ingredient group ${index + 1}`;
        if (!isObject(group)) return errors.push(`${label}: must have name and ingredients`);
        checkKeys(group, ['name', 'ingredients'], label, errors);
        if (typeof group.name !== 'string') errors.push(`${label}: name must be text`);
        if (!Array.isArray(group.ingredients) || !group.ingredients.length) {
            return errors.push(`${label}: needs at least one ingredient`);
        }
        group.ingredients.forEach((ingredient, position) =>
            checkIngredient(ingredient, `${label}, ingredient ${position + 1}`, errors, warnings));
    });

    if (!listOf('instructions').length) errors.push('needs at least one instruction');
    listOf('instructions').forEach((step, index) => {
        if (!isFilled(step)) errors.push(`instruction ${index + 1} must be text`);
    });
    for (const note of listOf('needsReview')) errors.push(`needs review: ${note}`);

    return { errors, warnings };
}
