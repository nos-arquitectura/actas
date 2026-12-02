-- Actas de Visita de Obra · nos arquitectura
-- FASE 2: personas de la obra (nombre, NIF, nº de colegiado y roles) y asistentes de cada visita.
--
-- Cómo ejecutarlo: Supabase > SQL Editor > New query > pegar todo > Run.
-- Es seguro: solo AÑADE dos columnas. No borra ni modifica obras, visitas ni apuntes ya guardados,
-- y se puede ejecutar más de una vez sin problema.
--
-- Los datos antiguos (promotor, proyectista, etc. escritos como texto) se siguen guardando igual;
-- la aplicación los convierte en la lista de personas la primera vez que se edita cada obra.

-- Personas de la obra: [{ "id": "...", "nombre": "...", "nif": "...", "col": "...", "roles": ["promotor", ...] }]
alter table public.obras add column if not exists personas jsonb not null default '[]'::jsonb;

-- Asistentes de cada visita: lista de "id" de las personas de la obra que asistieron.
alter table public.visitas add column if not exists asistentes_ids jsonb not null default '[]'::jsonb;

-- Comprobación de que siempre son listas.
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'obras_personas_lista') then
    alter table public.obras add constraint obras_personas_lista check (jsonb_typeof(personas) = 'array');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'visitas_asistentes_lista') then
    alter table public.visitas add constraint visitas_asistentes_lista check (jsonb_typeof(asistentes_ids) = 'array');
  end if;
end $$;

-- Que la web vea las columnas nuevas al momento.
notify pgrst, 'reload schema';

-- Resultado esperado: 2 filas (obras.personas y visitas.asistentes_ids).
select table_name, column_name, data_type
from information_schema.columns
where table_schema = 'public' and column_name in ('personas', 'asistentes_ids')
order by table_name;
