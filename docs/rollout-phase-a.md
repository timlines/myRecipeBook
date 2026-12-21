# Rolling out Phase A (safe saves, history, archive)

Every production step needs Tim's yes. Nothing here may run before Codex has passed the branch.
The whole rollout is one **maintenance window**. Reserve **60 minutes** for the first one, at a quiet time, so there is no pressure to carry on past a failed check. Any STOP means stop: roll back the last step and end the window.

## Before the window

1. Tell Kaylee: no editing in the book during the window. Close any open editing tabs.
2. Make sure no agent batch is running or scheduled.
3. Confirm the latest Vercel deployment of `main` is the one live. That is the rollback target for the website.
4. Check the agent's login: `node scripts/recipes.mjs check-login`. It really signs in with `.env.agent`, reads only the agent's own editor row, and changes nothing. Before M1 it must say the login works and the account is not an owner. A wrong password, a non-editor or an owner's login fails. (`show` and `list` cannot do this: they read without a login and need M1's columns.)
5. **M4 rule:** M4 is applied to production only after it has passed a rehearsal on a free throwaway Supabase project (Tim approves creating that project). Without a passed rehearsal, step 5 is skipped, and the narrower protection in the trust boundary applies. **Rehearsed Dec 21, 2026: passed** (see `docs/rehearsal-2026-12-21.md`), so step 5 runs.

## In the window, in order

| # | Step | Check before moving on | If it goes wrong |
|---|---|---|---|
| 0 | **Back up:** `node scripts/backup-photos.mjs --before-history`. It saves every recipe and every uploaded photo, with no login. It refuses if the history already exists. | It ends with "Backup verified": the live recipe count, read at the start of the window (118 on Dec 21, 2026), 0 missing. Keep the folder. | Stop. Nothing has changed yet. |
| 1 | **M1** `20261221090000_revisions_versions_archive.sql` in the Supabase SQL editor. | Run `supabase/checks/roles.sql` (2 owners, 1 agent). Then run `imports/review/check-identities.private.sql` and read the names: Tim and Kaylee are owners, the agent account is the agent, nobody else is either. Counts alone could be the wrong people. If the agent isn't marked, run `mark-agent.private.sql` and check again. Both files hold real emails, so they stay out of git. Then `node scripts/recipes.mjs check-login` must say the account is marked as the agent. | Run its rollback. The history table stays, and running M1 again later picks it up. |
| 2 | **M2** `20261221090100_recipe_functions.sql` | Run `supabase/checks/after-m2.sql`: as the agent, it tries `save_recipe` on an existing recipe with a wrong revision. It must say it was refused as a revision conflict and the recipe is unchanged. Any other error stops the rollout, and nothing is changed either way. (No test recipe is created: it could never be deleted.) The current website still saves. | Run its rollback. |
| 3 | **Website:** merge `phase-a`, push and let Vercel deploy. | Keep this short, because old open tabs can still save directly until step 4. On a phone, as an editor: edit, cause a conflict from a second device, archive, restore. Signed out: the archived recipe is nowhere. | Vercel instant rollback to the deployment from "Before the window". |
| 4 | **M3** `20261221090200_one_way_in_no_delete.sql` right after step 3. | Run `supabase/checks/after-m3.sql`: "direct updates and deletes are refused". Run `check-identities.private.sql` again. Save once on the phone again. | Run its rollback. |
| 5 | **M4** `20261221090300_photos_never_deleted.sql`, **only if it passed the rehearsal** (see the M4 rule). Otherwise skip this step. | If hosted Supabase refuses it anyway: nothing changed, and the backups remain the protection. | Run its rollback. |
| 6 | **Bundle:** `node scripts/build-bundle.mjs`, commit, deploy. | The saved copy's date is today, its recipe count matches the live book, and it has no archived recipes (the script refuses if it does). | Revert the commit. |
| 7 | **Recovery backup:** `node scripts/backup-photos.mjs --with-history`. It signs in as the agent first, then saves every recipe (archived ones too), every version with its parent, author and note, and every photo any version used. | "Backup verified": every version belongs to a recipe in the backup, each recipe's current version is its own at the same revision with nothing newer, and every parent is the same recipe one revision before. If someone saved during the backup, it reads again (up to 3 times) and otherwise fails. | Investigate before opening editing. |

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

## Rollout record, Dec 21, 2026

Tim approved running the rollout through the Supabase connector (SQL as the database owner) instead of the agent CLI.

| Step | Done | Result |
|---|---|---|
| 0 | Photo backup `--before-history` (Tim) and a JSON backup (connector) | 118 recipes, 7 of 7 photos, verified |
| 1 | M1; role, identity and history checks | 2 owners, 1 agent; identities confirmed by Tim; 118 snapshot versions, all matching |
| 2 | M2; `after-m2.sql` | Stale save refused as `revision_conflict`, nothing changed |
| 3 | Website `fcc5ff1` deployed; Tim's phone check | Edit, archive, restore worked (Alfredo revisions 2 to 5) |
| 4 | M3; direct writes and deletes tried as an owner, the secret key and the database owner; roles and identities again | All refused; 2 owners, 1 agent, identities unchanged |
| 5 | M4 (after its passed rehearsal); a Storage-API-style delete of a real photo, reproduced in SQL | Accepted by Supabase; delete refused; 8 photos kept |
| 6 | Saved copy rebuilt and deployed (`383634b`) | 118 recipes, none archived |
| 7 | Recovery export through the connector, then one package with the photos (`imports/backups/2026-12-21-recovery-package`) | 118 recipes, 122 versions, passes `--verify` |

Not yet done (Codex final review, Dec 21):
- The agent's own login (`recipes.mjs check-login`) was not run, because `.env.agent` was never set up. Agent work so far goes through the connector. Run `check-login` before the agent CLI is used for a batch.
- On a phone after M3: a save, the conflict message from a second device, and an archived recipe hidden when signed out.
- Storage has one unreferenced photo (`upload-7eb903fc…`, Dec 19, before the history); it goes into the recovery package once downloaded.

