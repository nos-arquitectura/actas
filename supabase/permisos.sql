-- Arreglo de permisos de la API (configuración estándar de Supabase).
-- Es seguro: las reglas RLS siguen impidiendo que alguien que no sea del equipo vea nada.
grant usage on schema public to anon, authenticated, service_role;
grant all on all tables in schema public to anon, authenticated, service_role;
grant all on all functions in schema public to anon, authenticated, service_role;
grant all on all sequences in schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
notify pgrst, 'reload schema';

-- Comprobación: todas las filas deben decir puede_leer = true
select c.relname as tabla, pg_get_userbyid(c.relowner) as dueno,
       has_table_privilege('authenticated', c.oid, 'select') as puede_leer,
       c.relrowsecurity as rls_activo
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relname in ('miembros','obras','visitas','apuntes');
