// Where a photo is used, in words. Shared by the Photos page and the agent tool.
// For example: "Used by Pancakes, 2 versions in history, suggestion #3 (declined)".
export function usedBy(uses = {}) {
    const parts = (uses.recipes ?? []).map((recipe) => (recipe.archived ? `${recipe.title} (archived)` : recipe.title));
    const versions = uses.versions?.length ?? 0;
    if (versions) parts.push(`${versions} version${versions === 1 ? '' : 's'} in history`);
    for (const suggestion of uses.suggestions ?? []) parts.push(`suggestion #${suggestion.id} (${suggestion.status})`);
    return parts.length ? `Used by ${parts.join(', ')}` : 'Not used anywhere';
}
