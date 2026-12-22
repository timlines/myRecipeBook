# Proposal: suggested photos (private until accepted)

For review (Tim, then Codex). Nothing here is built. Christmas ships with suggested photos turned off.

## The goal

Family members suggest real photos for existing recipes, replacing the AI pictures. The photo stays private
until the recipe's steward (or an owner) has seen it and accepted it. Then it is published. Declined and
withdrawn photos stay private. Nothing that works today changes, and it stays $0/month.

## The one hard part: storage and the database are separate

A photo is a file in Supabase Storage. Accepting a suggestion is a change in the database. **They cannot be one
transaction**: copying the file happens through the Storage API, outside Postgres. So "publish the photo" and
"accept the suggestion" are two steps, and either can fail without the other.

The design makes that safe through ordering. **The database only ever points a recipe at a photo that already
exists in public storage, and it checks that the photo is the same file that was reviewed.** So the bad half
("the recipe was accepted but the photo is missing") cannot happen. The other half ("the photo was copied but
the accept failed") is harmless and retryable.

### Steps when a steward accepts a suggestion with a photo

| # | Who | What | If it fails |
|---|---|---|---|
| 1 | Database (`begin_photo_publish`) | Checks the caller may decide on this recipe and the suggestion is open. Gives the photo its public name, a new random `upload-<uuid>.jpg`, and records it on the suggestion. Calling it again returns the same name. | Nothing happened. Try again. |
| 2 | Browser (Storage API) | Copies the private file to the public bucket under that name. | Nothing public. Try again. |
| 3 | Database (`accept_suggestion`) | In one transaction: checks rights and revision as today, then checks the public file exists, **and has the same size and checksum as the private file recorded when the suggestion was made**. Only then does it set the recipe's photo and mark the suggestion accepted. | The recipe is unchanged and the suggestion still open. The copy from step 2 sits in public storage, linked from nothing. Retrying step 3 is safe (step 2 sees the copy already there and moves on). |

**Publish succeeds, accept fails** (the recipe changed meanwhile, the connection dropped, or someone declined
it first): the recipe is untouched. Here's what that leaves:
- There's an unlinked copy under a random 122-bit name. Visitors cannot list the bucket and nothing links to it, so in practice nobody can reach it, but strictly it is public.
- The steward is told what happened, as today: "The recipe changed after this suggestion was made…", with Accept anyway or Decline.
- An accept retried after a dropped connection finds the work already done and just shows success.

**Accept succeeds, publish fails:** impossible by design, because step 3 refuses until the public copy exists and
matches.

**The stranded copy, if the suggestion ends up declined or withdrawn after step 2.** This is the one gap in
"declined photos stay private". It needs your call:
- **(a) Accept it.** The copy stays unlinked at an unguessable name, and is listed on the suggestion and in backups.
- **(b) Owners can remove it.** A narrow exception to "photos are never deleted": an owner may delete a public photo only if no recipe or version has ever used it, and it is the recorded copy of a declined or withdrawn suggestion. It is logged first. Deleting is on your ask-first list, so this would be your explicit change of that rule.

I recommend **(a)** for now. It only happens when an accept fails and is then declined, and with a random name
the copy is unreachable in practice.

## What changes

**Storage** (new private bucket `suggested-photos`: JPEG only, 2 MB a file, the same limits as `recipe-photos`)

| Rule on the private bucket | Who |
|---|---|
| Add a file | Any editor, only under their own folder (`<their account id>/<random>.jpg`). Never replace one (no update), and never delete one (a trigger, like the public bucket). |
| Read a file | The person who uploaded it, owners, and the steward of the recipe whose open or decided suggestion uses it. The agent reads as the person it acts for. Checked by a server-side function, not by the browser. |
| List the bucket | Nobody but owners. |

The public bucket is unchanged.

**Database** (one migration after the family migration)
- `suggestions` gains `photo` (the private file), `photo_size` and `photo_checksum` (read from Storage's own record of the file at suggestion time), and `publish_name`.
- `suggest_change`:
  - It accepts a private file only if it exists, was uploaded by the caller (or their agent's person), and is not used by another suggestion. It records its size and checksum.
  - Public photo names still cannot be proposed.
  - A suggestion's photo can never be swapped afterwards, because files are add-only. So the steward accepts exactly what they saw.
- New `begin_photo_publish`. `accept_suggestion` gains the step 3 checks. Decline and withdraw are unchanged.
- `backup_people`-style owner-only reads for the backup (below).
- The undo hides the private bucket again and deletes nothing.

**Website**
- **Suggest form:** a photo field again, uploading to the private bucket.
- **Review card:** the proposed photo is shown as a preview. It's fetched with the reviewer's own login, so there's no shareable link, and nothing goes into public storage just to show it.
- **Accept:** runs steps 1–3, with a clear message and retry if a step fails.

**Agent tool:** a suggestion with a photo file, and the same three-step accept. It shows up in the usual preview.

**Backup:** private photos are downloaded too (signed in as the agent, which has owner rights), checked against the
manifest, and kept in the git-ignored backup folder with everything else.

## Security risks and how each is handled

| Risk | Handling |
|---|---|
| A storage policy mistake exposes private photos | All rules are written in SQL on `storage.objects` and checked by one server function. **Storage is not in my local test database**, so this must be rehearsed on a hosted throwaway project: real uploads, copies and reads as each person. |
| The photo is swapped between review and accept | Files are add-only, and the checksum is recorded at suggestion time and checked at accept. |
| Location data in phone photos (GPS in EXIF) | The website redraws every photo before uploading, which drops EXIF (already true for recipe photos). Someone calling the API directly could skip that, but files they upload are only ever seen by reviewers until accepted. Worth stripping server-side later; Supabase's free plan has no image processing. |
| A family member uploads an unsuitable photo | Only the steward and owners ever see it, and only accepting publishes it. |
| Stranded public copies | See option (a) or (b) above. |
| Family members can already add files to the public bucket | True today (they add photos to their own recipes). Unchanged by this proposal; worth tightening later so public uploads must belong to a recipe they look after. |

## Budget

$0/month. The free plan includes 1 GB of file storage and 5 GB egress (5 GB cached), and is never billed for
egress. Our photos are shrunk to about 0.2–0.4 MB, and an accepted photo is stored twice (private and public),
so the book has room for well over 1,000 accepted photos. No paid features are needed: no image transformations
or Edge Functions, just two Storage API calls from the browser.

## Effort and timing

| Part | Estimate |
|---|---|
| Migration: bucket, policies, suggestion columns, two functions, undo | half a day |
| Website: photo in the suggest form, private preview, three-step accept with retry | half a day |
| Agent tool and backup | 2–3 hours |
| Tests: SQL, browser, and a **hosted rehearsal** (storage can only be tested there) | half a day |
| Codex review | at least one round |

**Not for the Christmas release.** About 2 days plus review, and the risky part (storage permissions) can only
be tested on hosted Supabase. Adding it now would put the family-editing rollout on the 24th at risk. I propose
building it in early January on top of the released family editing.

**Until then:**
- Stewards can put real photos on their own recipes, and owners on any recipe, as today.
- Family can send photos to you or Kaylee to add, or the agent can add them in an approved batch (it acts as you).

## Decisions for Tim

1. Stranded public copies: (a) accept them, recommended, or (b) an owner-only, logged exception to "photos are never deleted".
2. Build in early January, after the Christmas release (recommended), or now.
3. Later, separately: tighten who may add files to the public bucket.
