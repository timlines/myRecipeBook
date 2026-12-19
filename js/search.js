// Finds recipes by category and by words in the title or ingredients.
// Every word typed must appear somewhere, so "chicken rice" narrows rather than widens.
export function findRecipes(recipes, { text = '', category = '' } = {}) {
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    return recipes.filter((recipe) => {
        if (category && recipe.category !== category) return false;
        const names = recipe.ingredientGroups.flatMap((group) => group.ingredients.map((item) => item.name));
        const searchable = [recipe.title, ...names].join(' ').toLowerCase();
        return words.every((word) => searchable.includes(word));
    });
}
