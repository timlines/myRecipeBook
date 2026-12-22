# Rolling out family editing (stewards and suggestions)

Branch `family-editing`, migration `20261223090000_family_roles_and_suggestions.sql`.
Every production step needs Tim's yes, and nothing here runs before Codex has passed the branch.

## What changes for people

| Who | Before | After |
|---|---|---|
| Tim, Kaylee (owners) | Change any recipe, categories, import | The same. Kaylee decides conflicts. |
| Family editor (new) | — | Adds recipes, which go live at once showing "Added by" their account name (apart from the editable "By" credit for the recipe's cook). Edits and archives **their own** recipes (they are its steward). Suggests changes to any other recipe, except its photo (for now). Accepts or declines suggestions on their own recipes. |
| The agent | Any editor's rights | **The rights of the person it acts for** (`editors.acts_for`, Tim). History still marks its changes as the agent's. |
| Visitors | Read live recipes | The same, plus "Added by". They never see suggestions or account ids (steward ids). |

Restrictions this adds, and why nobody loses anything today: bulk import and category changes become owner-only, and editing a recipe needs its steward or an owner. Today's three accounts are two owners and the agent, which acts for Tim, so all three keep everything they can do now.

Recipes from before the migration have no steward, so the owners look after them. (No email or name is written into the migration, because it is in GitHub.)

## Order matters

The new website reads `steward_id`, `my_rights` and `suggestions`, so **the database goes first**. The current website keeps working on the new database: owners can still do everything, and the function signatures are unchanged.
If the website went first, signed-in people would get the saved copy instead of the live book until the database caught up.

## In the window (about 30 minutes)

| # | Step | Check before moving on | If it goes wrong |
|---|---|---|---|
| 0 | **Back up:** `node scripts/backup-photos.mjs --with-history` (as for Phase A; after the migration it also saves suggestions, decisions and the private people list, which stay in the git-ignored backup folder). | "Backup verified". Note the recipe count (118 on Dec 22) and the version count. | Stop. Nothing has changed. |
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
2. Then `supabase/rollback/20261223090000_family_roles_and_suggestions.down.sql` (Tim approves the connector's prompt). It restores the Phase A functions, with one built-in difference: **only owners and the agent can change anything afterwards**. Family accounts keep their rows, names and stewardship but cannot write or change categories until the migration is applied again (Codex MEDIUM-05: nothing to remember to do by hand). It hides suggestions again, keeps visitors away from steward ids, and **deletes nothing**: suggestions, stewards, names, "added by" and `acts_for` stay stored, so applying the migration again picks them up (tested: rollout checks R6, R7).
3. After a rollback, family members can still read the archive and history and upload photos (Phase A rules for signed-in editors). Their access can be removed too if wanted (Tim's yes).

## Codex review 2 (Dec 22): fixed

| Finding | Fix | Test |
|---|---|---|
| HIGH-01 accepting an older suggestion restored the photo it was made with | `accept_suggestion` applies the suggestion with the recipe's current photo (suggestions cannot change photos) | database check 46: photo replaced, removed, added after the suggestion |
| HIGH-02 a 403 on suggestions passed for "no family editing", so an incomplete backup verified | only a missing table (PGRST205, 42P01) means no family editing; anything else stops the backup. A backup taken with family editing records `family: true`, and verify then requires both family files | backup tests: permission denied stops it, nothing written; files removed later are caught |
| MEDIUM-01 suggestions read apart from the history | suggestions are read inside the consistent read (before and after, decisions compared), and every accepted suggestion must point at a revision in the history (also checked by verify); otherwise it retries, then stops | backup tests: `checkFamily`, an accept without its revision stops the backup |
| LOW-01 database check 42 assumed Pancakes' photo | the check uses whatever photo the fixture has | check 42 |
| Note: the saved copy dropped "Added by" | `build-bundle.mjs` reads `added_by` (falls back before the migration) and keeps the names in `addedBy`, apart from the recipes; the site uses them offline | safe-saves test |

The migration changed (one line in `accept_suggestion`); the hosted rehearsal was repeated after Codex round 3 and passed.

## Codex review 3 (Dec 22): ACCEPT for hosted rehearsal; small fixes before rollout

| Finding | Fix | Test |
|---|---|---|
| MEDIUM-01 previews (website and agent) showed the old photo as a change | both compare the suggestion with the recipe's current photo, as accepting does; the outdated-accept wording says the photo stays | family browser test (photo changed after the suggestion: no Photo row); agent test (no photo line, photo kept) |
| LOW-01 saved-copy builder fell back on any error | falls back only for a missing column (42703); anything else stops the build | safe-saves test (401 stops it) |
| LOW-02 superseded test counts | "Tested" below gives the current totals | |

## Codex review 1 (Dec 22): fixed

| Finding | Fix | Test |
|---|---|---|
| HIGH-01 `over_newer_changes = null` accepted an outdated suggestion | Needs `is true` | SQL 41 |
| HIGH-02 accepting an already-matching suggestion left `cookbook.suggestion` set, mislabelling a later write | The history trigger clears note and suggestion when nothing changes; accept clears them on every exit. A matching suggestion is accepted at the current revision with no new version | SQL 42 (also a plain unchanged save's note) |
| HIGH-03 suggested photos public before approval, not previewable | Suggestions cannot change the photo (database refuses; the form has no photo field). Leaving it out keeps the photo | SQL 43, browser |
| MEDIUM-01 public credit came only from the editable "By" | `added_by` from the account's name at creation (the agent adds as its person), shown as "Added by" | SQL 44, browser |
| MEDIUM-02 "Start again" turned a suggestion into an edit | Keeps suggest mode | browser |
| MEDIUM-03 backups missed family data | Suggestions, decisions, suggestion photos, people list (owner-only `backup_people`) | backup tests, SQL 45 |
| MEDIUM-04 visitors could read steward ids | Visitors get every column but `steward_id`; the site asks for it only when signed in | SQL 44, browser |
| MEDIUM-05 rollback re-opened editing to family accounts | The undo itself allows writes by owners and agents only | rollout R6 |
| Cover test timing under parallel runs | Waits for the page instead of a fixed time | passes with `--test-concurrency=8` |

## Tested (local test database, Dec 22)

Current totals, after Codex review 3: **database 60 checks** (SQL 1–46, concurrency 2, HTTP 6, preflight 2, rollout R1–R7)
and **website, agent and backup 87 tests**. Earlier rounds had fewer; these replace them.

- Database: family recipes go live with their author as steward; stewards edit their own and nobody else's; owners edit any; suggestions are refused for visitors and non-editors, cannot be written directly or deleted by anyone; checking a suggestion changes nothing; accepting records the suggestion in history and keeps the current photo; an older suggestion is refused unless accepted on purpose (null is not a yes); the agent has exactly its person's rights; categories are owner-only; undo locks family out and keeps everything; redo restores it.
- Website and agent: a browser run of the whole family flow (suggest, see it, accept, decline, visitors never ask for suggestions, the comparison ignores a photo changed later) and the agent listing, accepting, declining, suggesting and withdrawing through the usual preview and yes.
- Hosted rehearsal (Dec 22): passed, including undo and redo. See `docs/rehearsal-family-2026-12-22.md`. In the window, Tim must be ready to approve the connector's prompt for steps 1 and any rollback.
