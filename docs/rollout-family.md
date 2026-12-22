# Rolling out family editing (stewards and suggestions)

Branch `family-editing`, migration `20261223090000_family_roles_and_suggestions.sql`.
Every production step needs Tim's yes, and nothing here runs before Codex has passed the branch.

## What changes for people

| Who | Before | After |
|---|---|---|
| Tim, Kaylee (owners) | Change any recipe, categories, import | The same. Kaylee decides conflicts. |
| Family editor (new) | — | Adds recipes, which go live at once with their name. Edits and archives **their own** recipes (they are its steward). Suggests changes to any other recipe. Accepts or declines suggestions on their own recipes. |
| The agent | Any editor's rights | **The rights of the person it acts for** (`editors.acts_for`, Tim). History still marks its changes as the agent's. |
| Visitors | Read live recipes | The same. They never see suggestions. |

Restrictions this adds, and why nobody loses anything today: bulk import and category changes become owner-only, and editing a recipe needs its steward or an owner. Today's three accounts are two owners and the agent, which acts for Tim, so all three keep everything they can do now.

Recipes from before the migration have no steward, so the owners look after them. (No email or name is written into the migration, because it is in GitHub.)

## Order matters

The new website reads `steward_id`, `my_rights` and `suggestions`, so **the database goes first**. The current website keeps working on the new database: owners can still do everything, and the function signatures are unchanged.
If the website went first, signed-in people would get the saved copy instead of the live book until the database caught up.

## In the window (about 30 minutes)

| # | Step | Check before moving on | If it goes wrong |
|---|---|---|---|
| 0 | **Back up:** `node scripts/backup-photos.mjs --with-history` (as for Phase A). | "Backup verified". Note the recipe count (118 on Dec 22) and the version count. | Stop. Nothing has changed. |
| 1 | **Migration** `20261223090000_family_roles_and_suggestions.sql` (through the Supabase connector, as Phase A). | It runs in one transaction; any error leaves nothing applied. | Nothing to undo if it failed. |
| 2 | **Private step** (`imports/review/family-rollout.private.sql`, kept out of git because it holds emails): set the agent's `acts_for` to Tim, and the display names "Tim" and "Kaylee". | Read the editors back by email: Tim and Kaylee owners, the agent acting for Tim, nobody else. | Fix and read again. |
| 3 | **Checks** (read-only, connector): the same recipe and version counts as step 0; every recipe's steward is empty; as anon, `suggestions` is refused; `my_rights()` as each owner says owner; as the agent, it says owner and "Tim (agent)". | All as stated. | Run the rollback file (website still old). |
| 4 | **Website:** merge `family-editing` into `main`, push, Vercel deploys. | On a phone as Tim or Kaylee: edit a recipe and save; ☰ shows Suggestions (empty) and Manage. | Vercel instant rollback to the previous deployment. |
| 5 | **Recovery backup** again (`--with-history`). | "Backup verified". | Investigate before inviting anyone. |

## Adding family members (Tim's decision first)

Supabase's built-in email sends only **2 emails an hour, and only to members of the Supabase team**, so email invites will not reach the family. Options, all $0:

1. **Tim creates each account** in the Supabase dashboard (Authentication › Add user › Create new user, auto-confirm) with a temporary password, and gives it to them himself (not through Claude, chat or GitHub). Needs a "Change password" in Settings so they can replace it (small, not built yet).
2. **Custom email** through Tim's Gmail (an app password Tim enters in the Supabase dashboard himself). Then invites and password resets work normally. Free, but it is a new account setting and a new secret.

Then, as one approved batch through the connector: an `editors` row per person with their display name (ordinary editors: never owners, never agents).

## Rolling back

1. Website first: Vercel instant rollback to the deployment before step 4 (the old site works on either database).
2. Then `supabase/rollback/20261223090000_family_roles_and_suggestions.down.sql`. It restores the Phase A functions and category rules exactly, hides suggestions again, and **deletes nothing**: suggestions, stewards, names and `acts_for` stay stored, so applying the migration again picks them up (tested: rollout checks R6, R7).
3. Family members who were added keep editor rows: after a rollback they can edit any recipe again (Phase A rules), so remove their access first (Tim's yes), or roll back only before inviting anyone.

## Tested (local test database, Dec 22)

- Database: 54 checks, including 11 new ones (30–40): family recipes go live with their author as steward; stewards edit their own and nobody else's; owners edit any; suggestions are refused for visitors and non-editors, cannot be written directly or deleted by anyone; checking a suggestion changes nothing; accepting records the suggestion in history; an older suggestion is refused unless accepted on purpose; the agent has exactly its person's rights; categories are owner-only; undo and redo keep everything.
- Website and agent: 72 tests, including a browser run of the whole family flow (suggest, see it, accept, decline, visitors never ask for suggestions) and the agent listing, accepting, declining, suggesting and withdrawing through the usual preview and yes.
- Hosted rehearsal (Dec 22): passed, including undo and redo. See `docs/rehearsal-family-2026-12-22.md`. In the window, Tim must be ready to approve the connector's prompt for steps 1 and any rollback.
