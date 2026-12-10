-- Actas de Visita de Obra · nos arquitectura
-- TIPOGRAFÍA DEL ESTUDIO (Stawix Sans Beam Body): almacén PRIVADO para los archivos de la fuente.
--
-- Por qué: la licencia web de la fuente no está confirmada y el repositorio/la web de GitHub son públicos,
-- así que los archivos de la fuente NO se suben a GitHub. La aplicación los descarga tras iniciar sesión.
--
-- Cómo ejecutarlo: Supabase > SQL Editor > New query > pegar todo > Run.
-- Es seguro: solo CREA el almacén "fuentes" y permite LEER a los usuarios con sesión iniciada.
-- Nadie puede subir ni borrar desde la aplicación (se suben a mano desde el panel). Se puede ejecutar más de una vez.

insert into storage.buckets (id, name, public, file_size_limit)
values ('fuentes', 'fuentes', false, 2097152)
on conflict (id) do nothing;

drop policy if exists fuentes_ver on storage.objects;
create policy fuentes_ver on storage.objects for select to authenticated using (bucket_id = 'fuentes');

-- DESPUÉS: Supabase > Storage > fuentes > Upload file. Subir estos 4 archivos con ESTOS nombres:
--   SANSBEAMBODY-LIGHT.ttf    -> stawix-light.ttf
--   SANSBEAMBODY-REGULAR.ttf  -> stawix-regular.ttf
--   SANSBEAMBODY-MEDIUM.ttf   -> stawix-medium.ttf
--   SANSBEAMBODY-BOLD.ttf     -> stawix-bold.ttf
-- (Renombrar los archivos en el ordenador antes de subirlos. Las demás variantes no hacen falta.)

-- Resultado esperado: 1 fila del almacén y 1 política.
select (select count(*) from storage.buckets where id = 'fuentes') as almacen,
       (select count(*) from pg_policies where schemaname = 'storage' and policyname = 'fuentes_ver') as politica;
