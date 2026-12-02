-- Actas de Visita de Obra · nos arquitectura
-- OPCIONAL, PARA MÁS ADELANTE (de momento no hace falta ejecutarlo).
-- Si se ejecuta, en app.js hay que cambiar puedeBorrarObras por: S.me?.rol === "admin".
--
-- Solo el ADMINISTRADOR puede eliminar obras (los demás miembros siguen pudiendo crear y editar,
-- y borrar visitas y apuntes).
--
-- Cómo ejecutarlo: Supabase > SQL Editor > New query > pegar todo > cambiar el correo de la línea marcada > Run.
-- Es seguro repetirlo. No borra ni cambia ninguna obra.

-- ¿Quién es administrador?
create or replace function public.es_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.miembros where user_id = auth.uid() and rol = 'admin');
$$;
grant execute on function public.es_admin() to authenticated;

-- Borrar obras: solo el administrador.
drop policy if exists obras_borrar on public.obras;
create policy obras_borrar on public.obras for delete to authenticated using (public.es_admin());

-- >>> CAMBIA ESTE CORREO por el tuyo (el que usas para entrar en la aplicación) <<<
update public.miembros set rol = 'admin' where lower(email) = lower('TU_CORREO@ejemplo.com');

notify pgrst, 'reload schema';

-- Comprobación: tu correo debe salir con rol "admin".
select email, rol from public.miembros order by rol, email;
