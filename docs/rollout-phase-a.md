# Rolling out Phase A (safe saves, history, archive)

Every production step needs Tim's yes. Nothing here may run before Codex has passed the branch.
The whole rollout is one short **maintenance window**, about 30 minutes, at a quiet time.

## Before the window

1. Tell Kaylee: no editing in the book during the window. Close any open editing tabs.
2. Make sure no agent batch is running or scheduled.
3. Confirm the latest Vercel deployment of `main` is the one live. That is the rollback target for the website.

## In the window, in order

| # | Step | Check before moving on | If it goes wrong |
|---|---|---|---|
| 0 | **Back up.** Recipes as JSON (as for every batch), then `node scripts/backup-photos.mjs`. Before the history migration it needs no login. | The script ends with "Backup verified" and lists 0 missing. Keep the folder. | Stop. Nothing has changed yet. |
| 1 | **M1** `20261221090000_revisions_versions_archive.sql` in the Supabase SQL editor. | Run `supabase/checks/roles.sql`. It must say 2 owners and 1 agent. If the agent isn't marked, mark it by hand with the private SQL in `imports/review/` (it holds the agent's email, so it stays out of git), then rerun the check. | Run its rollback. The history table stays, and running M1 again later picks it up. |
| 2 | **M2** `20261221090100_recipe_functions.sql` | The current website still saves (edit one note and change it back). | Run its rollback. |
| 3 | **Website:** merge `phase-a`, push and let Vercel deploy. | On a phone, as an editor: add, edit, cause a conflict from a second device, archive, restore, import. Signed out: the archived recipe is nowhere. | Vercel instant rollback to the deployment from "Before the window". |
| 4 | **M3** `20261221090200_one_way_in_no_delete.sql` right after step 3. Old open tabs can save directly only until this runs. | Run `supabase/checks/after-m3.sql`: "direct updates and deletes are refused". Save once on the phone again. | Run its rollback. |
| 5 | **M4** `20261221090300_photos_never_deleted.sql`. Supabase may refuse a trigger on its storage table. | If it applies: done. If refused: nothing changed, so note it. The trust boundary below and the photo backups remain the protection. | Run its rollback. |
| 6 | **Bundle:** `node scripts/build-bundle.mjs`, commit, deploy. | The saved copy's date is today. | Revert the commit. |
| 7 | **Back up again**, now with the history: `node scripts/backup-photos.mjs` (agent login). | "Backup verified", including old photos from the history. | Investigate before opening editing. |

The window ends here, and Kaylee can edit again.

## After the window

- Family accounts, as one approved batch: Tim creates each user in the Supabase dashboard, then their `editors` rows are added. They are ordinary editors by default, never owners.
- **Whenever recipes are archived**, rebuild the bundle (step 6). The saved copy is a dated snapshot, and an archived recipe stays in it until the next build. When the site shows it, it says how old it is.

## The trust boundary, plainly

- The website, the agent, every editor and owner, and the secret key **cannot** add, change, archive or restore a recipe except through the functions that check the revision, and nothing they hold can delete a recipe or a history entry.
- The **database owner** (the Supabase SQL editor) can change the schema, so it could switch these rules off on purpose. That is an approved schema change, never routine work. Even its direct edits go into the history, but they do not check revisions.
- **Supabase itself** (storage administrators, the platform) can always remove files.
- What protects against the last two: the independent backups from steps 0 and 7, kept outside Supabase.
- **Archived recipes are hidden, not withdrawn.** Their photos stay at their public addresses for anyone who already has the link. Old saved copies of the site may still include them until rebuilt. Making them truly private would need a private photo bucket and signed links. That is out of scope for now.
