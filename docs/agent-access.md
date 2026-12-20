# Agent access

An AI agent can do what an editor can do, without clicking through the website. A person approves once, and the agent does the rest.
Supabase is the only live copy. Nothing here writes to `data/recipes.json`.

```bash
node scripts/recipes.mjs list [words]       # list recipes, or find some
node scripts/recipes.mjs show <id>          # print one recipe
node scripts/recipes.mjs refresh            # save the live cookbook to imports/live.json
node scripts/recipes.mjs run <batch.json>   # back up, show every change, ask once, then make them
node scripts/recipes.mjs delete <id>        # back up, then delete one recipe after its own yes
```

`list`, `show` and `refresh` need no login.

## A batch

```json
{
  "categories": { "add": ["Drinks"], "order": ["Drinks", "Breads"] },
  "add": [{ "id": "lemonade", "title": "Lemonade" }],
  "edit": [{ "id": "chili", "updatedAt": "2026-12-20T15:04:05.123456+00:00", "set": { "notes": "Better the next day." } }],
  "photos": { "lemonade": "photos/lemonade.jpg" }
}
```

Every part is optional, and one recipe is just a small batch.

- **add** takes whole recipes in the [recipe format](recipe-format.md). Files made for the app's import page also work.
- **edit** lists only the fields to change. `updatedAt` comes from `imports/live.json` and says which version the edit was based on.
- **photos** maps a recipe's id to a JPEG beside the batch file. Make them with `python scripts/shrink-photos.py`.
- **categories** can `add`, `rename` (`[{ "from": "", "to": "" }]`, in a batch of its own) and `order` (every name, in order).

## What protects the cookbook

- A batch with any invalid recipe or photo changes nothing.
- The whole live cookbook is saved to `imports/backups/` before anything is shown or changed. A backup can be imported from the app's Manage page.
- An edit is saved only if the recipe is still the version it was based on. The database checks that in the same step as the save. Otherwise it is skipped and reported.
- `add` never replaces a recipe that exists.
- A batch cannot delete. When it replaces a photo, the old file stays in storage.
- Running the same batch again is safe. Finished changes are reported as already done.
- Without a terminal to type in, `run` and `delete` print a code and stop. Adding `--approve=<code>` works only while the cookbook and the batch are exactly as shown.

## The agent's login

The agent signs in as its own editor account, with the same rights as a person. It never uses the Supabase secret key.
`.env.agent` in the project folder holds the login. Git ignores it.

```text
AGENT_EMAIL='...'
AGENT_PASSWORD='...'
```

To cut off access, delete that user in the Supabase dashboard.

## For other tools

`scripts/recipe-actions.mjs` holds the actions and reads no files, so something like an MCP connector can import it.
