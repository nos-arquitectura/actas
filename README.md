# Actas de Visita de Obra · nos arquitectura

Aplicación web instalable (PWA) para tomar apuntes en las visitas de obra y generar el acta en PDF.
Los datos, fotos y audios se guardan en Supabase; la web se publica gratis con GitHub Pages.

## Qué hace

- Obras con sus personas (nombre, NIF, nº de colegiado y papel: promotor, proyectista, constructor, jefe de obra, dirección facultativa, coordinador de SyS).
- En cada visita se marcan los asistentes de esa lista; cada asunto tiene descripción, deficiencia, subsanación y nota.
- Visitas con fecha, horario, asistentes y estado general.
- Apuntes por fase con texto, fotos (se convierten a JPEG, también HEIC de iPhone) y audio (grabado en la app o elegido del móvil).
- Dictado por voz (Chrome, Edge, Safari; no Firefox).
- Acta en PDF con fotos y firmas, y en Word (.docx) editable para completarla; copia de texto y CSV. Las fotos van justo debajo del apunte al que pertenecen.
- En "Revisar acta", las tipologías con fotos en varios apuntes se redactan apunte a apunte, y cada texto conserva sus fotos debajo.
- Anotaciones sobre las fotos (trazo, flecha, texto, colores): botón ✎ en cada foto al crear o editar un apunte. La foto original no se modifica; las anotaciones se guardan aparte y se dibujan encima en la app, el PDF y el Word. No necesita cambios en Supabase.
- Redactar con IA (opcional, ver abajo).
- Finalizar obra: descarga un ZIP con actas, fotos, audios y datos, y después permite borrarla.
- Importar obra desde ZIP: sirve para pasar obras del portal anterior (artefacto de Claude) o restaurar una archivada.
- Acceso solo con usuario y contraseña, por invitación. Los cambios de los compañeros aparecen en tiempo real.
- Sin cobertura: visitas, apuntes, fotos y audios se guardan en el móvil (IndexedDB) y se suben solos al volver la conexión. La app se puede abrir sin red con lo último visto en ese móvil. Un aviso arriba indica lo que queda por subir.
- El apunte a medias se guarda como borrador (al salir de la visita o si el móvil recarga la página).
- Copia de seguridad: ZIP con todas las obras (en "Mis obras"); se recupera con "Importar obra". Aviso en la app si pasa más de un mes desde la última copia en ese dispositivo.

## Puesta en marcha (una sola vez)

1. **Supabase**: crear el proyecto y ejecutar `supabase/schema.sql` (SQL Editor > New query > pegar > Run).
2. **Desactivar altas públicas**: Authentication > Sign In / Providers > desactivar "Allow new users to sign up".
3. **URLs de acceso**: Authentication > URL Configuration > *Site URL* = `https://nos-arquitectura.github.io/actas/` y añadir esa misma dirección en *Redirect URLs*.
4. **Conectar la web**: en `config.js`, poner la *Project URL* y la clave *anon / publishable* (Project Settings > API). Ambas son públicas por diseño; la seguridad la ponen el inicio de sesión y las reglas RLS.
5. **Primer usuario**: Authentication > Users > Invite user con tu correo. Al abrir el enlace del correo, eliges nombre y contraseña.
   Después, en SQL Editor: `update miembros set rol = 'admin' where email = 'tu@correo';`
6. **Compañeros**: invitarlos igual (Invite user). Roles: `miembro` (crea y edita, por defecto), `lector` (solo ve), `admin`.

## Instalar en el móvil

- iPhone (Safari): Compartir > Añadir a pantalla de inicio.
- Android (Chrome): menú ⋮ > Instalar aplicación.

## Redactar con IA (opcional, de pago por uso)

1. Crear una clave en console.anthropic.com.
2. Supabase > Edge Functions > Secrets: `ANTHROPIC_API_KEY` = la clave.
3. Desplegar `supabase/functions/redactar`.
4. En `config.js`, `IA_ACTIVA: true`.

## Límites del plan gratuito de Supabase

- 500 MB de base de datos y 1 GB de archivos (≈ 2.000 fotos de 500 KB). Usa "Finalizar obra" para liberar espacio.
- El proyecto se pausa tras 7 días sin uso; se reactiva desde el panel de Supabase.
- Sin copias de seguridad automáticas descargables: usar "Descargar copia de seguridad" una vez al mes (desde un ordenador) y guardarla fuera.

## Archivos

| Archivo | Para qué |
|---|---|
| `index.html`, `app.css`, `app.js` | La aplicación |
| `config.js` | Conexión con Supabase |
| `manifest.webmanifest`, `sw.js`, `icons/` | Instalación como app |
| `vendor/` | Librerías (Supabase, jsPDF, docx, JSZip, heic2any) |
| `supabase/schema.sql` | Tablas, permisos y almacenamiento |
| `supabase/fase2.sql` | Actualización: personas de la obra y asistentes (solo para proyectos creados antes; ya incluida en `schema.sql`) |
| `supabase/solo-admin-borra-obras.sql` | Opcional, para más adelante: solo el administrador puede eliminar obras (hay que poner el correo del administrador y cambiar `puedeBorrarObras` en `app.js`) |
| `supabase/functions/redactar/` | Función de IA |

## Tipografía del estudio (Stawix Sans Beam Body)
Su licencia web no está confirmada y este repositorio y su web son públicos, así que **los archivos de la fuente no están en el repositorio**.
La aplicación los descarga tras iniciar sesión desde un almacén privado de Supabase (`fuentes`, ver `supabase/fuentes.sql`), los guarda en la caché del dispositivo y los usa en pantalla y en el PDF. Si no cargan, usa Figtree.
En el Word la fuente no se incrusta: se nombra ("SansBeam Body") y Word la usa si está instalada en ese ordenador.
