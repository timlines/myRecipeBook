# Review request: family editing (branch `family-editing`)

**Round 3.** Your round 2 findings are fixed, each with a regression test: see "Codex review 2 (Dec 22): fixed" in
`docs/rollout-family.md` (photo kept on accept, the backup fails closed and checks suggestions against the history,
check 42 independent of the fixture, "Added by" in the saved copy). The round 1 fixes and the hosted rehearsal of
round 2 (`docs/rehearsal-family-2026-12-22.md`) are unchanged; the one-line migration change will be rehearsed
again after this round. Tests now: `node --test tests/*.test.mjs` 86 pass; `tests/db/run.sh` 60 pass.


You are reviewing a change to a family cookbook (static site on Vercel, Supabase Postgres with RLS). Phase A, which you accepted, made every change go through security-definer functions with revision checks, permanent history, and no deletes. This change adds family editors for Christmas.

**Requirements (from Tim):**
- Family members can add new recipes; they go live immediately, with their names shown publicly.
- The person who adds a recipe becomes its steward: they edit it directly and accept or decline suggestions on it.
- Anyone signed in can suggest a change to any recipe. Suggestions are private to signed-in family (work in progress).
- Owners (Tim, Kaylee) can do everything; Kaylee decides conflicts.
- The agent has the rights of the person it acts for (Tim). Anything a person can do in the app, the agent can do too.
- Nothing that works today stops working without Tim's yes. Nothing is ever silently overwritten.

**Read first:** `docs/rollout-family.md`, then `supabase/migrations/20261223090000_family_roles_and_suggestions.sql` and its rollback.

**Please check especially:**
1. **Authorization.** Can a family editor change, archive or restore a recipe they don't steward, by any path (functions, RLS, the category foreign-key cascade, storage, `set_my_name`, `acts_for`)? Can anyone make themselves an owner, an agent, or a steward? Can a non-editor or anon read suggestions or `steward_id` in a way that matters?
2. **Never overwrite.** `accept_suggestion` refuses when the recipe moved on since the suggestion (`suggestion_outdated`) unless `over_newer_changes` is true. Is that enough, and is the UI's confirm wording honest about it?
3. **The suggestion probe** in `suggest_change` (apply inside a sub-block, then raise to roll back). Can it leave anything behind: a revision, a version row, a `cookbook.note` or `cookbook.suggestion` setting that leaks into the next change in the same transaction?
4. **`stamp_recipe`** now reads `cookbook.suggestion` into `approval_id`. Any way for a caller to set it and mislabel history?
5. **Null handling** in rights checks (one real bug was caught by tests: `steward_id = person` with a null steward let a save through; now `coalesce(..., false)`). Any others?
6. **Rollout order** (database before website) and the rollback (website first, then the down file, which keeps all data).
7. **The website** (`js/book.js`, `js/suggestions.js`, `js/editor.js` suggest mode, `js/nav.js`) and the agent tool (`scripts/recipe-actions.mjs`: suggest, accept, decline, withdraw in batches).

**Tests:** `tests/db/run.sh <seed.sql>` (59 pass), `node --test tests/*.test.mjs` (81 pass). New: `tests/db/database.test.sql` checks 30–40, `tests/db/rollout.test.sh` R6–R7, `tests/family-browser.test.mjs`, agent tests at the end of `tests/agent-access.test.mjs`.

Answer with: findings ranked by severity (file and line, what goes wrong, a concrete scenario), then ACCEPT or a list of what must change before it ships.
