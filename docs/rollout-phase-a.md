# Rolling out Phase A (safe saves, history, archive)

Every production step needs Tim's yes. Nothing here may run before Codex has passed the branch.
The whole rollout is one **maintenance window**. Reserve **60 minutes** for the first one, at a quiet time, so there is no pressure to carry on past a failed check. Any STOP means stop: roll back the last step and end the window.

## Before the window

1. Tell Kaylee: no editing in the book during the window. Close any open editing tabs.
2. Make sure no agent batch is running or scheduled.
3. Confirm the latest Vercel deployment of `main` is the one live. That is the rollback target for the website.
4. Check that `.env.agent` signs in: `node scripts/recipes.mjs show cloud-biscuits` as the agent.
5. Decide on M4 (step 5): rehearse it on a free throwaway Supabase project first (recommended), or skip it and accept the narrower protection (see the trust boundary).

## In the window, in order

| # | Step | Check before moving on | If it goes wrong |
|---|---|---|---|
| 0 | **Back up:** `node scripts/backup-photos.mjs --before-history`. It saves every recipe and every uploaded photo, with no login. It refuses if the history already exists. | It ends with "Backup verified": 116 recipes, 0 missing. Keep the folder. | Stop. Nothing has changed yet. |
| 1 | **M1** `20261221090000_revisions_versions_archive.sql` in the Supabase SQL editor. | Run `supabase/checks/roles.sql` (2 owners, 1 agent). Then run `imports/review/check-identities.private.sql` and read the names: Tim and Kaylee are owners, the agent account is the agent, nobody else is either. Counts alone could be the wrong people. If the agent isn't marked, run `mark-agent.private.sql` and check again. Both files hold real emails, so they stay out of git. | Run its rollback. The history table stays, and running M1 again later picks it up. |
| 2 | **M2** `20261221090100_recipe_functions.sql` | As the agent, create a throwaway test recipe, save it with a wrong revision (must be refused), archive it, and leave it archived (it can't be deleted). The current website still saves. | Run its rollback. |
| 3 | **Website:** merge `phase-a`, push and let Vercel deploy. | Keep this short, because old open tabs can still save directly until step 4. On a phone, as an editor: edit, cause a conflict from a second device, archive, restore. Signed out: the archived recipe is nowhere. | Vercel instant rollback to the deployment from "Before the window". |
| 4 | **M3** `20261221090200_one_way_in_no_delete.sql` right after step 3. | Run `supabase/checks/after-m3.sql`: "direct updates and deletes are refused". Run `check-identities.private.sql` again. Save once on the phone again. | Run its rollback. |
| 5 | **M4** `20261221090300_photos_never_deleted.sql`, only if it passed the rehearsal or was approved without one. | If refused: nothing changed. The backups remain the protection. | Run its rollback. |
| 6 | **Bundle:** `node scripts/build-bundle.mjs`, commit, deploy. | The saved copy's date is today, its recipe count matches the live book, and it has no archived recipes (the script refuses if it does). | Revert the commit. |
| 7 | **Recovery backup:** `node scripts/backup-photos.mjs --with-history`. It signs in as the agent first, then saves every recipe (archived ones too), every version with its parent, author and note, and every photo any version used. | "Backup verified": every recipe's current version and every parent is in the backup. | Investigate before opening editing. |

The window ends here, and Kaylee can edit again.

## After the window

- Take a `--with-history` recovery backup before each batch and at least weekly while the family is editing. Keep the latest few, outside Supabase.

- Family accounts, as one approved batch: Tim creates each user in the Supabase dashboard, then their `editors` rows are added. They are ordinary editors by default, never owners.
- **Whenever recipes are archived**, rebuild the bundle (step 6). The saved copy is a dated snapshot, and an archived recipe stays in it until the next build. When the site shows it, it says how old it is.

## The trust boundary, plainly

- The website, the agent, every editor and owner, and the secret key **cannot** add, change, archive or restore a recipe except through the functions that check the revision, and nothing they hold can delete a recipe or a history entry.
- The **database owner** (the Supabase SQL editor) can change the schema, so it could switch these rules off on purpose. That is an approved schema change, never routine work. Even its direct edits go into the history, but they do not check revisions.
- **Supabase itself** (storage administrators, the platform) can always remove files.
- What protects against the last two: the independent backups from steps 0 and 7, kept outside Supabase. From step 7 on, a backup holds the whole history, so the recipes, their versions and who made them can be rebuilt from it.
- If the history is ever rolled back, changes made while it was off are kept only as their end result (one "picked up again" version), not each step in between.
- **Archived recipes are hidden, not withdrawn.** Their photos stay at their public addresses for anyone who already has the link. Old saved copies of the site may still include them until rebuilt. Making them truly private would need a private photo bucket and signed links. That is out of scope for now.
