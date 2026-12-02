-- Actas de Visita de Obra · nos arquitectura
-- Esquema de Supabase: tablas, permisos (RLS) y almacenamiento.
-- Regla de acceso: solo los usuarios dados de alta en "miembros" ven y editan algo.
-- Las altas públicas deben estar DESACTIVADAS (Authentication > Sign In / Providers > "Allow new users to sign up" = off).
-- Se entra solo por invitación (Authentication > Users > Invite user).

create extension if not exists pgcrypto;

-- ---------- miembros del equipo ----------
create table if not exists public.miembros (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text,
  nombre text,
  rol text not null default 'miembro' check (rol in ('admin','miembro','lector')),
  creado timestamptz not null default now()
);

-- Cada usuario invitado entra automáticamente como miembro.
create or replace function public.alta_miembro()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.miembros (user_id, email, nombre)
  values (new.id, new.email, coalesce(new.raw_user_meta_data->>'nombre', split_part(new.email, '@', 1)))
  on conflict (user_id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.alta_miembro();

create or replace function public.es_miembro()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.miembros where user_id = auth.uid());
$$;

create or replace function public.puede_editar()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.miembros where user_id = auth.uid() and rol in ('admin','miembro'));
$$;

-- ---------- obras ----------
create table if not exists public.obras (
  id uuid primary key default gen_random_uuid(),
  nombre text not null,
  emplazamiento text default '',
  licencia text default '',
  promotor text default '',
  proyectista text default '',
  constructor_obra text default '',
  jefe_obra text default '',
  director_obra text default '',
  director_ejecucion text default '',
  coordinador_sys text default '',
  fases text[] not null default array['Cimentación','Estructura','Albañilería','Instalaciones','Acabados','Seguridad y Salud','Otros'],
  archivada_en timestamptz,
  autor_id uuid default auth.uid() references auth.users(id) on delete set null,
  creada timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- ---------- visitas ----------
create table if not exists public.visitas (
  id uuid primary key default gen_random_uuid(),
  obra_id uuid not null references public.obras(id) on delete cascade,
  fecha date not null default current_date,
  horario text default '',
  asistentes text default '',
  estado text default '',
  fase_activa text default '',
  redaccion jsonb not null default '{}'::jsonb,
  autor_id uuid default auth.uid() references auth.users(id) on delete set null,
  creada timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists visitas_obra_idx on public.visitas(obra_id, fecha desc);

-- ---------- apuntes ----------
-- fotos: [{ "path": "obra/visita/xxx.jpg" }]   audio: { "path": "...", "nombre": "...", "formato": "mp4|webm|mp4-opus" }
create table if not exists public.apuntes (
  id uuid primary key default gen_random_uuid(),
  visita_id uuid not null references public.visitas(id) on delete cascade,
  obra_id uuid not null references public.obras(id) on delete cascade,
  ts timestamptz not null default now(),
  fase text not null default 'Otros',
  nota text default '',
  fotos jsonb not null default '[]'::jsonb,
  audio jsonb,
  autor_id uuid default auth.uid() references auth.users(id) on delete set null
);
create index if not exists apuntes_visita_idx on public.apuntes(visita_id, ts);
create index if not exists apuntes_obra_idx on public.apuntes(obra_id);

-- updated_at automático y "tocar" la obra cuando cambian sus visitas o apuntes
create or replace function public.tocar_updated_at()
returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;

drop trigger if exists obras_upd on public.obras;
create trigger obras_upd before update on public.obras for each row execute function public.tocar_updated_at();
drop trigger if exists visitas_upd on public.visitas;
create trigger visitas_upd before update on public.visitas for each row execute function public.tocar_updated_at();

create or replace function public.tocar_obra()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.obras set updated_at = now() where id = coalesce(new.obra_id, old.obra_id);
  return null;
end $$;
drop trigger if exists visitas_tocan_obra on public.visitas;
create trigger visitas_tocan_obra after insert or update or delete on public.visitas for each row execute function public.tocar_obra();
drop trigger if exists apuntes_tocan_obra on public.apuntes;
create trigger apuntes_tocan_obra after insert or delete on public.apuntes for each row execute function public.tocar_obra();

-- ---------- RLS ----------
alter table public.miembros enable row level security;
alter table public.obras enable row level security;
alter table public.visitas enable row level security;
alter table public.apuntes enable row level security;

drop policy if exists miembros_ver on public.miembros;
create policy miembros_ver on public.miembros for select to authenticated using (public.es_miembro());
drop policy if exists miembros_nombre on public.miembros;
create policy miembros_nombre on public.miembros for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid() and rol = (select m.rol from public.miembros m where m.user_id = auth.uid()));

do $$
declare t text;
begin
  foreach t in array array['obras','visitas','apuntes'] loop
    execute format('drop policy if exists %1$s_ver on public.%1$s', t);
    execute format('create policy %1$s_ver on public.%1$s for select to authenticated using (public.es_miembro())', t);
    execute format('drop policy if exists %1$s_crear on public.%1$s', t);
    execute format('create policy %1$s_crear on public.%1$s for insert to authenticated with check (public.puede_editar())', t);
    execute format('drop policy if exists %1$s_editar on public.%1$s', t);
    execute format('create policy %1$s_editar on public.%1$s for update to authenticated using (public.puede_editar()) with check (public.puede_editar())', t);
    execute format('drop policy if exists %1$s_borrar on public.%1$s', t);
    execute format('create policy %1$s_borrar on public.%1$s for delete to authenticated using (public.puede_editar())', t);
  end loop;
end $$;

-- Eliminar obras: solo el administrador (igual que supabase/solo-admin-borra-obras.sql)
create or replace function public.es_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.miembros where user_id = auth.uid() and rol = 'admin');
$$;
drop policy if exists obras_borrar on public.obras;
create policy obras_borrar on public.obras for delete to authenticated using (public.es_admin());

-- ---------- almacenamiento de fotos y audios (privado) ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('adjuntos', 'adjuntos', false, 52428800,
        array['image/jpeg','audio/mp4','audio/webm','video/mp4','video/webm','audio/mpeg','audio/ogg','audio/wav','audio/aac'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists adjuntos_ver on storage.objects;
create policy adjuntos_ver on storage.objects for select to authenticated using (bucket_id = 'adjuntos' and public.es_miembro());
drop policy if exists adjuntos_subir on storage.objects;
create policy adjuntos_subir on storage.objects for insert to authenticated with check (bucket_id = 'adjuntos' and public.puede_editar());
drop policy if exists adjuntos_borrar on storage.objects;
create policy adjuntos_borrar on storage.objects for delete to authenticated using (bucket_id = 'adjuntos' and public.puede_editar());

-- ---------- tiempo real (los cambios de un compañero aparecen sin recargar) ----------
do $$
begin
  begin alter publication supabase_realtime add table public.obras; exception when others then null; end;
  begin alter publication supabase_realtime add table public.visitas; exception when others then null; end;
  begin alter publication supabase_realtime add table public.apuntes; exception when others then null; end;
end $$;


-- ---------- fase 2: personas de la obra y asistentes de cada visita (igual que supabase/fase2.sql) ----------
alter table public.obras add column if not exists personas jsonb not null default '[]'::jsonb;
alter table public.visitas add column if not exists asistentes_ids jsonb not null default '[]'::jsonb;
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'obras_personas_lista') then
    alter table public.obras add constraint obras_personas_lista check (jsonb_typeof(personas) = 'array');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'visitas_asistentes_lista') then
    alter table public.visitas add constraint visitas_asistentes_lista check (jsonb_typeof(asistentes_ids) = 'array');
  end if;
end $$;

-- ---------- personas habituales del estudio (igual que supabase/personas_estudio.sql; los datos se añaden aparte) ----------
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


-- ---------- permisos de acceso a la API (algunos proyectos nuevos no los dan por defecto) ----------
-- (Lo mismo que supabase/permisos.sql; necesario en proyectos creados desde finales de 2026.)
grant usage on schema public to anon, authenticated, service_role;
grant all on all tables in schema public to anon, authenticated, service_role;
grant all on all functions in schema public to anon, authenticated, service_role;
grant all on all sequences in schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
notify pgrst, 'reload schema';

-- ---------- usuarios creados antes de instalar este esquema: darlos de alta como miembros ----------
insert into public.miembros (user_id, email, nombre)
select id, email, split_part(email, '@', 1) from auth.users
on conflict (user_id) do nothing;

-- ---------- comprobación final (debe mostrar 4 tablas y los usuarios dados de alta) ----------
select
  (select count(*) from information_schema.tables where table_schema = 'public' and table_name in ('miembros','obras','visitas','apuntes')) as tablas,
  (select count(*) from storage.buckets where id = 'adjuntos') as almacen,
  (select string_agg(email || ' (' || rol || ')', ', ') from public.miembros) as miembros;
