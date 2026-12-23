# Kaylee's Recipes

*A Cooking Journal*

The repository keeps its original name, `myRecipeBook`.

A simple, mobile-friendly digital cookbook designed to store, organize, preserve, and access family recipes without advertisements or unnecessary distractions.

## Project Objectives

- Provide quick access to family recipes.
- Preserve family recipes for future generations.
- Deliver a clean, mobile-first experience.
- Simplify ingredient measurements and recipe scaling.
- Support printing recipes.
- Maintain a lightweight and accessible application.
- Minimize long-term maintenance and operating costs.

## Product Design Philosophy

Kaylee's Recipes is a digital cookbook, not a recipe blog or social media platform.

The application prioritizes simplicity, accessibility, food photography, and immediate access to recipes.

Users should be able to find a recipe and begin cooking without navigating through unnecessary content.

## Planned Features

- Visual recipe browsing inspired by Pinterest.
- Recipe photographs.
- Recipe titles and chef attribution.
- Ingredient lists.
- Step-by-step cooking instructions.
- Adjustable batch sizes.
- Standard US cooking measurements.
- Printable recipes.
- Responsive mobile, tablet, and desktop layouts.
- Recipe search and filtering.

## Explicitly Excluded Features

- Advertisements, permanently.
- Recipe descriptions.
- Ratings.
- Reviews.
- Preparation time estimates.
- Cooking time estimates.
- Nutrition facts.
- Third-party advertising and tracking scripts.
- Unnecessary external redirects.

## Batch Scaling

Recipes are scaled by batch size rather than serving count.

Each recipe represents one original batch as written by its chef.

The proposed batch size options are:

- ½ batch
- 1 batch (default)
- 2 batches
- 3 batches
- 4 batches

Changing the batch size automatically recalculates ingredient quantities without modifying the original recipe data.

Printed recipes must reflect the currently selected batch size.

## Measurement Standards

Ingredient measurements should use standard US cooking units and practical fractions corresponding to common kitchen measuring utensils.

Supported measurements include:

- Cups
- Tablespoons
- Teaspoons
- Fluid ounces
- Ounces
- Pounds
- Whole ingredients

Common measuring cup sizes include:

- 1 cup
- ½ cup
- ⅓ cup
- ¼ cup

Common measuring spoon sizes include:

- 1 tablespoon
- 1 teaspoon
- ½ teaspoon
- ¼ teaspoon
- ⅛ teaspoon

The measurement engine should convert calculated quantities into practical measurements wherever possible.

Examples:

| Calculated Quantity | Displayed Measurement |
| ------------------- | --------------------- |
| 0.125 cup           | 2 tbsp                |
| 0.0625 cup          | 1 tbsp                |
| 0.5 tbsp            | 1½ tsp                |
| 0.375 cup           | ¼ cup + 2 tbsp        |
| 1.5 cups            | 1½ cups               |

Avoid unnecessary decimal measurements and rounding that could negatively affect recipe accuracy.

Ingredients such as "salt to taste" must be supported.

## Technology Stack

| Technology         | Purpose                        |
| ------------------ | ------------------------------ |
| HTML5              | Application structure          |
| CSS3               | Styling and responsive layouts |
| Vanilla JavaScript | Application logic              |
| JSON               | Recipe data storage            |
| WebP               | Optimized recipe photographs   |
| Git                | Version control                |
| GitHub             | Source code repository         |
| Browser Print API  | Recipe printing                |

## Architectural Constraints

The application is a static, dependency-free site. Supabase (Free plan) stores recipes and photos and handles sign-in.

The application should:

- Require no backend server of our own. The browser talks to Supabase directly.
- Let anyone read recipes, and only listed editors change them. Database permissions enforce this.
- Keep working as a read-only cookbook when Supabase is unavailable, using `data/recipes.json`.
- Never store secret keys or database passwords in the repository.
- Require no frontend framework.
- Require no package manager.
- Require no build process.
- Avoid unnecessary third-party dependencies.
- Avoid recurring infrastructure costs wherever possible.
- Keep recipe data portable and human-readable.
- Support reading recipes without external APIs.
- Remain maintainable as a small family cookbook containing fewer than 100 recipes initially.

Additional infrastructure should only be introduced when a demonstrated product requirement justifies it.

## Project Structure

| Path                | Purpose                           |
| ------------------- | --------------------------------- |
| `index.html`        | Application entry point           |
| `css/`              | Application styling               |
| `css/styles.css`    | Primary stylesheet                |
| `js/`               | Application logic                 |
| `js/app.js`         | Primary application logic         |
| `data/`             | Recipe data                       |
| `data/recipes.json` | Bundled read-only copy of the cookbook |
| `supabase/migrations/` | Database tables, permissions and photo storage |
| `fonts/`            | Free heading font and its license |
| `scripts/`          | Recipe import, agent access and checks |
| `docs/agent-access.md` | How an AI agent reads and edits the live cookbook |
| `docs/recipe-format.md` | Recipe file format            |
| `images/`           | Recipe photographs                |
| `docs/`             | Project documentation             |
| `AGENTS.md`         | AI-assisted engineering standards |
| `README.md`         | Project overview and requirements |
| `.gitignore`        | Git exclusion rules               |

The project structure may evolve incrementally as functionality is implemented.

## Supabase

- `js/config.js` holds the project URL and publishable key. Both are public by design.
- Database changes are SQL files in `supabase/migrations/`. Never edit one after it has been applied; add a new one.
- An AI agent works through its own editor account, never the secret key. See `docs/agent-access.md`.
- Public registration stays off. Create accounts in the dashboard, then add each one to the `editors` table.
- Free projects pause after a quiet week. The site then shows the bundled copy until the project is restored.
- To refresh the bundled copy, use Manage, then Download all recipes, and commit the file as `data/recipes.json`. Photos added in the app are stored only in Supabase.

## Design References

### Pinterest

Reference for visual recipe discovery, photography, and browsing layouts.

The application should provide direct access to recipes without redirecting users to external websites.

### Allrecipes

Reference for recipe presentation, ingredient formatting, and batch scaling.

https://www.allrecipes.com/slow-cooker-honey-mustard-chicken-recipe-11949495

Reference websites provide design inspiration but do not override the project's product requirements or excluded features.

## Minimum Viable Product

The MVP is complete when:

- Recipes can be loaded from a JSON file.
- Recipes are displayed in a visual recipe library.
- Users can select and view individual recipes.
- Each recipe displays its title, chef, photograph, ingredients, and instructions.
- Users can adjust the batch size.
- Ingredient measurements scale correctly.
- Recipes can be printed using the selected batch size.
- The application works on mobile and desktop browsers.
- Reading recipes works without the database.
- Measurement calculations have been tested and verified.

## Hosting and Deployment

**Status: Approved**

- Hosting provider: Vercel.
- Subscription: Hobby.
- Hosting budget: $0 per month.
- Source control: GitHub.
- Production branch: `main`.
- Automatic deployment following pushes to `main`.
- Free Vercel subdomain and HTTPS.
- No custom domain purchase required.

### Financial Constraints

- Unexpected hosting charges are unacceptable.
- Automatic paid upgrades are prohibited.
- Service interruptions resulting from exceeded free-tier limits are acceptable.
- Any paid service requires explicit human approval.
- The application must remain portable between static hosting providers.
- Avoid proprietary hosting dependencies.

### Production Environment

Production URL: https://www.kayleesrecipes.com/ (the old https://myrecipebook-drab.vercel.app/ still works)

### Deployment Status

The initial static HTML page has been successfully deployed and visually verified.

Vercel's free-tier availability and usage limits are subject to future changes. If free hosting becomes unavailable, alternative hosting providers should be evaluated before authorizing any expenditure.

## Outstanding Decisions

- Final batch size options.
- Final visual design and color palette.
- Optional screen wake lock while cooking.

## Development Methodology

This project serves as the initial application for Flight Test 001 — AI-Assisted Software Engineering.

The experiment focuses on developing a repeatable, cost-efficient AI-assisted engineering workflow while maintaining human ownership and understanding of the code.

Development follows these principles:

- Human-led, AI-assisted engineering.
- Incremental implementation.
- Code comprehension.
- Testing and verification.
- Simplicity and maintainability.
- Deliberate management of AI usage and development costs.

See [AGENTS.md](AGENTS.md) for detailed engineering standards.

## Project Status

Early development.

## Author

Tim Lines
