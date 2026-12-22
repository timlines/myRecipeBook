# Review request: suggested photos and photo removal (branch `suggested-photos`)

You are reviewing two changes to a family cookbook: a static site on Vercel, with a Supabase Postgres database protected by row-level security. You already reviewed the base of this branch, `family-editing` (family roles, stewards, suggestions).

The two changes:
1. **Suggested photos.** A family member can suggest a new photo for a recipe. It stays in a private bucket until the recipe's steward or an owner accepts it. Accepting takes three steps: the database names the public copy, Storage copies the file, then the accept checks the copy's size and checksum.
2. **Photo removal.** Until now no photo could ever be deleted. Now owners can permanently remove photos, but only in a batch that a signed-in owner approved. A cleanup batch refuses photos that anything uses. A privacy batch removes a photo even if recipes use it, and recipes and history are not rewritten; the site shows a placeholder instead.

**Requirements (from Tim, Dec 22):**
- **Who can remove photos.**
  - Only owners can authorize a permanent photo deletion.
  - Editors and stewards cannot delete photos, not even their own.
  - Agents may prepare a cleanup batch, but carrying it out needs an owner's explicit approval.
  - All of this is enforced server-side.
- **What cleanup may remove.**
  - Ordinary cleanup must refuse photos used by active recipes, archived recipes, historical versions or retained suggestions. Tim chose that declined, withdrawn and accepted suggestions do not retain their photos.
  - References are checked again right before deletion, so a race can't break anything.
- **Privacy removal.** It is a separate, explicit procedure, and it works even if the photo is referenced. Its placeholder must not destroy or rewrite history.
- **Records and failures.**
  - The record shows who authorized each deletion, when and why.
  - A partial failure is handled safely, and the report says what was removed.
- **What must not change.**
  - History, attribution and stewardship stay intact.
  - Permanent recipe deletion stays prohibited.
  - The cookbook still costs $0 a month.
- **Previously issued URLs.** A deleted private photo can't be fetched through a URL handed out earlier, once caches or links expire.

**Read first:**
- `docs/photo-removal.md`, the policy, including where copies live and the risks.
- `docs/proposal-suggested-photos.md`.
- The migrations `20261224090000_suggested_photos.sql` and `20261226090000_photo_removal.sql`, with their rollbacks.

**Please check especially:**
1. **Authorization through every path.** Look at the RPCs, the RLS policies on `storage.objects`, the BEFORE DELETE trigger, `acts_for`, and the service role.
   - Can anyone other than a signed-in human owner approve a removal?
   - Can anyone remove a file outside an approved, unexpired batch, or a file whose size or checksum changed since it was prepared?
   - Can an agent turn its own preparation into an approval?
2. **The recheck under a lock.** `private.lock_photo` is an advisory transaction lock. It is taken by `may_remove_photo` (during the delete rule and the trigger), by `approve_photo_removal`, and by the triggers on `recipes` and `suggestions`.
   - Is there an interleaving in which a recipe, a version or an open suggestion ends up pointing at a photo that a cleanup removed?
   - Versions are written by `stamp_recipe` from the recipe row. Is a path missing?
   - Is a side effect inside a delete-policy function acceptable (`may_remove_photo` writes a note)?
3. **Privacy removal never touches history.** Check that no function rewrites `recipes.photo` or `recipe_versions.content`. Also check that refusing new uses of removed names doesn't block editing a recipe whose photo was removed.
4. **Records.** Make sure `photo_removals`, `photo_removal_items` and `removed_photos` cannot be written, changed, deleted or truncated by any role. Anonymous visitors should read only `removed_photos (bucket_id, name, removed_at)`.
5. **Partial failure and retry.** Look at `finish_photo_removal` and `record_photo_removal`, at the expiry, and at the website's "Finish removing" button.
6. **Hosted Storage specifics we couldn't test locally** (the local test bed has no Storage API):
   - Does Storage's remove skip files that the delete rule refuses, or fail the whole call?
   - Does it delete the row before or after the file?
   - Does our AFTER DELETE trigger run?
   - Are we right that the free-plan CDN keeps serving deleted public files until their cache time runs out? New uploads now use one hour instead of one year.
7. **The website and agent.**
   - Website: `js/photos.js`, `js/book.js` (`carryOutRemoval`), and `js/app.js` for the placeholder.
   - Agent: `scripts/recipes.mjs` `photos` and `prepare-removal`.
   - Backups: `scripts/backup-photos.mjs` must skip removed photos, and `--scrub-privacy` must remove them from older backups.
8. **The undo.** Applying `20261226090000_photo_removal.down.sql` must bring back the absolute never-delete rule and keep every record.

**Tests:** both suites pass.
- `tests/db/run.sh <seed.sql>`: 80 checks pass. New ones are checks 46–62 and R8–R11.
- `node --test tests/*.test.mjs`: 86 tests pass. New: `tests/suggested-photos-browser.test.mjs`, `tests/photo-removal-browser.test.mjs`, and tests added at the end of the agent and backup test files.

Answer with:
- your findings, ranked by severity, each with the file and line, what goes wrong, and a concrete scenario;
- then ACCEPT, or a list of what must change before it ships.
