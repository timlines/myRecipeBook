// A small stand-in for Supabase, so tests never touch the real cookbook.
// It copies the behavior the agent relies on: filters, versions, sign-in, refused deletes,
// and ingredients with their keys rearranged. The real delete rule is checked by supabase/tests/agent_access.sql.
export function fakeSupabase({ recipes = [], categories = ['Breads', 'Desserts'], password = 'right', canDelete = false } = {}) {
    let clock = Date.UTC(2026, 11, 20);
    const stamp = () => new Date(clock += 1000).toISOString().replace('Z', '456+00:00');
    const rearrange = (value) => {
        if (Array.isArray(value)) return value.map(rearrange);
        if (value === null || typeof value !== 'object') return value;
        const keys = Object.keys(value).sort((a, b) => a.length - b.length || (a < b ? -1 : 1));
        return Object.fromEntries(keys.map((key) => [key, rearrange(value[key])]));
    };
    const store = (row) => ({ ...row, ingredient_groups: rearrange(row.ingredient_groups), updated_at: stamp() });
    const fake = {
        recipes: recipes.map(store), photos: new Map(), log: [], offlineAfter: Infinity, beforeWrite: null,
        categories: categories.map((name, index) => ({ name, position: index + 1 })),
        // Someone edits in the app, at any moment.
        personEdits(id, change) {
            fake.recipes = fake.recipes.map((row) => (row.id === id ? store({ ...row, ...change }) : row));
        },
        find: (id) => fake.recipes.find((row) => row.id === id),
        writes: () => fake.log.filter((line) => !line.startsWith('GET') && !line.includes('/auth/')),
    };
    const reply = (data, status = 200) => new Response(JSON.stringify(data), { status });

    fake.fetch = async (address, { method = 'GET', body, headers = {} } = {}) => {
        const { pathname, searchParams } = new URL(address);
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
        if (pathname === '/rest/v1/editors') return reply([{ user_id: 'agent', can_delete: canDelete }]);
        if (isWrite && headers.Authorization !== 'Bearer token') return reply({ code: '42501', message: 'not allowed' }, 401);
        if (isWrite) { const hook = fake.beforeWrite; fake.beforeWrite = null; hook?.(); }

        if (pathname.startsWith('/storage/')) {
            const name = pathname.split('/').pop();
            if (method === 'GET') return new Response(fake.photos.get(name));
            if (method === 'DELETE') return reply({ message: 'new row violates row-level security policy' }, 400);
            if (fake.photos.has(name)) return reply({ message: 'The resource already exists' }, 400);
            fake.photos.set(name, body);
            return reply({});
        }
        const table = pathname.split('/').pop();
        const matches = (row) => [...searchParams].every(([key, value]) => !value.startsWith('eq.') || String(row[key]) === value.slice(3));
        const found = fake[table].filter(matches);
        if (method === 'GET') return reply(found);
        if (method === 'DELETE') return reply([]); // the database quietly skips rows you may not delete
        const change = JSON.parse(body);
        if (method === 'PATCH') {
            const changed = new Map(found.map((row) => [row, table === 'recipes' ? store({ ...row, ...change }) : { ...row, ...change }]));
            fake[table] = fake[table].map((row) => changed.get(row) ?? row);
            return reply([...changed.values()]);
        }
        const key = table === 'recipes' ? 'id' : 'name';
        if (fake[table].some((row) => row[key] === change[key])) return reply({ code: '23505', message: 'duplicate key' }, 409);
        const row = table === 'recipes' ? store(change) : change;
        fake[table].push(row);
        return reply([row], 201);
    };
    return fake;
}
