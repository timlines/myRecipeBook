# Rehearsal: family editing on hosted Supabase (Dec 22)

Throwaway project `kaylees-recipes-rehearsal` (free plan, us-east-2, same Postgres 17 as live), built like live:
the three Dec 19–20 migrations, 7 real recipes and stand-in accounts (example.com, no passwords), then Phase A
M1–M4, then a Kaylee edit and an agent edit, so it matched live before the window. Then the rollout steps in order.

| Step | Result |
|---|---|
| 1 Migration | Applied in one go. Recipes and versions unchanged (7, 9); no recipe has a steward. |
| 2 Private step | Agent acts for Tim; names Tim, Kaylee (and two family stand-ins). |
| 3 Checks, as each person | All as designed (below). |
| Undo (rollback file) | Phase A rules back: any editor saves any recipe, non-editors refused, suggestions hidden. Kept: 4 suggestions, the steward, all names, the agent's link. |
| Redo (migration again) | Kept suggestions visible again, steward rules back, agent again "Tim (agent)" with owner rights, visitors still refused. |

**Checks (hosted):**
- Family: adds a recipe (live at once, visitors see it, she is its steward); edits her own; cannot edit or archive others' (`not_steward`), import (`not_owner`) or rename categories (0 rows); cannot write suggestions directly or accept on others' recipes.
- Suggestions: suggesting leaves the recipe untouched; an unchanged suggestion is refused; visitors and service_role are refused outright; a signed-in non-editor sees none.
- Owner accept: stale revision refused; accept changes the recipe and history reads "Accepted a suggestion from Jess / suggestion 3"; a second accept is refused.
- Outdated: a suggestion made before Kaylee's newer edit is refused (`suggestion_outdated`) and her edit kept; accepting on purpose works.
- Steward declines on her own recipe; the author withdraws her own.
- Agent: rights "Tim (agent)" owner; edits a family member's recipe; imports; cannot rename itself.
- Suggestions cannot be deleted or truncated, even by the database owner.
- Supabase security advisor: nothing new from this migration. It lists the save and suggestion functions as callable by signed-in users, which is the design (each checks rights inside), and "leaked password protection" off (a project setting, not part of this change).

**For the live window:**
1. The Supabase connector asks Tim to approve a migration with `drop`/`revoke` lines, and times out after 2 minutes. Tim must be at his phone or computer for steps 1 and any rollback.
2. Run migrations one at a time: two at once can get the same version number and one fails (it fails cleanly; retry).
3. Not a product issue, noted so nobody repeats it: in a SQL test helper, a parameter named like a column (`notes`) silently means the column.

## Round 2 (Codex review 1 fixes), same day

Same throwaway project. The round-1 undo file took it back to the live state (Phase A, with the round-1 data
kept: 4 suggestions, 1 steward, no "added by"). Then the corrected migration, the corrected undo, and the migration
again, all through the connector, one at a time. (The connector's approval prompt timed out once on the undo; the
retry applied. A timed-out prompt applies nothing.)

| Step | Result |
|---|---|
| Migration (round 2) | Applied in one go over the existing data. |
| Checks, as each person | All as designed (below). |
| Undo (round-2 rollback file) | Jess refused (`not_editor`) for her own recipe and for adding one; suggestions hidden; Kaylee and the agent still edit; visitors still cannot read steward ids. Kept: 3 stewards, "added by" names, 6 suggestions. |
| Redo (migration again) | Jess edits her own recipe again, still refused on chili (`not_steward`); the 6 suggestions visible again; agent "Tim (agent)", owner. |

**Checks (hosted), one per Codex finding:**
- HIGH-01: an outdated suggestion accepted with `over_newer_changes => NULL` is refused (`suggestion_outdated`), and so is leaving it out; Kaylee's newer notes stay. Accepting with `true` works and history reads "Accepted a suggestion from Jess" with the suggestion's id.
- HIGH-02: Kaylee saved the same change a suggestion proposed, accepted the suggestion (no new revision), then created another recipe in the same transaction: the new recipe's history has no suggestion id and no note.
- HIGH-03: suggesting a new photo is refused (`suggestion_photo`); a suggestion that leaves the photo out keeps the current one.
- MEDIUM-01: Jess's new recipe: steward Jess, "Added by Jess", her "Recipe from: Grandma" kept separately (in every version).
- MEDIUM-03: the people list for backups: Jess refused (`not_owner`), Kaylee and the agent read all 5.
- MEDIUM-04: visitors can read `added_by` but not `steward_id` (permission denied), nor suggestions.
- MEDIUM-05: covered by the undo row above.
- Unchanged: Jess cannot edit chili; the agent edits Jess's recipe.
- Security advisor: nothing new. Same as round 1 (the save and suggestion functions are callable by signed-in users by design; "leaked password protection" is a project setting), plus the rehearsal's own test helpers in schema `rh`, which exist only on the throwaway project.

The migration and undo were sent through the connector with their comments left out; the code was otherwise the
files on this branch. On live, the files themselves are applied.

## Round 3 (accept keeps the current photo), same day

Same throwaway project. The unchanged undo file, then the round-3 migration (one changed line), both through the
connector one at a time (the first prompt timed out once; the retry applied; a timed-out prompt applies nothing).

- Codex's photo scenario: Jess suggests notes while chili's photo is `chili.jpg`; Kaylee replaces it with `new.jpg`;
  Kaylee accepts the older suggestion on purpose: the photo stays `new.jpg`, the notes are Jess's, and history reads
  "Accepted a suggestion from Jess" with the suggestion's id.
- An outdated suggestion accepted with `over_newer_changes => NULL` is still refused (`suggestion_outdated`); Kaylee's
  notes stay.
- Unchanged: Jess cannot edit chili (`not_steward`) and edits her own recipe; the agent is "Tim (agent)", owner;
  visitors read "added by" but not steward ids.
- Security advisor: nothing new (same as rounds 1 and 2, plus the rehearsal's own test helpers in schema `rh`).
