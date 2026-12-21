-- Undoes 20261221090100_recipe_functions. Roll back the website first: it calls these functions.
-- Run only with Tim's approval. If any step fails, nothing is applied.
begin;
drop function public.import_recipes(jsonb);
drop function public.restore_recipe(text, bigint, text);
drop function public.archive_recipe(text, bigint, text);
drop function public.save_recipe(text, bigint, jsonb, text);
drop function public.create_recipe(jsonb, text);
drop function private.insert_recipe(jsonb);
drop function private.invalid(text);
drop function private.field(jsonb, text);
drop function private.locked_recipe(text, bigint);
drop function private.require_editor();
commit;
