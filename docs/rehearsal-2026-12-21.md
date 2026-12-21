# Phase A rehearsal on hosted Supabase, Dec 21, 2026

**Where:** the throwaway project `kaylees-recipes-rehearsal` (Lines Family org, free plan, us-east-2, Postgres 17), the
same region, plan and Postgres version as live. The live cookbook was only read (to compare settings), never changed.

**Setup:** live's three existing migrations, then two project settings matched to live (below). A read-only comparison
then showed tables, columns, access rules, grants, triggers, storage bucket, categories and default privileges
identical to live. Data: 19 real recipes (all 6 with uploaded photos, plus ones with quotes and special characters)
and 100 generated copies; stand-in Tim, Kaylee (owners) and agent (cannot delete), database-only, no passwords.

## Results

All checks below ran as SQL through the Supabase connector, acting as each account by setting its sign-in claims, the way
PostgREST does. Website saves were simulated this way: no browser or HTTP request was involved.

| Step | What was checked on hosted Supabase | Result |
|---|---|---|
| 1 M1 | Applies. Exactly the agent marked; Tim and Kaylee owners; new editors default to not owner. 119 snapshot versions, every recipe matching its version. History has RLS on, readable only by editors, not by visitors. | PASS |
| 1 | The current website's direct save still works after M1 and is recorded (revision 2, `edit`, `web`, Kaylee) | PASS |
| 2 M2 | Applies. `after-m2.sql` exactly as written: stale save refused as `revision_conflict`, recipe unchanged | PASS |
| 2 | Normal save; stale second-device save refused with the current revision; archive; editing archived refused; editors see archived, visitors don't; agent restore; add-only import skipped an existing recipe untouched; every change in the history with its origin and who | PASS (12/12) |
| 3 | Website deploy and phone check | Not rehearsed (no copy of the site points at this project) |
| 4 M3 | Applies. Direct insert/update/delete refused for owners and the secret key (42501); secret key cannot truncate recipes or history; the database owner cannot delete a recipe (`never_deleted`) or history (`history_permanent`) or truncate recipes; saving through `save_recipe` still works. `after-m3.sql` and `roles.sql` exactly as written | PASS |
| 5 M4 | **Supabase accepts the trigger on `storage.objects`.** A delete reproduced in SQL under the Storage API's database conditions (`storage.allow_delete_query` on; no HTTP request to the Storage API was made) is refused for the secret key and the database owner (`never_deleted`); an owner's delete removes nothing (no delete policy after M3); other buckets can still delete; uploads still work | PASS |
| 7 | The recovery backup's history check (`checkHistory`) on the real hosted history: 120 recipes, 125 versions | PASS |
| Rollback | All four rollbacks run; 120 recipes and all 125 versions kept; old direct saves work again | PASS, with one fix (below) |
| Forward again | M1 picks up the kept history: a recipe changed while history was off gets one "picked up again" version, unchanged recipes get none; M2–M4 apply again; saving works; history check passes on 120 recipes, 127 versions | PASS |

## Findings

1. **Rollback gave the secret key more than live has (fixed).** The M3 rollback granted `service_role` insert, update,
   delete and truncate on recipes and history. Live has never given the secret key add, change or delete, only
   truncate (from Supabase's default settings). Fixed in `supabase/rollback/20261221090200_one_way_in_no_delete.down.sql`
   (truncate only), and `tests/db/rollout.test.sh` R3 now fails if the secret key can write after a rollback (checked:
   it fails with the old line, passes with the fix).
2. **Live was created with newer Supabase settings than the local stand-in assumed.** New tables in `public` get RLS
   automatically (`ensure_rls` event trigger), and new tables give the website roles and the secret key no read or
   write rights. Phase A grants everything it needs explicitly, so nothing breaks. The local stand-in
   (`tests/db/supabase-shim.sql`) now uses live's default privileges; all 41 local checks still pass.
3. **Supabase already refuses plain SQL deletes of storage rows** (`storage.protect_delete`). The Storage API gets
   around that on purpose, and M4 is what stops it for recipe photos.

## Not covered by this rehearsal

- The website against these migrations (deploy, phone check, real conflicts between two devices over HTTP).
- A real sign-in and `recipes.mjs check-login` over the internet, and a delete through the Storage API's HTTP endpoint.
  The SQL above uses the same roles and settings the API uses. The HTTP path needs a real browser, because the
  workspace and Tim's PC shell cannot reach Supabase.

The throwaway project held copies of 19 real family recipes (with their chef names) and stand-in accounts with example.com addresses, no passwords. It was deleted on Dec 21, 2026.
