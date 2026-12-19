// These two values are public by design: every visitor's browser needs them to read recipes.
// The database permissions in supabase/migrations decide who can change anything.
// Never put a secret key or the database password in this repository.
export const SUPABASE_URL = 'https://opqnqbwxkcldbpnjraiz.supabase.co';
export const SUPABASE_KEY = 'sb_publishable_c6tCgm6zo5sfoZ0ypo8qSw_UIiiIPSC';
