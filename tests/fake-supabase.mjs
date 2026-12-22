// A small stand-in for Supabase, so tests never touch the real cookbook.
// It copies what the website and agent rely on: the recipe functions (create, save, archive, restore,
// import) with their revision checks and error codes, visitors not seeing archived recipes, refused
// deletes, sign-in, and ingredients with their keys rearranged. The real rules are tested against a
// real database by tests/db/run.sh.
// history: false acts like the database before the history migration (no recipe_versions table).
// With history, every recipe gets a version for its current state (after any extra versions given), as the database does,
// and visitors are refused the history table exactly as the real grants refuse them.
// pageLimit: the most rows the server returns per request, whatever the request asks for.
// me: who the signed-in person is for my_rights and stewards (an owner by default; family: { owner: false, ... }).
export function fakeSupabase({ recipes = [], categories = ['Breads', 'Desserts'], password = 'right', agent = true, owner = false,
    history = true, versions = [], pageLimit = Infinity, me = { person: 'kaylee', owner: true, name: 'Kaylee' }, family = true } = {}) {
    let clock = Date.UTC(2026, 11, 20);
    const stamp = () => new Date(clock += 1000).toISOString().replace('Z', '456+00:00');
    const rearrange = (value) => {
        if (Array.isArray(value)) return value.map(rearrange);
        if (value === null || typeof value !== 'object') return value;
        const keys = Object.keys(value).sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
        return Object.fromEntries(keys.map((key) => [key, rearrange(value[key])]));
    };
    const FIELDS = ['title', 'chef', 'category', 'yield', 'photo', 'source_url', 'notes', 'ingredient_groups', 'instructions'];
    const pick = (recipe) => Object.fromEntries(FIELDS.map((field) => [field, recipe[field] ?? (field.endsWith('s') && field !== 'notes' ? [] : '')]));
    const store = (row, revision = 1) => ({ ...row, ingredient_groups: rearrange(row.ingredient_groups), revision, updated_at: stamp() });
    const fake = {
        recipes: recipes.map((row) => ({ archived_at: null, ...store(row) })), photos: new Map(), log: [],
        recipe_versions: [], historyBroken: false, suggestions: [], me,
        suggestedPhotos: new Map(), // the private bucket: name -> { body, owner }
        failCopy: false, // the next publish (copy) fails once
        // Photo removal: removals (newest first, each with its photo_removal_items), removed names,
        // and names Storage will skip once, as a partial failure would.
        photo_removals: [], removed_photos: [], skipRemove: new Set(), meIsAgent: false,
        offlineAfter: Infinity, beforeWrite: null, loseAnswer: false, notEditor: false,
        categories: categories.map((name, index) => ({ name, position: index + 1 })),
        // Someone else saves in the app, at any moment.
        personEdits(id, change) {
            fake.recipes = fake.recipes.map((row) => (row.id === id ? { ...row, ...store({ ...row, ...change }, row.revision + 1) } : row));
        },
        find: (id) => fake.recipes.find((row) => row.id === id),
        writes: () => fake.log.filter((line) => !line.startsWith('GET') && !line.includes('/auth/')),
    };
    if (history) {
        // Extra versions given are the first recipe's earlier history, chained one revision apart as the database
        // keeps them. Each recipe's current state is its newest version.
        const add = (recipeId, content) => {
            const parent = fake.recipe_versions.findLast((version) => version.recipe_id === recipeId);
            const version = { id: fake.recipe_versions.length + 1, recipe_id: recipeId, revision: (parent?.revision ?? 0) + 1,
                parent_version_id: parent?.id ?? null, content };
            fake.recipe_versions.push(version);
            return version;
        };
        versions.forEach((content) => add(fake.recipes[0]?.id, content));
        for (const row of fake.recipes) {
            const version = add(row.id, pick(row));
            Object.assign(row, { current_version_id: version.id, revision: version.revision });
        }
    }
    const reply = (data, status = 200) => new Response(JSON.stringify(data), { status });
    const refuse = (status, hint, details) => reply({ code: `PT${status}`, message: hint, hint, details: details && JSON.stringify(details) }, status);

    const manages = (row) => fake.me.owner || (row.steward_id && row.steward_id === fake.me.person);
    const openSuggestion = (id) => {
        const s = fake.suggestions.find((item) => item.id === id);
        if (!s) return [null, refuse(404, 'suggestion_missing')];
        if (s.status !== 'open') return [null, refuse(409, 'suggestion_closed', { status: s.status })];
        return [s];
    };
    const decide = (s, status, note) => Object.assign(s, { status, decided_by: fake.me.person, decided_by_name: fake.me.name,
        decided_at: stamp(), decision_note: note ?? '' });
    const functions = {
        backup_people: () => (fake.me.owner
            ? reply([{ user_id: 'kaylee', is_owner: true, is_agent: false, display_name: 'Kaylee', acts_for: null },
                { user_id: 'agent', is_owner: false, is_agent: true, display_name: '', acts_for: 'kaylee' }])
            : refuse(403, 'not_owner')),
        my_rights: () => reply({ editor: true, person: fake.me.person, owner: fake.me.owner, agent: false, name: fake.me.name }),
        suggest_change({ id, expected_revision: expected, recipe, note }) {
            const row = fake.find(id);
            if (!row) return refuse(404, 'recipe_missing');
            if (row.revision !== expected) return refuse(409, 'revision_conflict', { current_revision: row.revision });
            if (row.archived_at) return refuse(422, 'recipe_archived');
            let photo = null;
            if ((recipe.photo ?? row.photo) !== row.photo) {
                const file = fake.suggestedPhotos.get(recipe.photo);
                if (!file || file.owner !== fake.me.person) return refuse(422, 'suggestion_photo');
                photo = recipe.photo;
            }
            const proposed = { ...pick(recipe), photo: row.photo };
            if (!photo && JSON.stringify(rearrange(proposed)) === JSON.stringify(rearrange(pick(row)))) return refuse(422, 'invalid_recipe');
            const s = { id: fake.suggestions.length + 1, recipe_id: id, author_id: fake.me.person, author_name: fake.me.name,
                base_revision: row.revision, proposed, note: note ?? '', status: 'open', created_at: stamp(),
                photo, photo_checksum: photo && fake.suggestedPhotos.get(photo).body, publish_name: null };
            fake.suggestions.unshift(s);
            return reply(s);
        },
        accept_suggestion({ suggestion_id: id, expected_revision: expected, over_newer_changes: over }) {
            const [s, problem] = openSuggestion(id);
            if (!s) return problem;
            const row = fake.find(s.recipe_id);
            if (row.revision !== expected) return refuse(409, 'revision_conflict', { current_revision: row.revision });
            if (!manages(row)) return refuse(403, 'not_steward');
            if (row.revision !== s.base_revision && over !== true) return refuse(409, 'suggestion_outdated', { base_revision: s.base_revision, current_revision: row.revision });
            let photo = row.photo;
            if (s.photo) {
                if (!s.publish_name || fake.photos.get(s.publish_name) !== s.photo_checksum) return refuse(409, 'photo_not_published');
                photo = s.publish_name;
            }
            Object.assign(row, store({ ...s.proposed, photo }, row.revision + 1));
            decide(s, 'accepted').accepted_revision = row.revision;
            return reply({ recipe: row, suggestion_id: s.id });
        },
        begin_photo_publish({ suggestion_id: id, expected_revision: expected }) {
            const [s, problem] = openSuggestion(id);
            if (!s) return problem;
            const row = fake.find(s.recipe_id);
            if (row.revision !== expected) return refuse(409, 'revision_conflict', { current_revision: row.revision });
            if (!manages(row)) return refuse(403, 'not_steward');
            if (!s.photo) return refuse(422, 'no_photo');
            s.publish_name ??= `upload-published-${s.id}.jpg`;
            return reply({ suggestion_id: s.id, from: s.photo, to: s.publish_name });
        },
        decline_suggestion({ suggestion_id: id, note }) {
            const [s, problem] = openSuggestion(id);
            if (!s) return problem;
            if (!manages(fake.find(s.recipe_id))) return refuse(403, 'not_steward');
            return reply(decide(s, 'declined', note));
        },
        withdraw_suggestion({ suggestion_id: id }) {
            const [s, problem] = openSuggestion(id);
            if (!s) return problem;
            if (s.author_id !== fake.me.person) return refuse(403, 'not_author');
            return reply(decide(s, 'withdrawn'));
        },
        create_recipe({ recipe }) {
            const existing = fake.find(recipe.id);
            if (existing) return refuse(409, 'id_taken', { archived: Boolean(existing.archived_at) });
            const row = { id: recipe.id, archived_at: null, steward_id: fake.me.person, added_by: fake.me.name, ...store(pick(recipe)) };
            fake.recipes.push(row);
            return reply(row);
        },
        save_recipe({ id, expected_revision: expected, recipe }) {
            const row = fake.find(id);
            if (!row) return refuse(404, 'recipe_missing');
            if (expected === null || expected === undefined || row.revision !== expected) {
                return refuse(409, 'revision_conflict', { current_revision: row.revision });
            }
            if (!manages(row)) return refuse(403, 'not_steward');
            if (row.archived_at) return refuse(422, 'recipe_archived');
            Object.assign(row, store(pick(recipe), row.revision + 1));
            return reply(row);
        },
        archive_recipe: ({ id, expected_revision: expected }) => setArchived(id, expected, true),
        restore_recipe: ({ id, expected_revision: expected }) => setArchived(id, expected, false),
        import_recipes({ recipes: list }) {
            const added = []; const skipped = [];
            for (const recipe of list) {
                const existing = fake.find(recipe.id);
                if (existing) skipped.push({ id: existing.id, title: existing.title, archived: Boolean(existing.archived_at) });
                else { fake.recipes.push({ id: recipe.id, archived_at: null, ...store(pick(recipe)) }); added.push(recipe.id); }
            }
            return reply({ added, skipped });
        },
    };
    // ---------- Photo removal, as the database does it (the rules themselves are tested in tests/db) ----------
    const allPhotos = () => [...[...fake.photos.keys()].map((name) => ({ bucket_id: 'recipe-photos', name, size: 1000 })),
        ...[...fake.suggestedPhotos.keys()].map((name) => ({ bucket_id: 'suggested-photos', name, size: 2000 }))];
    const usesOf = ({ bucket_id: bucket, name }) => {
        const recipes = bucket === 'recipe-photos' ? fake.recipes.filter((row) => row.photo === name).map((row) => ({ id: row.id, title: row.title, archived: Boolean(row.archived_at) })) : [];
        const versions = bucket === 'recipe-photos' ? fake.recipe_versions.filter((v) => v.content.photo === name).map((v) => ({ recipe_id: v.recipe_id, revision: v.revision })) : [];
        const suggestions = fake.suggestions.filter((item) => (bucket === 'suggested-photos' ? item.photo === name : item.publish_name === name))
            .map((item) => ({ id: item.id, recipe_id: item.recipe_id, status: item.status }));
        return { recipes, versions, suggestions, blocking: recipes.length > 0 || versions.length > 0 || suggestions.some((item) => item.status === 'open') };
    };
    const waitingIn = (photo) => fake.photo_removals.find((removal) => ['prepared', 'approved'].includes(removal.status)
        && removal.photo_removal_items.some((item) => item.name === photo.name && item.status === 'waiting'));
    const owners = () => (fake.me.owner ? null : refuse(403, 'not_owner'));
    const report = (removal) => {
        const named = (status) => removal.photo_removal_items.filter((item) => status.includes(item.status));
        return { id: removal.id, status: removal.status, removed: named(['removed']).map((item) => item.name),
            waiting: named(['waiting']).map((item) => item.name), not_removed: named(['not removed', 'cancelled']).map((item) => ({ name: item.name, why: item.note })) };
    };
    Object.assign(functions, {
        photo_inventory: () => owners() ?? reply(allPhotos().map((photo) => {
            const uses = usesOf(photo);
            const labels = uses.blocking ? ['in use'] : photo.bucket_id === 'recipe-photos' ? [uses.suggestions.length ? 'stray copy' : 'unused']
                : uses.suggestions.length ? [uses.suggestions[0].status] : ['abandoned upload'];
            return { ...photo, uses, labels, waiting_removal: waitingIn(photo)?.id ?? null };
        })),
        prepare_photo_removal: ({ photos, kind, reason }) => {
            const refused = owners(); if (refused) return refused;
            if ((reason ?? '').trim().length < (kind === 'privacy' ? 10 : 3)) return refuse(422, 'removal_reason');
            const items = photos.map((photo) => ({ ...photo, uses: usesOf(photo), status: 'waiting', note: null }));
            const inUse = items.filter((item) => item.uses.blocking).map((item) => item.name);
            if (kind === 'cleanup' && inUse.length) return reply({ code: 'PT409', message: `Still in use, so cleanup cannot remove: ${inUse.join(', ')}.`, hint: 'photo_in_use' }, 409);
            const removal = { id: fake.photo_removals.length + 1, kind, reason: reason.trim(), status: 'prepared', prepared_by_name: fake.me.name,
                prepared_at: stamp(), photo_removal_items: items };
            fake.photo_removals.unshift(removal);
            return reply({ id: removal.id, kind, reason: removal.reason, count: items.length, photos: items.map(({ bucket_id, name, uses }) => ({ bucket_id, name, uses })) });
        },
        approve_photo_removal: ({ removal_id: id, photo_count: count }) => {
            if (!fake.me.owner || fake.meIsAgent) return refuse(403, 'owner_must_approve');
            const removal = fake.photo_removals.find((item) => item.id === id);
            if (removal.status !== 'prepared') return refuse(409, 'removal_not_prepared');
            if (count !== removal.photo_removal_items.length) return refuse(409, 'removal_changed');
            Object.assign(removal, { status: 'approved', approved_by_name: fake.me.name, approved_at: stamp() });
            return reply({ id, status: 'approved', photos: removal.photo_removal_items.map(({ bucket_id, name }) => ({ bucket_id, name })) });
        },
        cancel_photo_removal: ({ removal_id: id }) => {
            const removal = fake.photo_removals.find((item) => item.id === id);
            Object.assign(removal, { status: 'cancelled', cancelled_by_name: fake.me.name });
            removal.photo_removal_items.forEach((item) => { if (item.status === 'waiting') item.status = 'cancelled'; });
            return reply(null);
        },
        finish_photo_removal: ({ removal_id: id }) => reply(report(fake.photo_removals.find((item) => item.id === id))),
    });
    // Storage's remove: only files in an approved removal go, each one checked; anything else is skipped quietly.
    fake.removeFiles = (bucket, names) => {
        const removed = [];
        for (const name of names) {
            if (fake.skipRemove.delete(name)) continue;
            const removal = fake.photo_removals.find((item) => item.status === 'approved'
                && item.photo_removal_items.some((file) => file.name === name && file.bucket_id === bucket && file.status === 'waiting'));
            if (!removal || !fake.me.owner) continue;
            if (removal.kind === 'cleanup' && usesOf({ bucket_id: bucket, name }).blocking) continue;
            (bucket === 'recipe-photos' ? fake.photos : fake.suggestedPhotos).delete(name);
            Object.assign(removal.photo_removal_items.find((file) => file.name === name), { status: 'removed' });
            fake.removed_photos.push({ bucket_id: bucket, name });
            if (!removal.photo_removal_items.some((file) => file.status === 'waiting')) removal.status = 'finished';
            removed.push({ name });
        }
        return removed;
    };

    function setArchived(id, expected, archived) {
        const row = fake.find(id);
        if (!row) return refuse(404, 'recipe_missing');
        if (row.revision !== expected) return refuse(409, 'revision_conflict', { current_revision: row.revision });
        if (!manages(row)) return refuse(403, 'not_steward');
        if (Boolean(row.archived_at) === archived) return reply(row);
        Object.assign(row, { archived_at: archived ? stamp() : null, revision: row.revision + 1, updated_at: stamp() });
        return reply(row);
    }

    fake.fetch = async (address, { method = 'GET', body, headers = {} } = {}) => {
        const { pathname, searchParams } = new URL(address);
        const signedIn = headers.Authorization === 'Bearer token';
        const isWrite = method !== 'GET' && !pathname.startsWith('/auth/');
        if (isWrite && fake.writes().length >= fake.offlineAfter) fake.offline = true;
        if (fake.offline) throw new TypeError('fetch failed');
        fake.log.push(`${method} ${decodeURIComponent(address.split('.co')[1])}`);

        if (pathname === '/auth/v1/token') {
            return JSON.parse(body).password === password
                ? reply({ access_token: 'token', refresh_token: 'refresh', expires_in: 3600 })
                : reply({ error_code: 'invalid_credentials' }, 400);
        }
        if (pathname === '/auth/v1/logout') return reply({});
        // Before the history migration the editors table has only can_delete; after it, is_agent and is_owner.
        if (pathname === '/rest/v1/editors') {
            if (!signedIn || fake.notEditor) return reply([]);
            return reply([history ? { user_id: 'agent', is_agent: agent, is_owner: owner } : { user_id: 'agent', can_delete: owner }]);
        }
        if (isWrite && !signedIn) return reply({ code: '42501', message: 'not allowed' }, 401);
        if (isWrite) { const hook = fake.beforeWrite; fake.beforeWrite = null; hook?.(); }

        // The answer is lost after the change was made: the caller cannot tell whether it worked.
        const answer = (response) => {
            if (fake.loseAnswer) { fake.loseAnswer = false; throw new TypeError('fetch failed'); }
            return response;
        };

        if (pathname === '/rest/v1/rpc/my_rights' && (!signedIn || fake.notEditor)) return reply({ editor: false });
        if (pathname.startsWith('/rest/v1/rpc/')) {
            const run = functions[pathname.split('/').pop()];
            return answer(run ? run(JSON.parse(body)) : reply({ message: 'no such function' }, 404));
        }
        // The private bucket: upload into your own folder; read if you uploaded it or decide on its suggestion.
        if (method === 'DELETE' && /^\/storage\/v1\/object\/(recipe-photos|suggested-photos)$/.test(pathname)) {
            if (!signedIn) return reply({ message: 'not allowed' }, 401);
            return reply(fake.removeFiles(pathname.split('/').pop(), JSON.parse(body).prefixes));
        }
        if (pathname.includes('/suggested-photos/')) {
            const name = decodeURIComponent(pathname.split('/suggested-photos/')[1]);
            if (method === 'POST') {
                // (The own-folder rule is the database's; it is tested in the SQL tests.)
                if (!signedIn || !/^[^/]+\/[0-9a-f-]{36}\.jpg$/.test(name)) return reply({ message: 'new row violates row-level security policy' }, 403);
                if (fake.suggestedPhotos.has(name)) return reply({ message: 'The resource already exists' }, 400);
                fake.suggestedPhotos.set(name, { body: await new Response(body).text(), owner: fake.me.person });
                return reply({});
            }
            const file = fake.suggestedPhotos.get(name);
            const suggestion = fake.suggestions.find((item) => item.photo === name);
            const allowed = signedIn && file && (fake.me.owner || file.owner === fake.me.person || (suggestion && manages(fake.find(suggestion.recipe_id))));
            return allowed ? new Response(file.body) : reply({ message: 'Object not found' }, 404);
        }
        if (pathname === '/storage/v1/object/copy') {
            const { bucketId, sourceKey, destinationBucket, destinationKey } = JSON.parse(body);
            if (fake.failCopy) { fake.failCopy = false; return reply({ message: 'copy failed' }, 500); }
            const file = bucketId === 'suggested-photos' && fake.suggestedPhotos.get(sourceKey);
            const suggestion = fake.suggestions.find((item) => item.photo === sourceKey);
            if (!signedIn || !file || !suggestion || !manages(fake.find(suggestion.recipe_id)) || destinationBucket !== 'recipe-photos') return reply({ message: 'Object not found' }, 404);
            if (fake.photos.has(destinationKey)) return reply({ message: 'The resource already exists' }, 409);
            fake.photos.set(destinationKey, file.body);
            return reply({ Key: `recipe-photos/${destinationKey}` });
        }
        if (pathname.startsWith('/storage/')) {
            const name = pathname.split('/').pop();
            if (method === 'GET') return fake.photos.has(name) ? new Response(fake.photos.get(name)) : reply({ message: 'Object not found' }, 404);
            if (method === 'DELETE') return reply({ message: 'new row violates row-level security policy' }, 400);
            if (fake.photos.has(name)) return reply({ message: 'The resource already exists' }, 400);
            fake.photos.set(name, body);
            return reply({});
        }
        const table = pathname.split('/').pop();
        // Suggestions are for signed-in editors only: the real grants refuse visitors outright.
        if (table === 'suggestions' && !family) return reply({ code: 'PGRST205', message: 'Could not find the table public.suggestions' }, 404);
        if (table === 'suggestions' && !signedIn) return reply({ code: '42501', message: 'permission denied for table suggestions' }, 401);
        if (table === 'recipe_versions') {
            if (!history) return reply({ code: 'PGRST205', message: 'Could not find the table' }, 404);
            if (fake.historyBroken) return reply({ message: 'server error' }, 500);
            // Only editors can read the history: the real grants refuse visitors outright.
            if (!signedIn) return reply({ code: '42501', message: 'permission denied for table recipe_versions' }, 401);
        }
        // Visitors never see archived recipes. Editors who are signed in do.
        const visible = (row) => table !== 'recipes' || signedIn || !row.archived_at;
        const limit = Math.min(Number(searchParams.get('limit') ?? Infinity), pageLimit);
        const offset = Number(searchParams.get('offset') ?? 0);
        const matches = (row) => [...searchParams].every(([key, value]) => {
            if (value === 'is.null') return row[key] === null || row[key] === undefined;
            return !value.startsWith('eq.') || String(row[key]) === value.slice(3);
        });
        if (table === 'photo_removals' && (!signedIn || !fake.me.owner)) return reply([]);
        const found = fake[table].filter((row) => visible(row) && matches(row));
        if (method === 'GET') return reply(found.slice(offset, offset + limit));
        // Recipes cannot be added, changed or deleted directly: only through the functions above.
        if (table === 'recipes') return reply({ code: '42501', message: 'permission denied for table recipes' }, 403);
        if (method === 'DELETE') return reply([]);
        const change = JSON.parse(body);
        if (method === 'PATCH') {
            const changed = new Map(found.map((row) => [row, { ...row, ...change }]));
            fake[table] = fake[table].map((row) => changed.get(row) ?? row);
            return reply([...changed.values()]);
        }
        if (fake[table].some((row) => row.name === change.name)) return reply({ code: '23505', message: 'duplicate key' }, 409);
        fake[table].push(change);
        return reply([change], 201);
    };
    return fake;
}
