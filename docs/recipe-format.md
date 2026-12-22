# Recipe format (version 1, locked December 19, 2026)

One recipe per `.json` file. The file name is the `id`, so `cloud-biscuits` goes in `cloud-biscuits.json`.
See [example-recipe.json](example-recipe.json) for a complete recipe.

## Fields

Include every field. If the recipe doesn't have something, leave it as `""`.

| Field | Required | What goes in it |
|---|---|---|
| `id` | Yes | The title in lowercase with hyphens. Letters and numbers only. Must be unique. |
| `title` | Yes | The recipe's name |
| `chef` | | Who the recipe is from, if the original says |
| `category` | Yes | One category from the list below, spelled exactly |
| `yield` | | As written, such as `"about 24 biscuits"` or `"8 servings"` |
| `photo` | | File name of a photo of the food, not a scan of the card |
| `sourceUrl` | | Link to the original, starting with `https://` |
| `notes` | | Tips or comments written on the original |
| `ingredientGroups` | Yes | One or more groups, each with a `name` and `ingredients` |
| `instructions` | | One step per entry, in order, without step numbers. Use `[]` if the original has none. |
| `needsReview` | | One entry per open question. Use `[]` when there are none. |

Categories: Appetizers, Breads, Breakfast, Main Dishes, Soups & Salads, Sides, Desserts, Other.
The list lives in `data/recipes.json`, not in the code.

## Ingredients

Each ingredient has an `amount`, a `unit` and a `name`. All three are text in quotes.

| The original says | `amount` | `unit` | `name` |
|---|---|---|---|
| 1 1/2 c. sugar | `"1 1/2"` | `"cup"` | `"sugar"` |
| 2-3 cloves garlic, minced | `"2-3"` | `"clove"` | `"garlic, minced"` |
| 3 eggs | `"3"` | `""` | `"eggs"` |
| 1 (14 oz) can tomatoes | `"1"` | `"can"` | `"(14 oz) tomatoes"` |
| salt to taste | `""` | `""` | `"salt to taste"` |

- **Amounts:** copy them as written. Whole numbers, fractions, mixed numbers, ranges, and decimals all work, but never turn one into another.
- **Amounts in words:** for something like "a handful of parsley", leave `amount` and `unit` empty and put the whole phrase in `name`.
- **About amounts:** `~` before an amount (`"~1"` tsp salt) marks it as approximate, such as a "to taste" amount the family agreed on. It shows as "~1 tsp" and scales with the batch size like any other amount. Only add one when the cook gives the amount; never guess one.
- **Units:** always singular. The app adds the "s".
- **Usual units:** tsp, tbsp, fl oz, oz, lb, g, kg, ml, l, cup, pint, quart, gallon, stick, can, jar, package, box, bag, clove, slice, piece, bunch, stalk, sprig, head, pinch, dash. Others work but get a note during import.
- **Handwritten T and t:** a capital T is usually a tablespoon and a lowercase t a teaspoon. If you can't tell which it is, add it to `needsReview`.
- **Groups:** use more than one only when the original does, such as "Frosting". Otherwise use a single group with the name `""`.

## Transcription rules

1. Never guess. If something is unreadable or missing, leave it empty and describe it in `needsReview`.
2. Keep the original wording. Don't improve, shorten or add steps.
3. A person compares every recipe with its original, then clears `needsReview`.

Example: `"needsReview": ["Amount of baking soda is smudged. Could be 1/4 or 3/4 tsp."]`

## Importing

Keep originals and finished files in `imports/`, which Git ignores because the repository is public:

```text
imports/
├── originals/    photos and scans of the recipes
├── processed/    finished .json files
└── photos/       full-size food photos
```

```bash
node scripts/import-recipes.mjs imports/processed --check   # report problems, change nothing
node scripts/import-recipes.mjs imports/processed           # add or update the recipes
```

If any file has a problem or an open `needsReview` entry, nothing is imported. A recipe with an existing `id` is replaced.
Published food photos go in `images/`. Shrink them first and remove location data.
