// Configuración de la conexión con Supabase.
// Estos dos valores son públicos por diseño: la seguridad la ponen el inicio de sesión y las reglas RLS de la base.
// Se rellenan al crear el proyecto de Supabase (Project Settings > API).
window.NOS_CONFIG = {
  SUPABASE_URL: "https://TU-PROYECTO.supabase.co",
  SUPABASE_ANON_KEY: "TU-CLAVE-PUBLICA",
  // true cuando la función "redactar" esté desplegada con la clave de la API de Claude.
  IA_ACTIVA: false
};
