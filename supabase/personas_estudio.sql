-- Actas de Visita de Obra · nos arquitectura
-- Personas habituales del estudio (por ejemplo, los proyectistas): salen como botón "+ Nombre"
-- al editar cada obra, para añadirlas con sus datos sin escribirlos cada vez.
-- Sus datos (NIF, nº de colegiado) se guardan SOLO en la base de datos, nunca en este repositorio público.
--
-- Ejecutar en Supabase > SQL Editor. Es seguro repetirlo: no borra nada.

create table if not exists public.personas_estudio (
  id uuid primary key default gen_random_uuid(),
  nombre text not null,
  nif text default '',
  col text default '',
  roles jsonb not null default '[]'::jsonb,
  orden int not null default 0,
  creada timestamptz not null default now()
);

alter table public.personas_estudio enable row level security;
drop policy if exists personas_estudio_ver on public.personas_estudio;
create policy personas_estudio_ver on public.personas_estudio for select to authenticated using (public.es_miembro());
drop policy if exists personas_estudio_editar on public.personas_estudio;
create policy personas_estudio_editar on public.personas_estudio for all to authenticated using (public.puede_editar()) with check (public.puede_editar());

grant all on public.personas_estudio to anon, authenticated, service_role;
notify pgrst, 'reload schema';

-- Para añadir una persona (cambia los datos):
-- insert into public.personas_estudio (nombre, nif, col, roles, orden)
-- values ('Nombre Apellido', '00000000-X', '0000 (COACV)', '["proyectista","director_obra"]', 1);
