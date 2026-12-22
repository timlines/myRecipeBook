# Removing photos

Tim's principle: *keep family recipes and their history, but don't keep unnecessary or accidentally uploaded photos forever.*

Until now, no photo could ever be deleted. This change lets owners (Kaylee and Tim) remove photos permanently. Everything else stays permanent: recipes, history, attribution, stewardship, suggestions and the records of every removal.

Branch: `suggested-photos`. Migration: `supabase/migrations/20261226090000_photo_removal.sql`. Undo: `supabase/rollback/20261226090000_photo_removal.down.sql`.

## Who can do what (enforced by the database)

| | Owner (signed in) | Agent acting for an owner | Steward / family editor | Visitor / secret key |
|---|---|---|---|---|
| See every photo and what uses it | yes | yes | no | no |
| Prepare a removal | yes | yes | no | no |
| Approve a removal | **yes** | **no** | no | no |
| Carry out an approved removal | yes | yes | no | no |
| Read the removal records | yes | yes | no | no |

- **The rules live in the database.** Storage removes a file only if the delete rule (`public.may_remove_photo`) allows it. A trigger then checks the same thing again for every role, including the secret key and the database owner. Without an approved batch, every photo stays never-delete, as before.
- **Approval is a separate signed-in owner step.** `approve_photo_removal` refuses any agent account, including Tim's own agent, which otherwise has Tim's rights. It also needs the number of photos shown, so the approval matches what the owner saw.

## Two kinds of removal

**Cleanup** removes only photos that nothing needs. A photo counts as needed if any of these use it:
- a recipe, live or archived;
- any version in history;
- an **open** suggestion.

The database checks this three times: when the batch is prepared, when it's approved, and again at the moment each file is removed. The last check runs under a lock on that file, and any save that would start using the file takes the same lock. Whichever comes second waits, then sees the other's result:
- A save in progress makes the approval wait, then refuse.
- A removal in progress makes the save wait, then refuse.

Concurrency checks 61 and 62 test both orders.

**Privacy removal** is for a personal photo uploaded by mistake. It needs a written reason of at least 10 characters, and it removes the photo even if recipes or history use it. Nothing in recipes or history is rewritten. They keep the photo's name, and the site shows "Photo removed" for any name in `public.removed_photos`. A recipe like that can still be edited, but no save can start using a removed or being-removed photo.

**Closed suggestions** (declined, withdrawn or accepted) are kept forever, but they don't hold on to their photos. Tim chose this so a declined photo isn't kept forever. The record lists every suggestion that mentioned the file.

## Labels on the Photos page

| Label | Meaning |
|---|---|
| In use | A recipe, its history or an open suggestion needs it. Only a privacy removal can take it. |
| Unused | A public photo that nothing mentions. |
| Stray copy | A public copy that only a closed suggestion mentions. This happens when a photo was published and then the suggestion was declined. |
| Abandoned upload | A private file that no suggestion mentions. The upload worked but the suggestion was never sent. |
| Declined / Withdrawn suggestion | The private photo of a closed suggestion. |
| Private original | The private file of an accepted suggestion. The public copy is what the recipe uses. |
| Duplicate | Another file has the same checksum. |

## The flow

1. An owner ticks photos, gives a reason, and presses **Remove…**. This prepares the batch, and the database refuses it if any of the photos is in use.
2. The owner sees a preview of exactly those photos and presses **Remove N permanently**. That is the single confirmation. It approves the batch (good for 24 hours) and asks Storage to remove the files.
3. A report says what was removed and what wasn't, with the reason.
   - **Partial failures:** each file is recorded on its own, and the batch stays open with a **Finish removing** button until the approval runs out. Running it again is safe, because a file that's already gone counts as removed.
   - **A file that changed:** if a different file appears under the same name, it is not removed, because the size and checksum are fixed when the batch is prepared.
   - **When the approval runs out:** the batch is finished, and anything left is marked "not removed".
4. **Removals the agent prepares** (`node scripts/recipes.mjs prepare-removal removal.json`) wait under **Waiting for you** until an owner reviews and approves them. Back, or Cancel, removes nothing.

Every batch keeps a permanent record: who prepared it, who approved it, when, why, what used each file, and what happened to each file. Only owners can read it. Nobody can change or delete these records.

## Where copies live, and what happens to each

| Copy | Ordinary cleanup | Privacy removal |
|---|---|---|
| Public bucket `recipe-photos` | Removed | Removed |
| Private bucket `suggested-photos` | Removed | Removed |
| Thumbnails | None exist. Image resizing is a paid feature and isn't used. | Same |
| Supabase CDN (public photos) | Can keep serving the old copy until its cache time runs out. **See the risk below.** | Same |
| Browsers that already showed it | Keep it until its cache time runs out | Same |
| Private photos after removal | Served only through the logged-in endpoint, never as shareable links. A cached answer lasts at most until that person's login token expires (1 hour). | Same |
| Backups on Tim's computer (`imports/backups`) | Left alone. They're private, and they're the way back. | `node scripts/backup-photos.mjs --scrub-privacy` removes the file from every backup and notes it in that backup's manifest, which still verifies. **Run it only after Tim says yes.** |
| New backups | Removed photos are never copied, even if a recipe still names them or a cache still serves them. The manifest lists them. | Same |
| Photos shipped with the site (`images/`, in git) | Not covered. They aren't in storage. Removing one means a git change and history rewrite, which is a separate decision. | Same |

## Risks and trade-offs

- **Cached copies of public photos (the main limit).**
  - Until today, uploads set a one-year browser and CDN cache. On the free plan, Supabase's CDN isn't told when a file is deleted, and purging the cache needs the Pro plan. So a public photo uploaded before this change could, in theory, still be served from a CDN edge or a phone's cache for up to a year after removal, to someone who already has its exact link.
  - The names are random and the site stops linking to the photo. In practice it disappears from the CDN once nobody asks for it, but that can't be guaranteed at $0.
  - **This branch changes new uploads to a one-hour cache**, so any photo uploaded from now on is gone from caches within an hour of removal. The cost: phones download photos again more often, which is trivial on the free plan.
  - If an old photo truly has to vanish from the CDN at once, the only option is a paid purge. That's for Tim to decide.
- **Removal can't be undone.** The backups are the way back for a cleanup, but not for a privacy removal once it has been scrubbed.
- **The never-delete guarantee is now conditional.** It used to be absolute. Now it holds unless a signed-in owner approves a batch, and the database checks that approval. A stolen owner login could remove photos, though it couldn't touch recipes or history. A stolen agent login can only prepare a batch.
- **Storage could fail halfway.** On hosted Supabase the Storage API removes the database row, then the file. If deleting the file fails, the file can't be reached through the API (there's no row), but it may still sit in storage, out of our reach. The rehearsal checks what Storage does here.
- **The hosted behaviour still needs a rehearsal** on the throwaway project. These things need checking there:
  - that Storage's remove honours our rule and our trigger;
  - that a refused file is skipped rather than failing the whole call;
  - that the after-delete record is written;
  - that a cross-bucket copy keeps the checksum (from the suggested-photos work).

  The local test bed has no real Storage API.
- **Cost:** $0. No new services, and removing photos only frees space.

## Undo

`supabase/rollback/20261226090000_photo_removal.down.sql` puts back the absolute never-delete guard on both buckets. It keeps every record (readable by the database only), and it can be applied again later (rollout checks R10 and R11). Photos that were already removed stay removed. Roll back the website first.

## Tests

- **Database checks 54–62 and R10–R11:**
  - permissions for every role;
  - cleanup refusing live, archived, history and open-suggestion uses;
  - one approval removing exactly the batch, with records;
  - partial removals;
  - rechecks for "in use again", "file changed" and "approval ran out";
  - privacy removal keeping recipes and history byte-for-byte;
  - cancelling;
  - both race orders;
  - undo and redo.
- **Website:** `tests/photo-removal-browser.test.mjs` covers the full owner flow, privacy with a partial failure and retry, the placeholder, and the agent-prepared batch. Agent and backup tests cover the rest.
