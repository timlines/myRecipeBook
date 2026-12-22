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
