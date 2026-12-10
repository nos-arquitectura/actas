/* Actas de Visita de Obra · nos arquitectura — versión web propia (Supabase). */
(function () {
"use strict";

const CFG = window.NOS_CONFIG || {};
const BUCKET = "adjuntos";
const DEFAULT_FASES = ["Cimentación", "Estructura", "Albañilería", "Instalaciones", "Acabados", "Seguridad y Salud", "Otros"];
const OBRA_FIELDS = [
  ["nombre", "Nombre de la obra", "Ej: MDA · Vivienda en Mérida"],
  ["emplazamiento", "Emplazamiento", "Dirección, localidad"],
  ["licencia", "Licencia de obra", "Nº de referencia"],
  ["promotor", "Promotor", "Nombre NIF: … (varios, separados por ;)"],
  ["proyectista", "Proyectista", "Nombre NIF: … COL: … (varios, con ;)"],
  ["constructor_obra", "Constructor", "Empresa constructora"],
  ["jefe_obra", "Jefe de obra", "Nombre NIF: …"],
  ["director_obra", "Director de la obra", "Nombre NIF: … COL: … (varios, con ;)"],
  ["director_ejecucion", "Director de la ejecución de la obra", "Nombre NIF: … COL: …"],
  ["coordinador_sys", "Coordinador de SyS en fase de ejecución", "Nombre NIF: … COL: …"]
];
// Nombres de campo del portal anterior (artefacto de Claude) → columnas nuevas, para importar sus ZIP.
const LEGACY_KEYS = { constructorObra: "constructor_obra", jefeObra: "jefe_obra", directorObra: "director_obra", directorEjecucion: "director_ejecucion", coordinadorSys: "coordinador_sys" };

// Si el enlace del correo (invitación o recuperar contraseña) trae tokens, hay que pedir una contraseña nueva.
const hashInicial = location.hash;
const authTipo = /type=(invite|recovery|signup|magiclink)/.exec(hashInicial)?.[1] || null;
const authError = /error_description=([^&]+)/.exec(hashInicial)?.[1] || null;

const S = {
  sb: null, session: null, me: null, readOnly: false, names: {},
  needPassword: authTipo === "invite" || authTipo === "recovery" ? authTipo : null,
  loaded: false, loadError: null,
  obras: new Map(), visitas: new Map(), apuntes: new Map(), apuntesLoaded: false,
  visitasDe: null, apuntesDe: null,
  urls: new Map(), urlsT: new Map(),
  salida: new Map(), pendArch: new Set(), descartados: new Set(), borradosLocal: new Set(),
  route: { view: "obras" },
  pendFotos: [], pendAudios: [],
  editing: null,
  dict: null, dictKey: null, dictState: "idle", dictOff: false,
  rec: null,
  visitaQueue: {}, visitaFlying: false, visitaT: null,
  archivadas: {}
};

if (location.hostname === "app.test") window.__S = S; // solo en las pruebas automáticas
/* ---------- utilidades ---------- */
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c => { const r = Math.random() * 16 | 0; return (c === "x" ? r : (r & 3 | 8)).toString(16); }));
const isoHoy = () => new Date().toLocaleDateString("sv");
const fmtFecha = (iso) => { if (!iso) return "Sin fecha"; const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso); return m ? `${m[3]}/${m[2]}/${m[1]}` : iso; };
const fmtFechaLarga = (iso) => { const d = new Date(iso + "T00:00:00"); return isNaN(d) ? fmtFecha(iso) : d.toLocaleDateString("es-ES", { weekday: "long", day: "numeric", month: "long", year: "numeric" }); };
const fmtHora = (ts) => new Date(ts).toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" });
const src = (f) => f?.localUrl || S.urls.get(f?.path) || "";
const tsNum = (t) => (typeof t === "number" ? t : Date.parse(t) || 0);

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  if (props) for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "text") el.textContent = v;
    else if (k === "value") el.value = v;
    else if (k === "dataset") Object.assign(el.dataset, v);
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (v === true) { el.setAttribute(k, ""); if (k in el) try { el[k] = true; } catch {} }
    else el.setAttribute(k, v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}

let toastT;
function toast(msg, err) {
  document.querySelector(".toast")?.remove();
  const t = h("div", { class: "toast" + (err ? " err" : ""), role: "status", text: msg });
  document.body.append(t);
  clearTimeout(toastT); toastT = setTimeout(() => t.remove(), 4200);
}

function armButton(btn, label, armedLabel, action) {
  let armed = false, t;
  btn.addEventListener("click", () => {
    if (armed) { clearTimeout(t); armed = false; btn.classList.remove("armed"); action(); return; } // la siguiente vez vuelve a pedir confirmación
    armed = true; btn.classList.add("armed"); btn.textContent = armedLabel;
    t = setTimeout(() => { armed = false; btn.classList.remove("armed"); btn.textContent = label; }, 4000);
  });
  return btn;
}

function loadScript(url, test) {
  if (test()) return Promise.resolve();
  loadScript.p ||= {};
  return loadScript.p[url] ||= new Promise((res, rej) => {
    const s = document.createElement("script"); s.src = url;
    s.onload = res; s.onerror = () => { delete loadScript.p[url]; rej(new Error("script")); };
    document.head.append(s);
  });
}

async function q(promise) {
  const { data, error } = await promise;
  if (error) throw error;
  return data;
}

// Si aún no se ha ejecutado supabase/fase2.sql, la base de datos no tiene las columnas nuevas:
// se guarda todo lo demás y se avisa una vez.
function sinColumnaNueva(e) { return (e?.code === "PGRST204" || e?.code === "42703") && /personas|asistentes_ids/.test(String(e?.message || "")); }
function avisarBD() {
  if (S.sinFase2) return;
  S.sinFase2 = true;
  toast("Falta un paso en la base de datos (supabase/fase2.sql): de momento no se guardan las personas ni los asistentes marcados.", true);
  renderAsistentes();
}
async function escribir(consulta, datos) {
  try { return await q(consulta(datos)); }
  catch (e) {
    if (!sinColumnaNueva(e)) throw e;
    avisarBD();
    const { personas, asistentes_ids, ...resto } = datos;
    return await q(consulta(resto));
  }
}

/* ---------- arranque y sesión ---------- */
async function init() {
  parseRoute(); prepararCola();
  if (!window.supabase || !CFG.SUPABASE_URL || /TU-PROYECTO/.test(CFG.SUPABASE_URL)) {
    document.getElementById("app").replaceChildren(topnav("Configuración"), h("div", { class: "banner err" }, "Falta conectar la aplicación con Supabase: rellena config.js con la URL y la clave pública del proyecto."));
    return;
  }
  S.sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
  setupDictation();
  S.sb.auth.onAuthStateChange((ev, session) => {
    if (ev === "PASSWORD_RECOVERY") S.needPassword = "recovery";
    const antes = S.session?.user?.id;
    S.session = session;
    if (ev === "SIGNED_OUT") { S.fuenteEstudio = null; document.documentElement.classList.remove("fuente-estudio"); caches.delete(FUENTE_CACHE).catch(() => {}); S.me = null; S.loaded = false; S.obras = new Map(); render(); }
    else if (session && session.user.id !== antes) setTimeout(arrancarDatos, 0);
  });
  const { data, error: errSesion } = await S.sb.auth.getSession();
  S.session = data.session;
  // Sin conexión y con la sesión caducada: se entra con la sesión guardada en el móvil (solo para trabajar sin red);
  // al volver la conexión se renueva.
  if (!S.session) { const u = sesionGuardada(); if (u && (!navigator.onLine || errSesion)) { S.session = { user: u }; S.sesionOffline = true; } }
  try { navigator.storage?.persist?.(); } catch {}
  if (/access_token|error_description/.test(location.hash)) history.replaceState(null, "", location.pathname + location.search);
  if (authError) toast(decodeURIComponent(authError.replace(/\+/g, " ")), true);
  if (S.session) await arrancarDatos(); else render();
}

function sesionGuardada() {
  try { const k = `sb-${new URL(CFG.SUPABASE_URL).hostname.split(".")[0]}-auth-token`; const t = JSON.parse(localStorage.getItem(k) || "null"); return t?.user?.id ? t.user : null; } catch { return null; }
}

let arrancando = false;
async function arrancarDatos() {
  if (arrancando || !S.session) return;
  arrancando = true;
  cargarFuenteEstudio(); // sin esperar: mientras tanto se ve Figtree
  await cargarLocal();
  try {
    if (S.sesionOffline) throw new TypeError("Failed to fetch (sin conexión)");
    const miembros = await q(S.sb.from("miembros").select("user_id,nombre,rol"));
    miembros.forEach(m => { S.names[m.user_id] = m.nombre || ""; });
    S.me = miembros.find(m => m.user_id === S.session.user.id) || null;
    if (!S.me) { S.loadError = "Tu usuario no está dado de alta en el equipo. Pide a quien administra la aplicación que te invite."; render(); return; }
    S.readOnly = S.me.rol === "lector";
    cacheGuardar({ me: S.me, names: S.names });
    await cargarObras();
    await cargarEstudio();
    S.loaded = true; S.loadError = null; S.sinRedInicio = false;
    suscribirCambios();
    enviarPendientes(); subidor();
    render();
  } catch (e) {
    console.error(e);
    // Sin conexión: se abre con lo último que se vio en este móvil, y se puede seguir trabajando
    const c = cacheLeer();
    if (esErrorRed(e) && c.me?.user_id === S.session.user.id && c.obras) {
      S.me = c.me; S.names = c.names || {}; S.readOnly = S.me.rol === "lector";
      S.obras = new Map(c.obras.map(o => [o.id, o])); S.estudio = c.estudio || [];
      S.loaded = true; S.loadError = null; S.sinRedInicio = true; S.sinRed = true;
      actualizarSync(); render();
    } else {
      const det = [e?.code, e?.message].filter(Boolean).join(" · ");
      S.loadError = "No se pudieron cargar las obras. Comprueba la conexión y vuelve a abrir la aplicación." + (det ? ` (Detalle: ${det})` : "");
      render();
    }
  } finally { arrancando = false; }
}
// Al volver la conexión: si se entró sin red, se renueva la sesión y se cargan los datos al día
async function alVolverRed() {
  if (alVolverRed.on) return;
  alVolverRed.on = true;
  try { await alVolverRed2(); } finally { alVolverRed.on = false; }
}
// Si se abrió sin conexión, se comprueba cada 30 s si ya hay (el aviso "online" del móvil no siempre llega)
setInterval(() => { if (S.sinRedInicio || S.sesionOffline) alVolverRed(); }, 30000);
async function alVolverRed2() {
  if (S.sinRedInicio || S.sesionOffline) {
    // ¿hay red de verdad? (petición mínima sin sesión)
    try { const r = await fetch(CFG.SUPABASE_URL + "/auth/v1/health", { headers: { apikey: CFG.SUPABASE_ANON_KEY }, cache: "no-store" }); if (!r.ok && r.status >= 500) return; } catch { return; }
  }
  S.sinRed = false;
  if (S.sesionOffline) {
    const { data } = await S.sb.auth.getSession().catch(() => ({ data: {} }));
    if (!data?.session) { actualizarSync(); return; }
    S.session = data.session; S.sesionOffline = false;
  }
  if (S.sinRedInicio) { S.loaded = false; await arrancarDatos(); }
  else { refrescar("obras"); refrescar("visitas"); refrescar("apuntes"); }
  flushVisita(); enviarPendientes(); subidor();
}

/* ---------- copia de lo último visto (para abrir la app sin conexión) ---------- */
const CACHE_KEY = "nos_cache";
function cacheLeer() { try { return JSON.parse(localStorage.getItem(CACHE_KEY) || "{}") || {}; } catch { return {}; } }
function cacheGuardar(cambios) {
  try { localStorage.setItem(CACHE_KEY, JSON.stringify({ ...cacheLeer(), ...cambios })); }
  catch { try { localStorage.setItem(CACHE_KEY, JSON.stringify({ me: S.me, names: S.names, ...cambios, apuntes: {} })); } catch {} }
}
function cacheEn(campo, id, rows, max = 40) {
  const c = cacheLeer(); const m = c[campo] || {};
  delete m[id]; m[id] = rows; // el último visto, al final
  const ks = Object.keys(m); ks.slice(0, Math.max(0, ks.length - max)).forEach(k => delete m[k]);
  cacheGuardar({ [campo]: m });
}

/* ---------- guardado en el móvil (para trabajar sin cobertura) ----------
   "archivos": fotos y audios aún sin subir { path, blob, type }.
   "salida": visitas y apuntes aún sin enviar { id, tabla, row, ver, insertado, borrar, creado }.
   Todo se guarda primero en el móvil y se sube solo, en orden, en cuanto hay conexión. */
let idbP;
function idb() {
  idbP ||= new Promise((res, rej) => {
    if (!window.indexedDB) { rej(new Error("sin indexedDB")); return; }
    const rq = indexedDB.open("nos-actas", 1);
    rq.onupgradeneeded = () => { const d = rq.result; d.createObjectStore("archivos", { keyPath: "path" }); d.createObjectStore("salida", { keyPath: "id" }); };
    rq.onsuccess = () => res(rq.result); rq.onerror = () => rej(rq.error);
  });
  return idbP;
}
async function idbOp(store, modo, fn) {
  const d = await idb();
  return new Promise((res, rej) => {
    const tx = d.transaction(store, modo), rq = fn(tx.objectStore(store));
    tx.oncomplete = () => res(rq?.result); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error);
  });
}
const idbGet = (st, k) => idbOp(st, "readonly", o => o.get(k));
const idbPut = (st, v) => idbOp(st, "readwrite", o => o.put(v));
const idbDel = (st, k) => idbOp(st, "readwrite", o => o.delete(k));
async function cargarLocal() {
  if (S.localCargado) return;
  S.localCargado = true;
  try {
    (await idbOp("salida", "readonly", o => o.getAll())).forEach(r => S.salida.set(r.id, r));
    (await idbOp("archivos", "readonly", o => o.getAllKeys())).forEach(k => S.pendArch.add(k));
  } catch {}
  actualizarSync();
}
const esErrorRed = (e) => !navigator.onLine || e instanceof TypeError || /fetch|network|load failed|timed? ?out|offline|conexi/i.test(String(e?.message || e || ""));

// Foto o audio nuevo: se guarda en el móvil y se sube en segundo plano. Si este navegador no deja guardar, se sube directamente.
async function guardarArchivoLocal(blob, type, ext, obraId = S.route.obraId, visitaId = S.route.visitaId) {
  const path = `${obraId}/${visitaId}/${uuid()}.${ext}`;
  try { await idbPut("archivos", { path, blob, type, creado: Date.now() }); }
  catch { return await subir(blob, type, ext, obraId, visitaId); }
  S.pendArch.add(path); actualizarSync(); setTimeout(subidor, 50);
  return { path, localUrl: URL.createObjectURL(blob) };
}
// Foto o audio que ya no se usa: se quita del móvil y del servidor (y si se estaba subiendo, se borra al terminar)
function descartarArchivo(f) {
  const p = f?.path; if (!p) return;
  S.descartados.add(p);
  if (S.pendArch.has(p)) { S.pendArch.delete(p); idbDel("archivos", p).catch(() => {}); actualizarSync(); }
  borrarAsset({ path: p });
}
// Alta o cambio de una visita o un apunte: a la cola del móvil y, si hay red, al momento
async function ponerSalida(tabla, row, extra = {}) {
  const prev = S.salida.get(row.id);
  const rec = { id: row.id, tabla, creado: prev?.creado || Date.now(), insertado: prev ? prev.insertado : !!extra.insertado,
    ver: (prev?.ver || 0) + 1, row: prev ? { ...prev.row, ...row } : row, borrar: [...(prev?.borrar || []), ...(extra.borrar || [])] };
  S.salida.set(rec.id, rec);
  try { await idbPut("salida", rec); } catch {}
  actualizarSync(); setTimeout(subidor, 50);
}
async function quitarSalida(id) {
  if (!S.salida.has(id)) return;
  S.salida.delete(id); S.borradosLocal.add(id);
  try { await idbDel("salida", id); } catch {}
  actualizarSync();
}
// ¿Esta visita o apunte existe solo en el móvil (aún no ha llegado al servidor)?
const soloLocal = (id) => { const r = S.salida.get(id); return !!r && !r.insertado; };

let subiendo = false, subidorT;
async function subidor() {
  clearTimeout(subidorT);
  if (subiendo || !S.session || S.sesionOffline || !S.sb) return;
  subiendo = true; let sinRed = false, quedan = false, otraVuelta = false;
  try {
    // 1. Visitas y apuntes (el texto primero), en el orden en que se crearon
    for (const rec of [...S.salida.values()].sort((a, b) => a.creado - b.creado)) {
      try {
        let insertado = rec.insertado;
        if (!insertado) {
          try { await escribir(d => S.sb.from(rec.tabla).insert(d), rec.row); insertado = true; }
          catch (e) { if (e?.code !== "23505") throw e; } // ya estaba (se envió y se cortó la respuesta): se actualiza
        }
        if (!insertado || rec.insertado) { const { id, ...cambios } = rec.row; await escribir(d => S.sb.from(rec.tabla).update(d).eq("id", id), cambios); }
        // Se borró en el móvil mientras se enviaba: se borra también en el servidor
        if (S.borradosLocal.has(rec.id)) { await q(S.sb.from(rec.tabla).delete().eq("id", rec.id)); continue; }
        (rec.borrar || []).forEach(p => descartarArchivo({ path: p }));
        // Si no ha cambiado mientras se enviaba, sale de la cola; si ha cambiado, queda para enviar el cambio
        const cur = await idbGet("salida", rec.id).catch(() => null);
        const mem = S.salida.get(rec.id);
        if ((mem || cur) && ((mem?.ver ?? cur?.ver) !== rec.ver)) {
          const nuevo = { ...(mem || cur), insertado: true, borrar: [] };
          S.salida.set(rec.id, nuevo); await idbPut("salida", nuevo).catch(() => {}); otraVuelta = true;
        } else if (mem || cur) { S.salida.delete(rec.id); await idbDel("salida", rec.id).catch(() => {}); }
      } catch (e) {
        if (esErrorRed(e)) { sinRed = true; break; }
        console.error("No se pudo enviar", rec.tabla, rec.id, e); quedan = true; // se reintentará
      }
    }
    // 2. Fotos y audios
    if (!sinRed) for (const path of [...S.pendArch]) {
      const a = await idbGet("archivos", path).catch(() => null);
      if (!a) { S.pendArch.delete(path); continue; }
      const { error } = await S.sb.storage.from(BUCKET).upload(path, a.blob, { contentType: a.type, upsert: false });
      if (error && !/exist|duplicate/i.test(error.message || "")) {
        if (esErrorRed(error)) { sinRed = true; break; }
        console.error("No se pudo subir", path, error); quedan = true; continue;
      }
      await idbDel("archivos", path).catch(() => {}); S.pendArch.delete(path);
      if (S.descartados.has(path)) borrarAsset({ path });
    }
  } finally {
    subiendo = false; S.sinRed = sinRed;
    actualizarSync();
    if (!sinRed && S.route.view === "visita" && document.getElementById("entries")) renderApuntes(); // quitar la marca "sin subir"
    if (S.salida.size || S.pendArch.size) subidorT = setTimeout(subidor, sinRed || quedan ? 20000 : otraVuelta ? 300 : 3000);
  }
}
// Aviso arriba con lo que está guardado en el móvil pendiente de subir
function actualizarSync() {
  const app = document.getElementById("app"); if (!app) return;
  let bar = document.getElementById("syncBar");
  if (!bar) { bar = h("div", { id: "syncBar", class: "syncbar", role: "status" }); app.before(bar); }
  const na = [...S.salida.values()].length, nf = S.pendArch.size;
  if (!na && !nf) { bar.hidden = true; return; }
  const que = [na && `${na} cambio${na === 1 ? "" : "s"} de apuntes o visitas`, nf && `${nf} foto${nf === 1 ? "" : "s"} o audio${nf === 1 ? "" : "s"}`].filter(Boolean).join(" y ");
  bar.hidden = false;
  bar.classList.toggle("off", !!(S.sinRed || S.sesionOffline));
  bar.textContent = S.sinRed || S.sesionOffline
    ? `Sin conexión. Guardado en este móvil: ${que}. Se subirá solo al volver la cobertura; no borres los datos del navegador.`
    : `Subiendo ${que}…`;
}

/* ---------- datos ---------- */
async function cargarObras() {
  const rows = await q(S.sb.from("obras").select("*, visitas(fecha)").order("updated_at", { ascending: false }).limit(500));
  S.obras = new Map(rows.map(o => {
    const fechas = (o.visitas || []).map(v => v.fecha).sort();
    const { visitas, ...rest } = o;
    return [o.id, { ...rest, nVisitas: fechas.length, ultimaVisita: fechas[fechas.length - 1] || "" }];
  }));
  cacheGuardar({ obras: [...S.obras.values()] });
}
// Lo que solo está en el móvil (o tiene cambios sin enviar) se superpone a lo que llega del servidor
function conLocal(tabla, rows, campo, id) {
  const m = new Map(rows.map(r => [r.id, r]));
  for (const rec of S.salida.values()) if (rec.tabla === tabla && (m.has(rec.id) || (!rec.insertado && rec.row[campo] === id))) m.set(rec.id, { ...(m.get(rec.id) || {}), ...rec.row });
  for (const k of S.borradosLocal) m.delete(k);
  return [...m.values()];
}
// Personas habituales del estudio (proyectistas…), guardadas en la base de datos para no publicar sus datos.
// Si la tabla aún no existe (supabase/personas_estudio.sql sin ejecutar), simplemente no hay sugerencias.
async function cargarEstudio() {
  try { S.estudio = (await q(S.sb.from("personas_estudio").select("*").order("orden", { ascending: true }))) || []; }
  catch { S.estudio = []; }
  cacheGuardar({ estudio: S.estudio });
}
async function cargarVisitas(obraId) {
  let rows;
  try {
    rows = (await q(S.sb.from("visitas").select("*, apuntes(count)").eq("obra_id", obraId).order("fecha", { ascending: false }).limit(500)))
      .map(v => { const { apuntes, ...resto } = v; return { ...resto, nApuntes: apuntes?.[0]?.count || 0 }; });
    cacheEn("visitas", obraId, rows);
  } catch (e) { if (!esErrorRed(e)) throw e; rows = cacheLeer().visitas?.[obraId] || []; S.sinRed = true; actualizarSync(); } // sin red: lo último visto
  if (S.visitasDe !== obraId) return;
  rows = conLocal("visitas", rows, "obra_id", obraId).map(v => ({ ...v, nApuntes: v.nApuntes ?? 0 }));
  // apuntes aún sin subir de cada visita
  for (const rec of S.salida.values()) if (rec.tabla === "apuntes" && !rec.insertado) { const v = rows.find(x => x.id === rec.row.visita_id); if (v) v.nApuntes++; }
  S.visitas = new Map(rows.map(v => [v.id, v]));
}
async function cargarApuntes(visitaId) {
  let rows;
  try {
    rows = await q(S.sb.from("apuntes").select("*").eq("visita_id", visitaId).order("ts", { ascending: true }).limit(1000));
    cacheEn("apuntes", visitaId, rows);
  } catch (e) { if (!esErrorRed(e)) throw e; rows = cacheLeer().apuntes?.[visitaId] || []; S.sinRed = true; actualizarSync(); }
  rows = conLocal("apuntes", rows, "visita_id", visitaId);
  await firmar(rows.flatMap(a => [...(a.fotos || []), ...audiosDe(a)]));
  if (S.apuntesDe !== visitaId) return;
  S.apuntes = new Map(rows.map(a => [a.id, a]));
  S.apuntesLoaded = true;
}

// Las fotos y audios son privados: se piden enlaces firmados válidos una hora.
// Cada enlace guarda cuándo se pidió y se renueva pasados 45 minutos (también si la app ha estado en segundo plano).
const FIRMA_VIDA = 45 * 60 * 1000;
const firmaVieja = (p) => !S.urls.has(p) || Date.now() - (S.urlsT.get(p) || 0) > FIRMA_VIDA;
async function firmar(files) {
  let paths = [...new Set(files.map(f => f?.path).filter(p => p && firmaVieja(p)))];
  for (const p of paths.filter(x => S.pendArch.has(x))) {
    const a = await idbGet("archivos", p).catch(() => null);
    if (a) { S.urls.set(p, URL.createObjectURL(a.blob)); S.urlsT.set(p, Infinity); }
  }
  paths = paths.filter(p => firmaVieja(p));
  for (let i = 0; i < paths.length; i += 100) {
    const lote = paths.slice(i, i + 100);
    try {
      const data = await q(S.sb.storage.from(BUCKET).createSignedUrls(lote, 3600));
      const t = Date.now();
      data.forEach(d => { if (d.signedUrl) { S.urls.set(d.path, d.signedUrl); S.urlsT.set(d.path, t); } });
    } catch {}
  }
}
// Archivo recién subido: se muestra desde el propio móvil (no caduca)
function urlLocal(f) { if (f?.path && f.localUrl) { S.urls.set(f.path, f.localUrl); S.urlsT.set(f.path, Infinity); } }

// Cambios de los compañeros en tiempo real (y respaldo cada vez que la app vuelve a primer plano).
let refrescoT = {};
function refrescar(tabla) {
  clearTimeout(refrescoT[tabla]);
  refrescoT[tabla] = setTimeout(async () => {
    try {
      if (tabla === "obras") { await cargarObras(); onData("obras"); }
      if (tabla === "visitas" && S.visitasDe) { await cargarVisitas(S.visitasDe); onData("visitas"); }
      if (tabla === "apuntes" && S.apuntesDe) { await cargarApuntes(S.apuntesDe); onData("apuntes"); }
    } catch {}
  }, 400);
}
function suscribirCambios() {
  if (S.canal) return;
  S.canal = S.sb.channel("cambios-actas")
    .on("postgres_changes", { event: "*", schema: "public", table: "obras" }, () => refrescar("obras"))
    .on("postgres_changes", { event: "*", schema: "public", table: "visitas" }, () => { refrescar("visitas"); refrescar("obras"); })
    .on("postgres_changes", { event: "*", schema: "public", table: "apuntes" }, () => { refrescar("apuntes"); refrescar("visitas"); })
    .subscribe();
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden) { flushVisita(); return; }
  if (S.loaded) { refrescar("obras"); refrescar("visitas"); refrescar("apuntes"); flushVisita(); enviarPendientes(); subidor(); }
});

/* ---------- rutas ---------- */
function parseRoute() {
  const hsh = location.hash.slice(1);
  const ID = "([0-9a-f-]{36})";
  let m;
  if (hsh === "nueva-obra") S.route = { view: "obraForm" };
  else if (hsh === "importar") S.route = { view: "importar" };
  else if ((m = new RegExp(`^obra-${ID}-editar$`).exec(hsh))) S.route = { view: "obraForm", obraId: m[1] };
  else if ((m = new RegExp(`^obra-${ID}$`).exec(hsh))) S.route = { view: "obraDetail", obraId: m[1] };
  else if ((m = new RegExp(`^visita-${ID}-${ID}$`).exec(hsh))) S.route = { view: "visita", obraId: m[1], visitaId: m[2] };
  else S.route = { view: "obras" };
}
function go(hash) { if (location.hash.slice(1) === hash) { parseRoute(); render(); } else location.hash = hash; }
window.addEventListener("hashchange", () => {
  if (/access_token|error_description/.test(location.hash)) return;
  flushVisita();
  pararDictado();
  pararGrabacion(true);
  // El apunte a medias (texto, fotos y audios ya subidos) queda como borrador para cuando se vuelva a la visita
  guardarBorrador(); S.pendFotos = []; S.pendAudios = []; S.borradorId = null;
  if (S.edCtx) { S.edCtx.cerrado = true; discardPending(S.edCtx); S.edCtx = null; }
  S.editing = null;
  parseRoute(); prepararCola(); render(); window.scrollTo(0, 0);
});

function discardPending(ctx) {
  ctx.pendFotos.forEach(descartarArchivo);
  ctx.pendAudios.forEach(descartarArchivo);
  ctx.pendFotos = []; ctx.pendAudios = [];
}

/* Borrador del apunte nuevo: se guarda en el móvil mientras se escribe, para no perderlo al salir de la visita
   o si el móvil recarga la página (pasa en algunos Android al abrir la cámara). */
const BORR_KEY = (id) => "nos_borrador_" + id;
function borradorLeer(id) { try { return JSON.parse(localStorage.getItem(BORR_KEY(id)) || "null"); } catch { return null; } }
function borrarBorrador(id) { try { localStorage.removeItem(BORR_KEY(id)); } catch {} }
function guardarBorrador() {
  const id = S.borradorId, nota = document.getElementById("notaInput");
  if (!id || !nota) return;
  const b = { texto: nota.value, extras: extrasNuevo?.valores() || {},
    fotos: S.pendFotos.filter(f => f.path).map(conNotas),
    audios: S.pendAudios.filter(au => au.path).map(audioParaGuardar) };
  const vacio = !b.texto.trim() && !Object.values(b.extras).some(t => String(t).trim()) && !b.fotos.length && !b.audios.length;
  try { if (vacio) borrarBorrador(id); else localStorage.setItem(BORR_KEY(id), JSON.stringify(b)); } catch {}
}
// Al entrar en una visita: se recuperan las fotos y audios del borrador (el texto lo pone viewVisita)
function recuperarBorrador(visitaId) {
  if (S.borradorId === visitaId) return borradorLeer(visitaId);
  S.borradorId = visitaId;
  const b = borradorLeer(visitaId);
  S.pendFotos = (b?.fotos || []).filter(f => f?.path).map(f => ({ path: f.path, ...(notasDe(f).length ? { notas: notasDe(f) } : {}) }));
  S.pendAudios = (b?.audios || []).filter(au => au?.path).map(au => ({ ...au }));
  if (S.pendFotos.length || S.pendAudios.length) firmar([...S.pendFotos, ...S.pendAudios]).then(() => renderPending());
  if (b) setTimeout(() => toast("Se ha recuperado el apunte que estabas preparando."), 300);
  return b;
}

function subscribeFor(route) {
  const vKey = route.obraId && (route.view === "obraDetail" || route.view === "visita") ? route.obraId : null;
  if (vKey !== S.visitasDe) {
    S.visitasDe = vKey; S.visitas = new Map(); S.visitasLoaded = false;
    if (vKey) cargarVisitas(vKey).then(() => { S.visitasLoaded = true; onData("visitas"); }).catch(() => toast("No se pudieron cargar las visitas.", true));
  }
  const aKey = route.view === "visita" ? route.visitaId : null;
  if (aKey !== S.apuntesDe) {
    S.apuntesDe = aKey; S.apuntes = new Map(); S.apuntesLoaded = false;
    if (aKey) cargarApuntes(aKey).then(() => onData("apuntes")).catch(() => toast("No se pudieron cargar los apuntes.", true));
  }
}

function onData(kind) {
  const v = S.route.view;
  if (v === "obras") return render();
  if (v === "obraForm" || v === "importar") return;
  if (v === "obraDetail") return render();
  if (v === "visita") {
    if (!document.getElementById("visitaView")) return render();
    if (kind === "apuntes") return renderApuntes();
    if (kind === "visitas") return syncVisitaFields();
    if (kind === "obras") { renderAsistentes(); return renderFases(); }
  }
}

/* ---------- render ---------- */
function render() {
  const app = document.getElementById("app");
  let nodes;
  if (S.needPassword && S.session) nodes = viewNuevaClave();
  else if (!S.session) nodes = viewLogin();
  else if (S.loadError) nodes = [topnav("Obras", null, salirBtn()), h("div", { class: "banner err" }, S.loadError)];
  else if (!S.loaded) nodes = [topnav("Obras"), h("p", { class: "empty" }, "Cargando obras…")];
  else {
    subscribeFor(S.route);
    const r = S.route;
    if (r.view === "obraForm") nodes = viewObraForm(r.obraId);
    else if (r.view === "obraDetail") nodes = viewObraDetail(r.obraId);
    else if (r.view === "visita") nodes = viewVisita(r.obraId, r.visitaId);
    else if (r.view === "importar") nodes = viewImportar();
    else nodes = viewObras();
  }
  app.replaceChildren(...nodes);
  if (S.route.view === "visita" && document.getElementById("visitaView")) { nuevosExtras(borradorLeer(S.route.visitaId)?.extras); renderApuntes(); renderFases(); renderAsistentes(); renderPending(); }
  syncMics();
}

function topnav(title, backHash, right) {
  return h("div", { class: "topnav" },
    backHash != null ? h("button", { class: "back", onclick: () => go(backHash) }, "← Volver") : h("span"),
    h("h1", { text: title }),
    h("span", { class: "st", id: "saveState" }, right || ""));
}
function salirBtn() {
  const b = h("button", null, "Salir");
  b.addEventListener("click", () => {
    if ((S.salida.size || S.pendArch.size) && !b.dataset.ok) { b.dataset.ok = "1"; b.textContent = "¿Salir?"; toast("Hay cosas sin subir en este móvil. No se pierden: se subirán al volver a entrar. Pulsa otra vez para salir.", true); return; }
    S.sb.auth.signOut();
  });
  return b;
}
function setSaveState(txt, err) {
  const el = document.getElementById("saveState");
  if (el) { el.textContent = txt; el.classList.toggle("err", !!err); }
}

/* ---------- tema claro / oscuro (claro por defecto; se recuerda en este dispositivo) ---------- */
function temaActual() { return document.documentElement.getAttribute("data-theme") === "dark" ? "dark" : "light"; }
function aplicarTema(t) {
  if (t === "dark") document.documentElement.setAttribute("data-theme", "dark"); else document.documentElement.removeAttribute("data-theme");
  try { localStorage.setItem("nos_tema", t); } catch {}
  const m = document.querySelector('meta[name="color-scheme"]'); if (m) m.content = t;
  const tc = document.querySelector('meta[name="theme-color"]'); if (tc) tc.content = t === "dark" ? "#131313" : "#ffffff";
}
function temaBtn() {
  const oscuro = temaActual() === "dark";
  return h("button", { class: "btn-link", style: "padding:0;font-size:inherit;text-decoration:underline", onclick: (e) => { aplicarTema(temaActual() === "dark" ? "light" : "dark"); e.currentTarget.textContent = temaActual() === "dark" ? "Tema claro" : "Tema oscuro"; } }, oscuro ? "Tema claro" : "Tema oscuro");
}

/* ---------- vista: inicio de sesión ---------- */
function viewLogin() {
  const email = h("input", { type: "email", id: "l_email", autocomplete: "username", inputmode: "email", placeholder: "nombre@estudio.com" });
  const pass = h("input", { type: "password", id: "l_pass", autocomplete: "current-password" });
  const msg = h("div", { class: "hint", role: "status" });
  const entrar = h("button", { class: "btn btn-primary btn-block", type: "submit" }, "Entrar");
  const form = h("form", { class: "card login" },
    h("label", { class: "lbl", for: "l_email" }, "Correo"), email,
    h("label", { class: "lbl", for: "l_pass" }, "Contraseña"), pass,
    entrar, msg,
    h("button", { type: "button", class: "btn-link", style: "margin-top:10px", onclick: async () => {
      const e = email.value.trim();
      if (!e) { msg.textContent = "Escribe tu correo y vuelve a pulsar."; email.focus(); return; }
      try { await q(S.sb.auth.resetPasswordForEmail(e, { redirectTo: location.origin + location.pathname })); msg.textContent = "Te hemos enviado un correo para crear una contraseña nueva."; }
      catch { msg.textContent = "No se pudo enviar el correo. Inténtalo en unos minutos."; }
    } }, "He olvidado mi contraseña"));
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    entrar.disabled = true; msg.textContent = "";
    try { await q(S.sb.auth.signInWithPassword({ email: email.value.trim(), password: pass.value })); }
    catch (e) { msg.textContent = /invalid/i.test(e?.message || "") ? "Correo o contraseña incorrectos." : "No se pudo entrar. Comprueba la conexión."; entrar.disabled = false; }
  });
  return [topnav("Actas de visita de obra"), form, h("p", { class: "foot" }, "Acceso solo para el equipo. Si no tienes cuenta, pide una invitación. · ", temaBtn())];
}

function viewNuevaClave() {
  const invite = S.needPassword === "invite";
  const nombre = h("input", { type: "text", id: "n_nombre", placeholder: "Cómo te verán tus compañeros", value: S.names[S.session.user.id] || "" });
  const p1 = h("input", { type: "password", id: "n_p1", autocomplete: "new-password" });
  const p2 = h("input", { type: "password", id: "n_p2", autocomplete: "new-password" });
  const msg = h("div", { class: "hint", role: "status" });
  const ok = h("button", { class: "btn btn-primary btn-block", type: "submit" }, "Guardar contraseña");
  const form = h("form", { class: "card login" },
    h("p", { style: "margin:0 0 4px" }, invite ? "Bienvenido. Elige tu nombre y una contraseña para entrar desde cualquier dispositivo." : "Escribe tu contraseña nueva."),
    invite ? [h("label", { class: "lbl", for: "n_nombre" }, "Tu nombre"), nombre] : null,
    h("label", { class: "lbl", for: "n_p1" }, "Contraseña (mínimo 8 caracteres)"), p1,
    h("label", { class: "lbl", for: "n_p2" }, "Repite la contraseña"), p2, ok, msg);
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    if (p1.value.length < 8) { msg.textContent = "La contraseña debe tener al menos 8 caracteres."; return; }
    if (p1.value !== p2.value) { msg.textContent = "Las contraseñas no coinciden."; return; }
    ok.disabled = true;
    try {
      await q(S.sb.auth.updateUser({ password: p1.value, data: invite && nombre.value.trim() ? { nombre: nombre.value.trim() } : undefined }));
      if (invite && nombre.value.trim()) await S.sb.from("miembros").update({ nombre: nombre.value.trim() }).eq("user_id", S.session.user.id);
      S.needPassword = null; toast("Contraseña guardada");
      await arrancarDatos(); render();
    } catch (e) { ok.disabled = false; msg.textContent = /different|same/i.test(e?.message || "") ? "Usa una contraseña distinta de la anterior." : "No se pudo guardar. Prueba con otra contraseña más larga."; }
  });
  const cancelar = S.needPassword === "cambio" ? h("button", { type: "button", class: "btn btn-secondary btn-block", style: "margin-top:10px", onclick: () => { S.needPassword = null; render(); } }, "Cancelar") : null;
  if (cancelar) form.append(cancelar);
  return [topnav(invite ? "Activa tu cuenta" : "Contraseña nueva"), form];
}

/* ---------- vista: obras ---------- */
function viewObras() {
  const out = [topnav("Mis obras", null, salirBtn())];
  if (S.readOnly) out.push(h("div", { class: "banner" }, "Tienes acceso de solo lectura. Para crear o editar, pide permiso a quien administra la aplicación."));
  const aviso = avisoCopia(); if (aviso) { aviso.classList.add("copia"); out.push(aviso); }
  const obras = [...S.obras.values()].sort((a, b) => tsNum(b.updated_at) - tsNum(a.updated_at));
  if (!obras.length) out.push(h("div", { class: "empty" }, "Todavía no hay ninguna obra.", h("br"), S.readOnly ? "" : "Pulsa “+” para crear la primera, o importa una desde el portal anterior."));
  obras.forEach(o => out.push(h("a", { class: "obra-card", href: "#obra-" + o.id },
    h("div", { class: "name", text: o.nombre || "Sin nombre" }),
    o.emplazamiento ? h("div", { class: "meta", text: o.emplazamiento }) : null,
    h("div", { class: "count" }, `${o.nVisitas || 0} visita${o.nVisitas === 1 ? "" : "s"}${o.ultimaVisita ? " · última " + fmtFecha(o.ultimaVisita) : ""}`))));
  if (!S.readOnly) {
    out.push(h("button", { class: "btn btn-secondary btn-block", style: "margin-top:20px", onclick: () => go("importar") }, "Importar obra desde el portal anterior (ZIP)"));
    out.push(h("button", { class: "fab", "aria-label": "Nueva obra", onclick: () => go("nueva-obra") }, "+"));
    if (S.obras.size) { const c = copiaCard(); c.id = "copiaCard"; out.push(c); }
  }
  out.push(h("p", { class: "foot" }, S.me?.nombre ? `Has entrado como ${S.me.nombre} · ` : "",
    h("button", { class: "btn-link", style: "padding:0;font-size:inherit;text-decoration:underline", onclick: () => { S.needPassword = "cambio"; render(); } }, "Cambiar contraseña"),
    " · ", temaBtn()));
  return out;
}

/* ---------- vista: formulario de obra ---------- */
function viewObraForm(obraId) {
  const o = obraId ? S.obras.get(obraId) : null;
  if (obraId && !o) return [topnav("Obra", ""), h("p", { class: "empty" }, "Esta obra no existe o se ha eliminado.")];
  const v = o || {};
  const inputs = {};
  const field = ([k, label, ph]) => { inputs[k] = h("input", { type: "text", id: "f_" + k, value: v[k] || "", placeholder: ph, disabled: S.readOnly }); return [h("label", { class: "lbl", for: "f_" + k }, label), inputs[k]]; };
  const out = [topnav(o ? "Editar obra" : "Nueva obra", o ? "obra-" + o.id : "")];
  // Personas de la obra (en obras antiguas salen de los textos de cada rol)
  const lista = personasDe(v).map(p => ({ ...p, roles: [...(p.roles || [])] }));
  const box = h("div", { id: "personasBox" });
  const personaEl = (p) => {
    const inp = (campo, ph, label) => { const el = h("input", { type: "text", value: p[campo] || "", placeholder: ph, disabled: S.readOnly, "aria-label": label }); el.addEventListener("input", () => { p[campo] = el.value; }); return el; };
    return h("div", { class: "persona" },
      inp("nombre", "Nombre y apellidos (o empresa)", "Nombre"),
      h("div", { class: "row" }, inp("nif", "NIF", "NIF"), inp("col", "Nº colegiado (ej. 1234 COACV)", "Número de colegiado")),
      h("div", { class: "chips roles", role: "group", "aria-label": "Papel en la obra" }, ROLES.map(([, k]) => h("button", { type: "button", class: "chip", "aria-pressed": String(p.roles.includes(k)), disabled: S.readOnly, onclick: (e) => {
        const on = !p.roles.includes(k);
        p.roles = on ? [...p.roles, k] : p.roles.filter(x => x !== k);
        e.currentTarget.setAttribute("aria-pressed", String(on));
      } }, ROL_CORTO[k]))),
      S.readOnly ? null : h("button", { type: "button", class: "btn-link quitar", onclick: () => { lista.splice(lista.indexOf(p), 1); pintar(); } }, "Quitar persona"));
  };
  const estudioBox = h("div", { class: "chips estudio" });
  const pintarEstudio = () => {
    const libres = (S.estudio || []).filter(e => e.nombre && !lista.some(p => sinAcentos(p.nombre).trim() === sinAcentos(e.nombre).trim()));
    estudioBox.replaceChildren(...(libres.length && !S.readOnly ? [h("span", { class: "hint", style: "margin:0;align-self:center" }, "Del estudio:"), ...libres.map(e => h("button", { type: "button", class: "chip add", onclick: () => {
      lista.push({ id: uuid(), nombre: e.nombre || "", nif: e.nif || "", col: e.col || "", roles: Array.isArray(e.roles) ? e.roles.filter(k => ROLES.some(([, r]) => r === k)) : [] });
      pintar();
    } }, "+ " + e.nombre))] : []));
  };
  const pintar = () => { box.replaceChildren(...(lista.length ? lista.map(personaEl) : [h("p", { class: "hint", style: "margin:0" }, "Aún no hay personas.")])); pintarEstudio(); };
  pintar();
  out.push(h("div", { class: "card" },
    h("h2", { class: "section" }, "Datos de la obra"), OBRA_FIELDS.slice(0, 3).map(field),
    h("h2", { class: "section" }, "Personas de la obra"),
    h("p", { class: "hint", style: "margin-top:0" }, "Promotor, proyectista, constructor, dirección facultativa… con su NIF y nº de colegiado. Marca su papel (puede tener varios). En cada visita solo tendrás que marcar quién asiste."),
    box,
    estudioBox,
    S.readOnly ? null : h("button", { type: "button", class: "btn btn-secondary btn-sm", style: "margin-top:10px", onclick: () => {
      lista.push({ id: uuid(), nombre: "", nif: "", col: "", roles: [] }); pintar(); box.lastElementChild?.querySelector("input")?.focus();
    } }, "+ Añadir persona")));
  if (S.readOnly) return out;
  const guardar = h("button", { class: "btn btn-primary btn-block", style: "margin-top:14px", onclick: async () => {
    const data = {}; OBRA_FIELDS.slice(0, 3).forEach(([k]) => data[k] = inputs[k].value.trim());
    if (!data.nombre) { toast("Ponle un nombre a la obra.", true); inputs.nombre.focus(); return; }
    const personas = lista.map(p => ({ id: p.id || uuid(), nombre: (p.nombre || "").trim(), nif: (p.nif || "").trim(), col: (p.col || "").trim(), roles: p.roles }))
      .filter(p => p.nombre || p.nif || p.col);
    if (personas.some(p => !p.nombre)) { toast("Falta el nombre de alguna persona.", true); return; }
    data.personas = personas;
    // Se siguen rellenando los campos de texto de cada rol (compatibilidad con datos y ZIP anteriores)
    ROLES.forEach(([, k]) => { data[k] = textoRol(personas, k); });
    guardar.disabled = true;
    try {
      if (o) { await escribir(d => S.sb.from("obras").update(d).eq("id", o.id), data); await cargarObras(); go("obra-" + o.id); }
      else {
        const id = uuid();
        await escribir(d => S.sb.from("obras").insert(d), { id, ...data, fases: [...DEFAULT_FASES] });
        await cargarObras(); go("obra-" + id);
      }
    } catch { guardar.disabled = false; toast("No se pudo guardar la obra. Comprueba la conexión.", true); }
  } }, o ? "Guardar cambios" : "Crear obra");
  out.push(guardar);
  if (o && puedeBorrarObras()) {
    const del = h("button", { class: "btn btn-danger btn-block", style: "margin-top:10px" }, "Eliminar obra");
    armButton(del, "Eliminar obra", "Pulsa otra vez: se borran la obra y todas sus visitas", () => borrarObra(o.id, del, "Eliminar obra"));
    out.push(del);
  }
  return out;
}

// Borrado: primero se anotan los archivos, luego se borran los datos y, solo si eso ha ido bien, los archivos.
// (Al revés, un corte de conexión a mitad dejaría apuntes sin sus fotos.)
async function archivosDe(filtroCol, id) {
  const rows = await q(S.sb.from("apuntes").select("fotos,audio").eq(filtroCol, id));
  return rows.flatMap(a => [...(a.fotos || []), ...audiosDe(a)].map(f => f?.path)).filter(Boolean);
}
// Lo pendiente de subir de una visita u obra que se elimina ya no sirve
async function quitarLocalesDe(campo, id) {
  for (const rec of [...S.salida.values()]) if (rec.tabla === "apuntes" && rec.row[campo] === id) {
    [...(rec.row.fotos || []), ...audiosDe(rec.row)].forEach(descartarArchivo);
    await quitarSalida(rec.id);
  }
  if (campo === "obra_id") for (const rec of [...S.salida.values()]) if (rec.tabla === "visitas" && rec.row.obra_id === id) await quitarSalida(rec.id);
  const pref = campo === "obra_id" ? id + "/" : null;
  for (const p of [...S.pendArch]) if (pref ? p.startsWith(pref) : p.split("/")[1] === id) descartarArchivo({ path: p });
}
async function borrarArchivos(paths) {
  for (let i = 0; i < paths.length; i += 100) { try { await S.sb.storage.from(BUCKET).remove(paths.slice(i, i + 100)); } catch {} }
}
// Quién puede borrar obras: de momento todo el equipo (salvo lectores). Para limitarlo al administrador,
// ejecutar supabase/solo-admin-borra-obras.sql y cambiar esto por S.me?.rol === "admin".
const puedeBorrarObras = () => !S.readOnly;
async function borrarObra(id, btn, label) {
  btn.disabled = true; btn.textContent = "Eliminando…";
  const volver = () => { btn.disabled = false; btn.textContent = label; };
  try {
    const paths = await archivosDe("obra_id", id);
    const hecho = await q(S.sb.from("obras").delete().eq("id", id).select("id"));
    if (!hecho?.length) { volver(); toast("No se ha borrado: tu usuario no tiene permiso para eliminar obras.", true); return; }
    await borrarArchivos(paths);
    await quitarLocalesDe("obra_id", id);
    S.obras.delete(id);
    toast("Obra eliminada"); go("");
  } catch { volver(); toast("No se pudo eliminar la obra. Comprueba la conexión.", true); }
}

/* ---------- vista: detalle de obra ---------- */
function viewObraDetail(obraId) {
  const o = S.obras.get(obraId);
  if (!o) return [topnav("Obra", ""), h("p", { class: "empty" }, "Esta obra no existe o se ha eliminado.")];
  const out = [topnav(o.nombre || "Obra", "")];
  const ps = personasDe(o);
  out.push(h("div", { class: "card" },
    h("div", { style: "font-size:13px;color:var(--muted)", text: o.emplazamiento || "Sin emplazamiento" }),
    o.licencia ? h("div", { style: "font-size:13px;color:var(--muted)", text: "Licencia: " + o.licencia }) : null,
    ps.length ? h("dl", { class: "agentes" }, ps.map(p => [h("dt", { text: (p.roles || []).map(k => ROL_CORTO[k]).filter(Boolean).join(" · ") || "Otros" }), h("dd", { text: [p.nombre, p.nif && "NIF " + p.nif, p.col && "COL " + p.col].filter(Boolean).join(" · ") })])) : null,
    S.readOnly ? null : h("button", { class: "btn btn-secondary btn-sm", style: "margin-top:12px", onclick: () => go(`obra-${o.id}-editar`) }, "Editar datos de la obra")));
  out.push(h("h2", { class: "section" }, "Visitas"));
  const vs = [...S.visitas.values()].sort((a, b) => (b.fecha || "").localeCompare(a.fecha || "") || tsNum(b.creada) - tsNum(a.creada));
  if (!S.visitasLoaded) out.push(h("div", { class: "empty" }, "Cargando visitas…"));
  else if (!vs.length) out.push(h("div", { class: "empty" }, "Aún no hay visitas registradas en esta obra."));
  vs.forEach(v => out.push(h("a", { class: "visita-row", href: `#visita-${o.id}-${v.id}` },
    h("div", null, h("div", { class: "d", text: fmtFecha(v.fecha) }), h("div", { class: "h", text: v.horario || "" })),
    h("div", { class: "n" }, `${v.nApuntes || 0} apunte${v.nApuntes === 1 ? "" : "s"}`, v.redaccion && Object.values(v.redaccion).some(tieneTexto) ? [h("br"), h("span", { class: "tag" }, "Acta redactada")] : null))));
  if (!S.readOnly) out.push(h("button", { class: "btn btn-primary btn-block", style: "margin-top:16px", onclick: () => nuevaVisita(o) }, "+ Nueva visita"));
  out.push(finalizarCard(o));
  return out;
}

async function nuevaVisita(o) {
  const id = uuid();
  const row = { id, obra_id: o.id, fecha: isoHoy(), horario: new Date().toTimeString().slice(0, 5).replace(":", ".") + "h – ", fase_activa: fasesDe(o)[0] };
  await ponerSalida("visitas", row); // se crea aunque no haya cobertura
  S.visitas.set(id, { ...row, asistentes: "", estado: "", redaccion: {}, asistentes_ids: [], creada: new Date().toISOString(), nApuntes: 0 });
  go(`visita-${o.id}-${id}`);
}

/* ---------- vista: visita ---------- */
function viewVisita(obraId, visitaId) {
  const o = S.obras.get(obraId);
  const v0 = S.visitas.get(visitaId);
  if (!o) return [topnav("Visita", ""), h("p", { class: "empty" }, "Esta obra no existe o se ha eliminado.")];
  const v = v0 && { ...v0, ...(S.visitaQueueId === visitaId ? S.visitaQueue : {}) }; // con lo que falta por enviar
  if (!v) return [topnav(o.nombre, "obra-" + obraId), h("p", { class: "empty" }, S.visitasLoaded ? "Esta visita no existe o se ha eliminado." : "Cargando visita…")];
  const ro = S.readOnly;
  const vf = (key, el) => { el.dataset.vf = key; el.addEventListener("input", () => queueVisita({ [key]: el.value })); return el; };

  const out = [topnav(o.nombre || "Visita", "obra-" + obraId)];
  const root = h("div", { id: "visitaView" });
  root.append(h("div", { class: "card" },
    h("div", { class: "row" },
      h("div", null, h("label", { class: "lbl", for: "v_fecha" }, "Fecha"), vf("fecha", h("input", { type: "date", id: "v_fecha", value: v.fecha || "", disabled: ro }))),
      h("div", null, h("label", { class: "lbl", for: "v_horario" }, "Horario"), vf("horario", h("input", { type: "text", id: "v_horario", value: v.horario || "", placeholder: "9.30h – 11.30h", disabled: ro })))),
    h("span", { class: "lbl" }, "Asistentes"),
    h("div", { id: "asisList" }),
    h("label", { class: "lbl sub", for: "v_asistentes" }, "Otros asistentes"),
    vf("asistentes", h("textarea", { id: "v_asistentes", class: "corto", placeholder: "Quien no esté en la lista: nombre – cargo, uno por línea", disabled: ro, value: v.asistentes || "" })),
    h("div", { class: "lblrow" }, h("span", { class: "lbl" }, "Estado general de la obra"), ro ? null : micBtn("estado")),
    h("div", { class: "live", dataset: { live: "estado" } }),
    vf("estado", h("textarea", { id: "v_estado", placeholder: "Resumen del estado en el momento de la visita", disabled: ro, value: v.estado || "", dataset: { field: "estado" } }))));

  if (!ro) {
    const borr = recuperarBorrador(visitaId);
    const nota = h("textarea", { id: "notaInput", placeholder: "Qué observas, qué hay que corregir…", dataset: { field: "nota" }, value: borr?.texto || "" });
    const fotoCam = h("input", { type: "file", accept: "image/*", capture: "environment", hidden: true });
    const fotoGal = h("input", { type: "file", accept: "image/*", multiple: true, hidden: true });
    const audioIn = h("input", { type: "file", accept: "audio/*,.m4a,.mp3,.wav,.ogg,.opus,.aac,.amr,.webm", hidden: true });
    const audioCap = h("input", { type: "file", accept: "audio/*", capture: "user", hidden: true });
    fotoCam.addEventListener("change", () => { addFotos(fotoCam.files); fotoCam.value = ""; });
    fotoGal.addEventListener("change", () => { addFotos(fotoGal.files); fotoGal.value = ""; });
    audioIn.addEventListener("change", () => { addAudio(audioIn.files[0]); audioIn.value = ""; });
    audioCap.addEventListener("change", () => { addAudio(audioCap.files[0]); audioCap.value = ""; });
    const grabar = h("button", { class: "btn btn-secondary", id: "btnGrabar", onclick: () => puedeGrabar() ? toggleGrabacion() : audioCap.click() }, "Grabar audio");
    root.append(h("div", { class: "card" },
      h("span", { class: "lbl", style: "margin-top:0" }, "Fase / zona tratada"),
      h("div", { class: "chips", id: "faseChips" }),
      h("div", { class: "hint" }, "Cada fase será un apartado de “Asuntos tratados en obra” en el acta."),
      h("div", { class: "lblrow", style: "margin-top:16px" }, h("label", { class: "lbl", for: "notaInput" }, "Apunte · descripción"), micBtn("nota")),
      h("div", { class: "live", dataset: { live: "nota" } }),
      nota,
      h("div", { id: "extrasNuevo" }),
      h("div", { id: "pending" }),
      h("div", { class: "row", style: "margin-top:12px" },
        h("button", { class: "btn btn-secondary", onclick: () => fotoCam.click() }, "Hacer foto"),
        h("button", { class: "btn btn-secondary", onclick: () => fotoGal.click() }, "Elegir foto")),
      h("div", { class: "row", style: "margin-top:10px" },
        grabar,
        h("button", { class: "btn btn-secondary", onclick: () => audioIn.click() }, "Elegir audio")),
      fotoCam, fotoGal, audioIn, audioCap,
      h("button", { class: "btn btn-primary btn-block", id: "addBtn", style: "margin-top:12px", onclick: addApunte }, "Añadir apunte")));
    root.lastElementChild.addEventListener("input", guardarBorrador); // texto, deficiencia, subsanación y nota del apunte nuevo
  }

  root.append(h("h2", { class: "section" }, "Apuntes de esta visita", h("span", { class: "r", id: "nApuntes" })));
  root.append(h("div", { id: "entries" }));

  const acta = h("div", { class: "card", id: "actaCard" },
    h("p", { class: "hint", style: "margin-top:0" }, "El acta se monta sola con los apuntes: cada fase es un asunto, con sus descripciones. Deficiencia, subsanación y nota solo salen si las has rellenado. Lo que falte saldrá en blanco o como XXX para completarlo en Word."),
    h("details", { class: "revisar" },
      h("summary", null, "Revisar texto del acta"),
      h("p", { class: "hint" }, "Lo que escribas aquí sustituye a lo que viene de los apuntes en ese apartado. Si lo dejas vacío, se usan los apuntes (los ves en gris)." + (CFG.IA_ACTIVA ? " “Redactar con IA” convierte los apuntes en texto de acta para que lo revises." : "")),
      h("div", { id: "actaFases" })),
    h("div", { class: "row", style: "margin-top:14px" },
      !ro && CFG.IA_ACTIVA ? h("button", { class: "btn btn-secondary", id: "btnRedactar", onclick: redactarIA }, "Redactar con IA") : null,
      h("button", { class: "btn btn-primary", id: "btnPdf", onclick: descargarPdf }, "Descargar acta PDF")),
    h("div", { class: "row", style: "margin-top:10px" },
      h("button", { class: "btn btn-secondary", id: "btnWord", onclick: descargarWord }, "Descargar Word")),
    h("div", { class: "row", style: "margin-top:10px" },
      h("button", { class: "btn btn-secondary btn-sm", onclick: copiarActa }, "Copiar texto"),
      h("button", { class: "btn btn-secondary btn-sm", onclick: () => exportarCsv(o, v) }, "CSV")));
  root.append(h("h2", { class: "section" }, "Acta"), acta);

  if (!ro) {
    const del = h("button", { class: "btn btn-danger btn-block", style: "margin-top:24px" }, "Eliminar visita");
    armButton(del, "Eliminar visita", "Pulsa otra vez: se borran la visita y sus apuntes", async () => {
      del.disabled = true;
      try {
        if (!soloLocal(visitaId)) {
          const paths = await archivosDe("visita_id", visitaId);
          const hecho = await q(S.sb.from("visitas").delete().eq("id", visitaId).select("id"));
          if (!hecho?.length) throw new Error("sin permiso");
          await borrarArchivos(paths);
        }
        await quitarLocalesDe("visita_id", visitaId); await quitarSalida(visitaId);
        S.visitas.delete(visitaId); cargarObras().catch(() => {});
        // Lo pendiente de esa visita (cambios sin enviar y apunte a medias) ya no sirve
        colaGuardar(visitaId, null); borrarBorrador(visitaId); S.borradorId = null;
        if (S.visitaQueueId === visitaId) { clearTimeout(S.visitaT); S.visitaQueue = {}; }
        discardPending(S);
        toast("Visita eliminada"); go("obra-" + obraId);
      } catch (e) { del.disabled = false; toast(esErrorRed(e) ? "Sin conexión: la visita se podrá eliminar cuando vuelva la cobertura." : "No se pudo eliminar la visita.", true); }
    });
    root.append(del);
  }
  out.push(root);
  return out;
}

function curObra() { return S.obras.get(S.route.obraId); }
function curVisita() { return S.visitas.get(S.route.visitaId); }
function fasesDe(o) { return (o?.fases?.length ? o.fases : DEFAULT_FASES); }

function renderFases() {
  const box = document.getElementById("faseChips");
  if (!box) return;
  const o = curObra(), v = curVisita();
  const activa = S.faseLocal ?? v?.fase_activa ?? fasesDe(o)[0];
  box.replaceChildren(...fasesDe(o).map(f => h("button", { type: "button", class: "chip", "aria-pressed": String(f === activa), onclick: () => { S.faseLocal = f; queueVisita({ fase_activa: f }); renderFases(); } }, f)));
  const addChip = h("button", { type: "button", class: "chip add" }, "+ nueva fase");
  addChip.addEventListener("click", () => {
    const inp = h("input", { type: "text", placeholder: "Nombre de la fase", "aria-label": "Nombre de la nueva fase" });
    const ok = h("button", { class: "btn btn-primary btn-sm" }, "Añadir");
    const cancel = h("button", { class: "btn btn-secondary btn-sm" }, "Cancelar");
    const wrap = h("div", { class: "newfase" }, inp, ok, cancel);
    const commit = async () => {
      const name = inp.value.trim();
      if (!name) { inp.focus(); return; }
      const fs = fasesDe(o);
      if (!fs.includes(name)) {
        try { await q(S.sb.from("obras").update({ fases: [...fs, name] }).eq("id", o.id)); o.fases = [...fs, name]; }
        catch { toast("No se pudo añadir la fase.", true); return; }
      }
      S.faseLocal = name; queueVisita({ fase_activa: name });
      wrap.remove(); renderFases();
    };
    ok.addEventListener("click", commit);
    inp.addEventListener("keydown", (e) => { if (e.key === "Enter") commit(); if (e.key === "Escape") wrap.remove(); });
    cancel.addEventListener("click", () => wrap.remove());
    box.after(wrap); inp.focus();
  });
  if (!S.readOnly) box.append(addChip);
}

function syncVisitaFields() {
  const v = curVisita();
  if (!v) return render();
  document.querySelectorAll("[data-vf]").forEach(el => {
    const k = el.dataset.vf;
    if (document.activeElement === el || k in S.visitaQueue) return;
    if (el.value !== (v[k] || "")) el.value = v[k] || "";
  });
  if (!("fase_activa" in S.visitaQueue)) S.faseLocal = undefined;
  renderFases();
  renderAsistentes();
  renderActaFases();
}

function idsAsistentes(v) {
  const enCola = S.visitaQueue.asistentes_ids;
  return new Set(Array.isArray(enCola) ? enCola : Array.isArray(v?.asistentes_ids) ? v.asistentes_ids : []);
}
function renderAsistentes() {
  const box = document.getElementById("asisList");
  if (!box) return;
  const o = curObra(), v = curVisita();
  if (!o || !v) return;
  const lista = personasDe(o), sel = idsAsistentes(v);
  if (!lista.length) {
    box.replaceChildren(h("p", { class: "hint", style: "margin:0" }, "Añade las personas de la obra (con NIF y nº de colegiado) en ",
      S.readOnly ? "los datos de la obra" : h("a", { href: `#obra-${o.id}-editar` }, "Editar datos de la obra"), " y aquí solo tendrás que marcar quién asiste."));
    return;
  }
  box.replaceChildren(...lista.map(p => {
    const cb = h("input", { type: "checkbox", checked: sel.has(p.id), disabled: S.readOnly || S.sinFase2 });
    cb.addEventListener("change", () => {
      const s = idsAsistentes(curVisita());
      if (cb.checked) s.add(p.id); else s.delete(p.id);
      queueVisita({ asistentes_ids: [...s] });
    });
    return h("label", { class: "asis" }, cb, h("span", null, h("span", { class: "an", text: p.nombre || "(sin nombre)" }), h("small", { text: (p.roles || []).map(k => ROL_CORTO[k]).filter(Boolean).join(" · ") })));
  }), ...(S.sinFase2 ? [h("p", { class: "hint" }, "Pendiente de actualizar la base de datos: de momento escribe los asistentes abajo.")] : []));
}

/* Guardado de la visita: cambios agrupados, una escritura a la vez.
   Lo que aún no se ha guardado se apunta también en el móvil (por visita): si no hay cobertura
   o se cierra la app, no se pierde y se envía en cuanto vuelve la conexión. */
const COLA_KEY = "nos_cola_visitas";
function colaLeer() { try { return JSON.parse(localStorage.getItem(COLA_KEY) || "{}") || {}; } catch { return {}; } }
function colaGuardar(id, patch) {
  if (!id) return;
  try { const c = colaLeer(); if (patch && Object.keys(patch).length) c[id] = patch; else delete c[id]; localStorage.setItem(COLA_KEY, JSON.stringify(c)); } catch {}
}
// Al entrar en una visita: su cola (lo pendiente de enviar, si lo hay); al salir, la cola de la anterior queda en el móvil.
function prepararCola() {
  const id = S.route.view === "visita" ? S.route.visitaId : null;
  if (id === S.visitaQueueId) return;
  clearTimeout(S.visitaT);
  S.visitaQueue = {}; S.visitaQueueId = id;
  const g = id && colaLeer()[id];
  if (g && Object.keys(g).length) { S.visitaQueue = { ...g }; S.visitaT = setTimeout(flushVisita, 800); }
}
function queueVisita(patch) {
  if (!S.visitaQueueId) return;
  Object.assign(S.visitaQueue, patch);
  colaGuardar(S.visitaQueueId, { ...(S.visitaEnVuelo || {}), ...S.visitaQueue });
  setSaveState("Sin guardar");
  clearTimeout(S.visitaT); S.visitaT = setTimeout(flushVisita, 700);
}
async function flushVisita() {
  clearTimeout(S.visitaT);
  const id = S.visitaQueueId;
  if (S.visitaFlying || !id || !Object.keys(S.visitaQueue).length) return;
  const patch = S.visitaQueue; S.visitaQueue = {}; S.visitaFlying = true; S.visitaEnVuelo = patch;
  if (patch.fecha === "") delete patch.fecha;
  const mio = () => S.visitaQueueId === id; // sigue abierta esta visita
  setSaveState("Guardando…");
  const v = S.visitas.get(id); if (v) Object.assign(v, patch); // se ve ya en pantalla; si falla, sigue en la cola
  let fallo = false;
  try {
    if (soloLocal(id)) await ponerSalida("visitas", { id, ...patch }); // aún no está en el servidor: va con ella
    else await escribir(d => S.sb.from("visitas").update(d).eq("id", id), patch);
    if (mio()) setSaveState(Object.keys(S.visitaQueue).length ? "Sin guardar" : soloLocal(id) ? "Guardado en el móvil" : "Guardado");
    if (S.avisoSinRed) { S.avisoSinRed = false; toast("Conexión recuperada: cambios guardados."); }
  } catch {
    fallo = true;
    if (mio()) {
      S.visitaQueue = { ...patch, ...S.visitaQueue };
      setSaveState("Sin conexión", true);
      if (!S.avisoSinRed) { S.avisoSinRed = true; toast("Sin conexión: lo escrito queda guardado en este móvil y se enviará al volver la cobertura.", true); }
    }
  } finally {
    S.visitaFlying = false; S.visitaEnVuelo = null;
    colaGuardar(id, fallo ? { ...patch, ...(mio() ? S.visitaQueue : {}) } : (mio() ? S.visitaQueue : {}));
    if (mio() && Object.keys(S.visitaQueue).length) S.visitaT = setTimeout(flushVisita, fallo ? 15000 : 300);
  }
}
// Cambios de otras visitas que se quedaron sin enviar (sin cobertura, app cerrada…)
async function enviarPendientes() {
  if (!S.session || enviarPendientes.on) return;
  enviarPendientes.on = true;
  try {
    for (const [id, patch] of Object.entries(colaLeer())) {
      if (id === S.visitaQueueId) continue; // la visita abierta va por su propia cola
      if (!patch || !Object.keys(patch).length) { colaGuardar(id, null); continue; }
      try { if (soloLocal(id)) await ponerSalida("visitas", { id, ...patch }); else await escribir(d => S.sb.from("visitas").update(d).eq("id", id), patch); } catch { break; }
      colaGuardar(id, null);
      const v = S.visitas.get(id); if (v) Object.assign(v, patch);
    }
  } finally { enviarPendientes.on = false; }
}
window.addEventListener("pagehide", flushVisita);
window.addEventListener("online", () => { alVolverRed(); });

/* ---------- apuntes ---------- */
function apuntesOrden() { return [...S.apuntes.values()].sort((a, b) => tsNum(a.ts) - tsNum(b.ts)); }

function renderApuntes() {
  const box = document.getElementById("entries");
  if (!box) return;
  const list = apuntesOrden().reverse();
  document.getElementById("nApuntes").textContent = list.length ? `${list.length}` : "";
  if (!S.apuntesLoaded) { box.replaceChildren(h("div", { class: "empty" }, "Cargando apuntes…")); return; }
  // Enlaces a punto de caducar: se renuevan y se vuelve a pintar (como mucho una vez por minuto)
  const viejas = list.flatMap(a => [...(a.fotos || []), ...audiosDe(a)]).filter(f => f?.path && firmaVieja(f.path));
  if (viejas.length && Date.now() - (renderApuntes.t || 0) > 60000) { renderApuntes.t = Date.now(); firmar(viejas).then(() => renderApuntes()); }
  if (!list.length) { box.replaceChildren(h("div", { class: "empty" }, "Sin apuntes todavía.")); renderActaFases(); return; }
  const keep = S.editing && box.querySelector(`[data-entry="${S.editing}"]`);
  box.replaceChildren(...list.map(a => (keep && a.id === S.editing) ? keep : entryEl(a)));
  renderActaFases();
}

function entryEl(a) {
  const autor = a.autor_id && S.names[a.autor_id];
  const el = h("div", { class: "entry", dataset: { entry: a.id } },
    h("div", { class: "entry-top" }, h("span", { class: "badge", text: a.fase || "Otros" }),
      S.salida.has(a.id) || [...(a.fotos || []), ...audiosDe(a)].some(f => S.pendArch.has(f?.path)) ? h("span", { class: "tag pend", text: "En el móvil, sin subir" }) : null,
      h("span", { class: "time" }, fmtHora(a.ts), autor ? " · " + autor : "")),
    ...(() => { const pt = partesNota(a.nota); return [pt.descripcion ? h("p", { text: pt.descripcion }) : null,
      ...EXTRA_APUNTE.filter(([k]) => pt[k]).map(([k, et]) => h("p", { class: "extra" + (k === "nota" ? " gris" : "") }, h("b", { text: et.toUpperCase() + ": " }), pt[k]))]; })(),
    (a.fotos || []).length ? h("div", { class: "thumbs" }, a.fotos.map(f => h("button", { type: "button", class: "thumb", onclick: () => lightbox(src(f), f), "aria-label": "Ver foto" }, imgFoto(f, { alt: "Foto del apunte", loading: "lazy" })))) : null,
    audiosDe(a).map(au => audioEl(au)));
  if (!S.readOnly) {
    const del = h("button", { class: "btn-link danger" }, "Eliminar");
    armButton(del, "Eliminar", "¿Eliminar?", () => borrarApunte(a));
    el.append(h("div", { class: "entry-actions" }, h("button", { class: "btn-link", onclick: () => editarApunte(a, el) }, "Editar"), del));
  }
  return el;
}

/* Reproductor: si este móvil no puede reproducir el formato (p. ej. WebM en iPhone con iOS < 17), lo explica y ofrece descargarlo. */
function puedeReproducir(formato) {
  const t = document.createElement("audio");
  if (formato === "webm") return !!t.canPlayType('audio/webm; codecs="opus"');
  if (formato === "mp4-opus") return !!t.canPlayType('audio/mp4; codecs="opus"');
  return true;
}
function audioEl(au) {
  const box = h("div");
  const aviso = () => {
    const dl = h("button", { class: "btn btn-secondary btn-sm", style: "margin-top:6px", onclick: async () => {
      try { const b = await traerArchivo(au); guardarArchivo((limpio((au.nombre || "audio").replace(/\.[^.]+$/, "")) || "audio") + "." + extAudio(au, b.type), b, "Audio"); }
      catch { toast("No se pudo descargar el audio.", true); }
    } }, "Descargar audio");
    box.replaceChildren(h("div", { class: "hint" }, "Este móvil no puede reproducir este audio (grabado en Android, formato WebM). Se oye en Android, en ordenador y en iPhone con iOS 17 o posterior."), dl);
  };
  if (au.formato && !puedeReproducir(au.formato)) { aviso(); return box; }
  const el = h("audio", { controls: true, preload: "metadata", src: src(au) });
  el.addEventListener("error", aviso);
  box.append(el);
  return box;
}

function editarApunte(a, el) {
  if (S.edCtx) { S.edCtx.cerrado = true; discardPending(S.edCtx); } // otra edición abierta: se descarta
  S.editing = a.id;
  const key = "edit:" + a.id;
  // Las fotos y el audio guardados solo se borran al pulsar Guardar; lo subido y cancelado se descarta
  const ctx = S.edCtx = { pendFotos: [], pendAudios: [], box: "pend-" + a.id, btnGrabar: "btnGrabarEd", fotosGuardadas: [...(a.fotos || [])], audiosGuardados: [...audiosDe(a)] };
  const pt = partesNota(a.nota);
  const ta = h("textarea", { value: pt.descripcion, dataset: { field: key }, "aria-label": "Descripción" });
  const extras = camposExtra(key, pt);
  const sel = h("select", { "aria-label": "Fase" }, [...new Set([...fasesDe(curObra()), a.fase])].map(f => h("option", { value: f, text: f })));
  sel.value = a.fase;
  const fotoCam = h("input", { type: "file", accept: "image/*", capture: "environment", hidden: true });
  const fotoGal = h("input", { type: "file", accept: "image/*", multiple: true, hidden: true });
  const audioIn = h("input", { type: "file", accept: "audio/*,.m4a,.mp3,.wav,.ogg,.opus,.aac,.amr,.webm", hidden: true });
  const audioCap = h("input", { type: "file", accept: "audio/*", capture: "user", hidden: true });
  fotoCam.addEventListener("change", () => { addFotos(fotoCam.files, ctx); fotoCam.value = ""; });
  fotoGal.addEventListener("change", () => { addFotos(fotoGal.files, ctx); fotoGal.value = ""; });
  audioIn.addEventListener("change", () => { addAudio(audioIn.files[0], null, ctx); audioIn.value = ""; });
  audioCap.addEventListener("change", () => { addAudio(audioCap.files[0], null, ctx); audioCap.value = ""; });
  const save = h("button", { class: "btn btn-primary btn-sm" }, "Guardar");
  const cancel = h("button", { class: "btn btn-secondary btn-sm" }, "Cancelar");
  const close = () => {
    ctx.cerrado = true;
    if (S.rec?.ctx === ctx) pararGrabacion(true);
    if (S.edCtx === ctx) S.edCtx = null;
    S.editing = null; if (S.dictKey === key || S.dictKey?.startsWith(key + ":")) pararDictado(); renderApuntes();
  };
  save.addEventListener("click", async () => {
    if (S.rec?.ctx === ctx) { toast("Para la grabación antes de guardar.", true); return; }
    if (ctx.pendFotos.some(f => f.busy) || ctx.pendAudios.some(au => au.busy)) { toast("Espera a que terminen de prepararse las fotos y audios.", true); return; }
    const nuevaNota = unirNota({ descripcion: ta.value, ...extras.valores() });
    const fotos = [...ctx.fotosGuardadas.map(f => ({ ...f, ...conNotas(f) })), ...ctx.pendFotos.map(conNotas)];
    const audios = [...ctx.audiosGuardados, ...ctx.pendAudios.map(audioParaGuardar)];
    const audio = audios.length ? audios : null;
    if (!nuevaNota && !fotos.length && !audios.length) { toast("El apunte se quedaría vacío. Si no lo quieres, usa Eliminar.", true); return; }
    save.disabled = true;
    // Los archivos quitados se borran cuando el cambio ya está guardado en el servidor
    const siguen = new Set([...fotos, ...audios].map(f => f.path).filter(Boolean));
    const quitar = [...(a.fotos || []), ...audiosDe(a)].map(f => f?.path).filter(p => p && !siguen.has(p));
    // Al móvil primero y de ahí al servidor (sirve también sin cobertura)
    await ponerSalida("apuntes", { id: a.id, nota: nuevaNota, fase: sel.value, fotos, audio }, { insertado: !S.salida.has(a.id), borrar: quitar });
    ctx.pendFotos.forEach(urlLocal); ctx.pendAudios.forEach(urlLocal);
    Object.assign(a, { nota: nuevaNota, fase: sel.value, fotos, audio });
    ctx.pendFotos = []; ctx.pendAudios = []; // ya forman parte del apunte: que no se borren al cerrar
    close();
  });
  cancel.addEventListener("click", () => { discardPending(ctx); close(); });
  el.replaceChildren(h("div", { class: "lblrow", style: "margin-top:0" }, sel, micBtn(key)), h("div", { class: "live", dataset: { live: key } }), ta, extras.el,
    h("span", { class: "lbl sub" }, "Fotos y audio"),
    h("div", { id: ctx.box }),
    h("div", { class: "row", style: "margin-top:8px" },
      h("button", { class: "btn btn-secondary btn-sm", onclick: () => fotoCam.click() }, "Hacer foto"),
      h("button", { class: "btn btn-secondary btn-sm", onclick: () => fotoGal.click() }, "Elegir foto")),
    h("div", { class: "row", style: "margin-top:8px" },
      h("button", { class: "btn btn-secondary btn-sm", id: ctx.btnGrabar, onclick: () => puedeGrabar() ? toggleGrabacion(ctx) : audioCap.click() }, "Grabar audio"),
      h("button", { class: "btn btn-secondary btn-sm", onclick: () => audioIn.click() }, "Elegir audio")),
    h("p", { class: "hint" }, "Puedes añadir varios audios. Lo que quites se borra al pulsar Guardar."),
    fotoCam, fotoGal, audioIn, audioCap,
    h("div", { class: "row", style: "margin-top:10px" }, save, cancel));
  renderPending(ctx);
  syncMics(); ta.focus();
}

async function borrarApunte(a) {
  try {
    if (!soloLocal(a.id)) {
      const hecho = await q(S.sb.from("apuntes").delete().eq("id", a.id).select("id"));
      if (!hecho?.length && !S.salida.has(a.id)) throw new Error("no borrado");
    }
    await quitarSalida(a.id);
    [...(a.fotos || []), ...audiosDe(a)].forEach(descartarArchivo);
    S.apuntes.delete(a.id); renderApuntes();
  } catch (e) { toast(esErrorRed(e) ? "Sin conexión: el apunte se podrá eliminar cuando vuelva la cobertura." : "No se pudo eliminar el apunte.", true); }
}

/* Apartados de un apunte. Se guardan en el propio texto del apunte, una línea por apartado:
   descripción, y después "Deficiencia: …", "Subsanación: …", "Nota: …" (así no cambia la base de datos
   y los apuntes antiguos siguen valiendo como descripción). */
const EXTRA_APUNTE = [["deficiencia", "Deficiencia"], ["subsanacion", "Subsanación"], ["nota", "Nota"]];
function partesNota(txt) {
  const pt = { descripcion: [], deficiencia: [], subsanacion: [], nota: [] };
  let cur = "descripcion";
  for (const raw of String(txt || "").split(/\r?\n/)) {
    const x = /^\s*(?:\d+\.\s*)?(deficiencia|subsanaci[oó]n|nota)\s*:\s*(.*)$/i.exec(raw);
    if (x) { cur = sinAcentos(x[1]); if (x[2].trim()) pt[cur].push(x[2].trim()); }
    else if (raw.trim()) pt[cur].push(raw.trim());
  }
  return Object.fromEntries(Object.entries(pt).map(([k, v]) => [k, v.join("\n")]));
}
function unirNota(pt) {
  const out = [String(pt.descripcion || "").trim()];
  for (const [k, et] of EXTRA_APUNTE) { const t = String(pt[k] || "").trim(); if (t) out.push(`${et}: ${t}`); }
  return out.filter(Boolean).join("\n");
}
// Botones "+ Deficiencia / + Subsanación / + Nota" que abren su casilla (con dictado) solo si se pulsan
function camposExtra(prefijo, ini = {}) {
  const tas = {}, btn = {};
  const zona = h("div", { class: "extras" }), botones = h("div", { class: "chips extras-btn" });
  const abrir = (k, et, foco) => {
    if (tas[k]) return;
    const fkey = prefijo + ":" + k;
    tas[k] = h("textarea", { class: "corto", dataset: { field: fkey }, "aria-label": et, value: ini[k] || "" });
    zona.append(h("div", { class: "lblrow" }, h("span", { class: "lbl sub" }, et), micBtn(fkey)), h("div", { class: "live", dataset: { live: fkey } }), tas[k]);
    btn[k].remove(); syncMics();
    if (foco) tas[k].focus();
  };
  EXTRA_APUNTE.forEach(([k, et]) => { btn[k] = h("button", { type: "button", class: "chip add", onclick: () => abrir(k, et, true) }, "+ " + et); botones.append(btn[k]); });
  EXTRA_APUNTE.forEach(([k, et]) => { if (String(ini[k] || "").trim()) abrir(k, et, false); });
  return { el: h("div", null, zona, botones), valores: () => Object.fromEntries(EXTRA_APUNTE.map(([k]) => [k, tas[k]?.value || ""])) };
}
let extrasNuevo = null;
function nuevosExtras(ini) {
  const box = document.getElementById("extrasNuevo");
  if (!box) return;
  if (S.dictKey?.startsWith("nota:")) pararDictado();
  extrasNuevo = camposExtra("nota", ini || {});
  box.replaceChildren(extrasNuevo.el);
}

async function addApunte() {
  const nota = document.getElementById("notaInput");
  const texto = unirNota({ descripcion: nota.value, ...(extrasNuevo?.valores() || {}) });
  if (S.rec) { toast("Para la grabación antes de añadir el apunte.", true); return; }
  if (S.pendFotos.some(f => f.busy) || S.pendAudios.some(au => au.busy)) { toast("Espera a que terminen de prepararse las fotos y audios.", true); return; }
  if (!texto && !S.pendFotos.length && !S.pendAudios.length) { toast("Añade texto, foto o audio.", true); return; }
  const btn = document.getElementById("addBtn"); btn.disabled = true;
  if (S.dictKey === "nota" || S.dictKey?.startsWith("nota:")) pararDictado();
  const v = curVisita();
  const fase = S.faseLocal ?? v?.fase_activa ?? fasesDe(curObra())[0];
  const row = {
    id: uuid(), visita_id: S.route.visitaId, obra_id: S.route.obraId, ts: new Date().toISOString(), fase, nota: texto,
    fotos: S.pendFotos.map(conNotas),
    audio: S.pendAudios.length ? S.pendAudios.map(audioParaGuardar) : null
  };
  // Se guarda primero en el móvil (no se pierde aunque no haya cobertura) y se envía en cuanto se puede
  await ponerSalida("apuntes", row);
  S.pendFotos.forEach(urlLocal); S.pendAudios.forEach(urlLocal);
  S.apuntes.set(row.id, { ...row, autor_id: S.me?.user_id });
  nota.value = ""; S.pendFotos = []; S.pendAudios = []; nuevosExtras(); borrarBorrador(row.visita_id); renderPending(); renderApuntes();
  toast(S.sinRed || !navigator.onLine ? "Apunte guardado en el móvil. Se subirá solo al volver la cobertura." : "Apunte guardado");
  btn.disabled = false;
}

/* ---------- adjuntos ---------- */
// ctx = S para el apunte nuevo, o S.edCtx para el apunte que se está editando (con sus fotos y audio ya guardados)
function renderPending(ctx = S) {
  const box = document.getElementById(ctx.box || "pending");
  if (!box) return;
  const kids = [];
  const lapiz = (f, poner) => h("button", { class: "ed", type: "button", "aria-label": "Anotar foto", title: "Anotar foto", onclick: () => editarNotas(f, (n) => { poner(n); renderPending(ctx); }) }, "✎");
  const guardadas = (ctx.fotosGuardadas || []).map(f => h("div", { class: "thumb" }, imgFoto(f, { alt: "Foto del apunte" }),
    lapiz(f, (n) => { ctx.fotosGuardadas = ctx.fotosGuardadas.map(x => x === f ? { ...f, notas: n } : x); }),
    h("button", { class: "x", "aria-label": "Quitar foto", onclick: () => { ctx.fotosGuardadas = ctx.fotosGuardadas.filter(x => x !== f); renderPending(ctx); } }, "×")));
  const nuevas = ctx.pendFotos.map(f => f.busy
    ? h("div", { class: "thumb busy" }, f.busy)
    : h("div", { class: "thumb" }, imgFoto(f, { alt: "Foto pendiente" }), lapiz(f, (n) => { f.notas = n; }), h("button", { class: "x", "aria-label": "Quitar foto", onclick: () => { ctx.pendFotos = ctx.pendFotos.filter(x => x !== f); descartarArchivo(f); renderPending(ctx); } }, "×")));
  if (guardadas.length || nuevas.length) kids.push(h("div", { class: "thumbs" }, guardadas, nuevas));
  (ctx.audiosGuardados || []).forEach(au => kids.push(h("div", { class: "pending-audio" }, audioEl(au),
    h("button", { class: "btn btn-secondary btn-sm", onclick: () => { ctx.audiosGuardados = ctx.audiosGuardados.filter(x => x !== au); renderPending(ctx); } }, "Quitar audio"))));
  ctx.pendAudios.forEach(au => kids.push(au.busy
    ? h("div", { class: "hint" }, au.busy)
    : h("div", { class: "pending-audio" }, h("audio", { controls: true, src: src(au) }), h("button", { class: "btn btn-secondary btn-sm", onclick: () => { descartarArchivo(au); ctx.pendAudios = ctx.pendAudios.filter(x => x !== au); renderPending(ctx); } }, "Quitar audio"))));
  box.replaceChildren(...kids);
  if (ctx === S) guardarBorrador();
}

/* Fotos: todas se guardan como JPEG (máx. 1920 px) para que se vean en cualquier móvil u ordenador.
   Formatos de entrada: JPEG, PNG, WebP, GIF, BMP, AVIF y HEIC/HEIF (iPhone y algunos Samsung/Xiaomi). */
async function esHeic(file) {
  if (/heic|heif/i.test(file.type || "") || /\.(heic|heif)$/i.test(file.name || "")) return true;
  try { const b = new Uint8Array(await file.slice(4, 12).arrayBuffer()); const t = String.fromCharCode(...b); return /^ftyp(heic|heix|hevc|hevx|heim|heis|mif1|msf1)/.test(t); } catch { return false; }
}
async function decodificar(file) {
  try { return await createImageBitmap(file); } catch {}
  const url = URL.createObjectURL(file);
  try { const im = new Image(); im.src = url; await im.decode(); return im; }
  catch { return null; } finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
}
async function comprimir(file) {
  let img = await decodificar(file);
  if (!img && await esHeic(file)) {
    try {
      await loadScript("vendor/heic2any.min.js", () => window.heic2any);
      let out = await window.heic2any({ blob: file, toType: "image/jpeg", quality: 0.9 });
      if (Array.isArray(out)) out = out[0];
      img = await decodificar(out);
    } catch {}
  }
  if (!img) throw { code: "unsupported_type", foto: true };
  const w = img.naturalWidth || img.width, hgt = img.naturalHeight || img.height;
  const sc = Math.min(1, 1920 / Math.max(w, hgt));
  const c = document.createElement("canvas"); c.width = Math.round(w * sc); c.height = Math.round(hgt * sc);
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(img, 0, 0, c.width, c.height); img.close?.();
  const b = await new Promise(r => c.toBlob(r, "image/jpeg", 0.82));
  if (!b) throw { code: "unsupported_type", foto: true };
  return { blob: b, type: "image/jpeg", ext: "jpg" };
}

async function subir(blob, type, ext, obraId = S.route.obraId, visitaId = S.route.visitaId) {
  const path = `${obraId}/${visitaId}/${uuid()}.${ext}`;
  const { error } = await S.sb.storage.from(BUCKET).upload(path, blob, { contentType: type, upsert: false });
  if (error) throw { code: /size|large/i.test(error.message || "") ? "too_large" : /mime|type/i.test(error.message || "") ? "unsupported_type" : /quota|storage/i.test(error.message || "") ? "quota" : /policy|row-level|403|unauthor/i.test(error.message || "") ? "not_granted" : "net" };
  return { path, localUrl: URL.createObjectURL(blob) };
}

function errSubida(e, que) {
  const c = e?.code;
  if (c === "too_large") return `No se pudo subir ${que}: supera 50 MB.`;
  if (c === "unsupported_type") return e?.foto ? "No se pudo leer esa foto. Formatos admitidos: JPG, PNG, HEIC, WebP. Si es RAW (DNG), expórtala antes a JPG." : `No se pudo subir ${que}: formato no admitido.`;
  if (c === "quota") return `No se pudo subir ${que}: el espacio está lleno.`;
  if (c === "not_granted") return "Tu acceso no permite subir archivos.";
  return `No se pudo subir ${que}. Comprueba la conexión.`;
}

async function addFotos(files, ctx = S) {
  const donde = { obraId: S.route.obraId, visitaId: S.route.visitaId, borrador: ctx === S ? S.borradorId : null };
  for (const file of [...(files || [])]) {
    const item = { busy: "Preparando…" };
    ctx.pendFotos.push(item); renderPending(ctx);
    try { const { blob, type, ext } = await comprimir(file); Object.assign(item, await guardarArchivoLocal(blob, type, ext, donde.obraId, donde.visitaId)); delete item.busy; }
    catch (e) { ctx.pendFotos = ctx.pendFotos.filter(x => x !== item); toast(errSubida(e, "la foto"), true); }
    colocarAdjunto(item, ctx, donde, "fotos");
    renderPending(ctx);
  }
}
// Adjunto listo después de salir de la visita o de cerrar la edición
function colocarAdjunto(item, ctx, donde, tipo) {
  if (!item.path) return;
  const lista = tipo === "fotos" ? "pendFotos" : "pendAudios";
  urlLocal(item);
  if (ctx.cerrado) { descartarArchivo(item); return; }       // edición cancelada: no se usará
  if (ctx !== S || ctx[lista].includes(item)) return;          // sigue en su sitio
  if (S.borradorId && S.borradorId === donde.borrador) { S[lista].push(item); return; } // se salió y se ha vuelto a la misma visita
  if (!donde.borrador) { descartarArchivo(item); return; }
  // Se salió de la visita mientras se preparaba: se queda en el apunte a medias de esa visita
  const b = borradorLeer(donde.borrador) || { texto: "", extras: {}, fotos: [], audios: [] };
  b[tipo] = [...(b[tipo] || []), tipo === "fotos" ? { path: item.path } : audioParaGuardar(item)];
  try { localStorage.setItem(BORR_KEY(donde.borrador), JSON.stringify(b)); } catch {}
}

const AUDIO_MIMES = ["audio/mp4;codecs=mp4a.40.2", "audio/mp4", "audio/webm;codecs=opus", "audio/webm"];
// Extensión del archivo de audio según su formato (para descargas y ZIP)
function extAudio(au, tipo = "") { return au?.formato === "webm" || /webm/.test(tipo) ? "webm" : au?.formato === "mp3" || /mpeg/.test(tipo) || /\.mp3$/i.test(au?.path || "") ? "mp3" : "m4a"; }
function formatoDe(mime) { return /mp4/.test(mime) ? (/opus/.test(mime) ? "mp4-opus" : "mp4") : "webm"; }

async function prepararAudio(file, onProg) {
  const n = (file.name || "").toLowerCase(), t = file.type || "";
  // MP4/M4A (AAC) se reproduce en todos los móviles: se guarda tal cual.
  if (/\.(m4a|mp4)$/.test(n) || /^(audio|video)\/(mp4|x-m4a|m4a|aac)/.test(t)) return { blob: file, type: "audio/mp4", formato: /opus/.test(t) ? "mp4-opus" : "mp4", ext: "m4a" };
  // MP3 también suena en todos los móviles y ordenadores: sin convertir (convertir tarda lo que dura el audio).
  if (/\.mp3$/.test(n) || /^audio\/(mpeg|mp3)$/.test(t)) return { blob: file, type: "audio/mpeg", formato: "mp3", ext: "mp3" };
  // Lo demás se convierte a MP4/AAC si este navegador sabe hacerlo; si no, a WebM (no suena en iPhone con iOS anterior al 17).
  const AC = window.AudioContext || window.webkitAudioContext;
  const mime = AUDIO_MIMES.find(m => window.MediaRecorder?.isTypeSupported?.(m));
  const esWebm = /\.(webm|weba)$/.test(n) || /^(audio|video)\/webm/.test(t);
  if (esWebm && (!mime || !mime.startsWith("audio/mp4;codecs=mp4a"))) return { blob: file, type: "audio/webm", formato: "webm", ext: "webm" };
  if (!AC || !mime) throw { code: "unsupported_type" };
  const ac = new AC();
  try {
    const buf = await ac.decodeAudioData(await file.arrayBuffer());
    await ac.resume().catch(() => {});
    const dest = ac.createMediaStreamDestination();
    const s = ac.createBufferSource(); s.buffer = buf; s.connect(dest);
    const rec = new MediaRecorder(dest.stream, { mimeType: mime }); const chunks = [];
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    const stopped = new Promise(r => { rec.onstop = r; }), ended = new Promise(r => { s.onended = r; });
    rec.start(1000); s.start(); const t0 = ac.currentTime;
    const iv = setInterval(() => onProg(Math.min(ac.currentTime - t0, buf.duration), buf.duration), 500);
    await ended; rec.stop(); await stopped; clearInterval(iv);
    const base = mime.split(";")[0];
    return { blob: new Blob(chunks, { type: base }), type: base, formato: formatoDe(mime), ext: base === "audio/mp4" ? "m4a" : "webm" };
  } catch (e) { throw e?.code ? e : { code: "unsupported_type" }; }
  finally { ac.close().catch(() => {}); }
}
const mmss = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

// Un apunte puede tener varios audios. En la base de datos, "audio" es una lista; los apuntes antiguos tienen uno solo (objeto).
function audiosDe(a) { return !a?.audio ? [] : Array.isArray(a.audio) ? a.audio.filter(x => x?.path) : [a.audio]; }
function audioParaGuardar(au) { return { path: au.path, nombre: au.nombre, formato: au.formato || "" }; }
async function addAudio(file, yaListo, ctx = S) {
  if (!file) return;
  const donde = { obraId: S.route.obraId, visitaId: S.route.visitaId, borrador: ctx === S ? S.borradorId : null };
  const item = { busy: "Preparando audio…", nombre: file.name || "Audio" };
  ctx.pendAudios.push(item); renderPending(ctx);
  try {
    const p = yaListo || await prepararAudio(file, (t, tot) => { item.busy = `Convirtiendo audio ${mmss(t)} / ${mmss(tot)}`; renderPending(ctx); });
    Object.assign(item, await guardarArchivoLocal(p.blob, p.type, p.ext, donde.obraId, donde.visitaId), { formato: p.formato }); delete item.busy;
  } catch (e) { ctx.pendAudios = ctx.pendAudios.filter(x => x !== item); toast(errSubida(e, "el audio"), true); }
  colocarAdjunto(item, ctx, donde, "audios");
  renderPending(ctx);
}

/* Grabación directa con el micrófono (sin salir de la aplicación). */
function puedeGrabar() { return !!(navigator.mediaDevices?.getUserMedia && window.MediaRecorder); }
async function toggleGrabacion(ctx = S) {
  const idBtn = ctx.btnGrabar || "btnGrabar";
  const btn = document.getElementById(idBtn);
  if (S.rec) { if (S.rec.ctx !== ctx) { toast("Ya hay una grabación en marcha.", true); return; } pararGrabacion(false); return; }
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
  catch { toast("Sin permiso de micrófono. Actívalo en los ajustes del navegador.", true); return; }
  const mime = AUDIO_MIMES.find(m => MediaRecorder.isTypeSupported(m)) || "";
  const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  const chunks = []; const t0 = Date.now();
  S.rec = { rec, stream, cancel: false, ctx };
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  rec.onstop = () => {
    stream.getTracks().forEach(t => t.stop());
    clearInterval(S.rec?.iv);
    const cancel = S.rec?.cancel; S.rec = null;
    const b = document.getElementById(idBtn); if (b) { b.classList.remove("recording"); b.textContent = "Grabar audio"; }
    if (cancel || !chunks.length || ctx.cerrado) return;
    const type = (rec.mimeType || mime || "audio/webm").split(";")[0];
    const blob = new Blob(chunks, { type });
    const ext = /mp4/.test(type) ? "m4a" : "webm";
    addAudio(new File([blob], `grabacion_${new Date().toTimeString().slice(0, 5).replace(":", "")}.${ext}`, { type }),
      { blob, type, formato: formatoDe(rec.mimeType || mime), ext }, ctx);
  };
  rec.start(1000);
  btn.classList.add("recording");
  const tick = () => { btn.textContent = `Parar · ${mmss((Date.now() - t0) / 1000)}`; };
  tick(); S.rec.iv = setInterval(tick, 500);
}
function pararGrabacion(cancel) {
  if (!S.rec) return;
  S.rec.cancel = cancel;
  try { S.rec.rec.stop(); } catch { S.rec.stream.getTracks().forEach(t => t.stop()); S.rec = null; }
}

function borrarAsset(f) {
  if (!f?.path) return;
  S.sb.storage.from(BUCKET).remove([f.path]).catch(() => {});
}

async function traerArchivo(f) {
  const u = f.localUrl || (/^blob:/.test(S.urls.get(f.path) || "") ? S.urls.get(f.path) : null);
  if (u) { try { return await (await fetch(u)).blob(); } catch {} }
  if (S.pendArch.has(f.path)) { const a = await idbGet("archivos", f.path).catch(() => null); if (a) return a.blob; }
  const { data, error } = await S.sb.storage.from(BUCKET).download(f.path);
  if (error || !data) throw new Error("archivo");
  return data;
}

/* ---------- dictado (reconocimiento de voz del navegador) ---------- */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
function micBtn(key) {
  if (!SR || S.dictOff || S.readOnly) return null;
  return h("button", { type: "button", class: "mic", dataset: { mic: key }, onclick: () => toggleDict(key) }, h("span", { class: "dot" }), h("span", { class: "ml" }, "Dictar"));
}
function setupDictation() { /* se crea un reconocedor nuevo en cada dictado */ }
function pararDictado() { try { S.dict?.stop(); } catch {} }
function toggleDict(key) {
  if (S.dictState !== "idle") {
    const same = S.dictKey === key;
    pararDictado();
    if (!same) toast("Dictado detenido. Pulsa de nuevo para dictar aquí.");
    return;
  }
  const r = new SR();
  r.lang = "es-ES"; r.continuous = true; r.interimResults = true;
  S.dict = r; S.dictKey = key; S.dictState = "starting"; syncMics();
  const live = () => document.querySelector(`[data-live="${CSS.escape(key)}"]`);
  r.onstart = () => { S.dictState = "listening"; syncMics(); };
  r.onresult = (ev) => {
    let interim = "";
    for (let i = ev.resultIndex; i < ev.results.length; i++) {
      const res = ev.results[i], text = res[0].transcript;
      if (res.isFinal) {
        const ta = document.querySelector(`[data-field="${CSS.escape(key)}"]`);
        if (ta && text.trim()) {
          ta.value = ta.value.replace(/\s+$/, "") + (ta.value.trim() ? " " : "") + text.trim();
          ta.dispatchEvent(new Event("input", { bubbles: true })); ta.scrollTop = ta.scrollHeight;
        }
      } else interim += text;
    }
    const el = live(); if (el) el.textContent = interim;
  };
  r.onerror = (e) => {
    if (e.error === "not-allowed" || e.error === "service-not-allowed") { S.dictOff = true; toast("Sin permiso de micrófono. Puedes seguir escribiendo.", true); render(); }
    else if (e.error === "network") toast("El dictado necesita conexión a internet.", true);
    else if (e.error !== "no-speech" && e.error !== "aborted") toast("El dictado no está disponible ahora.", true);
  };
  r.onend = () => {
    S.dictState = "idle"; S.dictKey = null; S.dict = null;
    document.querySelectorAll("[data-live]").forEach(el => el.textContent = "");
    syncMics();
  };
  try { r.start(); } catch { S.dictState = "idle"; S.dictKey = null; syncMics(); toast("No se pudo iniciar el dictado.", true); }
}
function syncMics() {
  document.querySelectorAll("[data-mic]").forEach(b => {
    const on = S.dictState !== "idle" && b.dataset.mic === S.dictKey;
    b.classList.toggle("on", on);
    b.querySelector(".ml").textContent = on ? (S.dictState === "listening" ? "Escuchando · parar" : "Un momento…") : "Dictar";
  });
}

/* ---------- acta ---------- */
function apuntesPorFase(o = curObra(), lista = apuntesOrden()) {
  const map = new Map();
  for (const f of fasesDe(o)) map.set(f, []);
  for (const a of lista) { const f = a.fase || "Otros"; if (!map.has(f)) map.set(f, []); map.get(f).push(a); }
  return [...map].filter(([, l]) => l.length);
}

function renderActaFases() {
  const box = document.getElementById("actaFases");
  if (!box) return;
  const v = curVisita(); if (!v) return;
  const grupos = apuntesPorFase();
  if (!grupos.length) { box.replaceChildren(h("p", { class: "empty", style: "padding:16px 0" }, "Añade apuntes para preparar el acta.")); return; }
  const red = { ...(v.redaccion || {}), ...(S.visitaQueue.redaccion || {}) };
  const focused = document.activeElement?.dataset?.acta;
  const existing = new Map([...box.querySelectorAll("textarea[data-acta]")].map(t => [t.dataset.acta, t]));
  box.replaceChildren(...grupos.map(([fase, list], i) => {
    const r = redFase(red, fase);
    // Si hay fotos en varios apuntes de la fase (y no se redactó antes la fase entera), se redacta apunte a apunte:
    // así cada texto conserva sus fotos debajo en el acta.
    const bq = tienePlano(r) ? [] : bloquesApuntes(list);
    const porApunte = bq.length > 1;
    const grupo = (lista, rr, ctx) => {
      // "Otros" va en el acta como lista, sin deficiencia/subsanación/nota
      return (esOtros(fase) ? CAMPOS_ASUNTO.slice(0, 1) : CAMPOS_ASUNTO).map(([campo, etiqueta]) => {
        const key = fase + "\u0001" + (ctx ? ctx.key + "\u0001" : "") + campo, fkey = `acta:${fase}:${ctx ? ctx.key + ":" : ""}${campo}`;
        let ta = existing.get(key);
        if (!ta) {
          ta = h("textarea", { class: campo === "descripcion" ? null : "corto", dataset: { acta: key, field: fkey }, disabled: S.readOnly, "aria-label": `${etiqueta} · ${fase}`,
            placeholder: (() => { const t = lista.map(a => partesNota(a.nota)[campo]).filter(Boolean).join("\n"); return t || (campo === "descripcion" ? "(apuntes sin texto)" : "Vacío: no saldrá en el acta."); })() });
          ta.addEventListener("input", () => {
            const cur = { ...(curVisita()?.redaccion || {}), ...(S.visitaQueue.redaccion || {}) };
            const rf = redFase(cur, fase);
            cur[fase] = ctx ? { ...rf, bl: { ...(rf.bl || {}), [ctx.key]: { ...(rf.bl?.[ctx.key] || {}), [campo]: ta.value } } } : { ...rf, [campo]: ta.value };
            queueVisita({ redaccion: cur });
          });
        }
        if (focused !== key && !("redaccion" in S.visitaQueue)) ta.value = rr[campo] || "";
        return [h("div", { class: "lblrow" }, h("span", { class: "lbl sub" }, etiqueta), S.readOnly ? null : micBtn(fkey)), h("div", { class: "live", dataset: { live: fkey } }), ta];
      });
    };
    const campos = porApunte
      ? bq.map((b, j) => {
        const nf = b.list.reduce((n, a) => n + (a.fotos || []).length, 0);
        const rf = r.bl?.[b.key] || {};
        const hoy = b.list.map(a => (partesNota(a.nota).descripcion || "").split("\n")[0]).filter(Boolean).join(" · ");
        return h("div", { class: "bloque-acta" },
          h("div", { class: "bq-cab" }, `Apunte${b.list.length > 1 ? "s" : ""} ${fmtHora(b.list[b.list.length - 1].ts)}`, nf ? h("small", null, ` · ${nf} foto${nf === 1 ? "" : "s"} debajo de este texto`) : null),
          hoy ? h("div", { class: "hint", text: hoy.length > 110 ? hoy.slice(0, 110) + "…" : hoy }) : null,
          grupo(b.list, rf, { key: b.key }));
      })
      : grupo(list, r, null);
    const nf = list.reduce((s, a) => s + (a.fotos || []).length, 0);
    return h("div", { class: "fase-acta" },
      h("div", { class: "fh" }, `${i + 1}. ${fase}`, h("small", null, `${list.length} apunte${list.length === 1 ? "" : "s"}${nf ? ` · ${nf} foto${nf === 1 ? "" : "s"}` : ""}`)),
      campos);
  }));
  syncMics();
}

async function redactarIA() {
  const btn = document.getElementById("btnRedactar");
  const grupos = apuntesPorFase();
  if (!grupos.length) { toast("Añade apuntes antes de redactar.", true); return; }
  const o = curObra(), v = curVisita();
  btn.disabled = true; btn.textContent = "Redactando…";
  const material = grupos.map(([fase, list]) => ({ fase, apuntes: list.map(a => (a.nota || "").trim() || "(apunte sin texto, solo foto o audio)") }));
  try {
    const { data, error } = await S.sb.functions.invoke("redactar", { body: { obra: o?.nombre || "", fecha: fmtFecha(v?.fecha), estado: v?.estado || "", material } });
    if (error) { let code = ""; try { code = (await error.context?.json?.())?.error; } catch {} throw { code }; }
    const res = data?.redaccion;
    if (!res || typeof res !== "object") throw { code: "invalid_json" };
    const cur = { ...(v.redaccion || {}), ...(S.visitaQueue.redaccion || {}) };
    let n = 0;
    for (const [fase] of grupos) if (typeof res[fase] === "string" && res[fase].trim()) { cur[fase] = { ...redFase(cur, fase), descripcion: res[fase].trim() }; n++; }
    queueVisita({ redaccion: cur }); flushVisita();
    document.querySelectorAll("textarea[data-acta]").forEach(t => { const [f, c] = t.dataset.acta.split("\u0001"); const val = redFase(cur, f)[c]; if (val != null) t.value = val; });
    toast(n ? "Acta redactada. Revísala antes de descargarla." : "No se pudo redactar ningún apartado.", !n);
  } catch (e) {
    toast(e?.code === "not_granted" ? "Tu usuario no puede usar la redacción con IA." : e?.code === "rate_limited" ? "Demasiadas peticiones. Espera un momento." : e?.code === "sin_clave" ? "La redacción con IA no está configurada todavía." : "No se pudo redactar el acta. Inténtalo de nuevo.", true);
  }
  btn.disabled = false; btn.textContent = "Redactar con IA";
}

function textoActa() {
  const o = curObra(), v = curVisita();
  const vv = { ...v, ...S.visitaQueue };
  const red = { ...(v.redaccion || {}), ...(S.visitaQueue.redaccion || {}) };
  const linea = (r) => [r.label && r.label + ":", r.nombre, r.nif && "NIF: " + r.nif, r.col && "COL: " + r.col].filter(Boolean).join(" ");
  const L = ["ACTA DE VISITA DE OBRA", "nos arquitectura", "", `Fecha: ${fmtFecha(vv.fecha)}${vv.horario ? "   Horario: " + vv.horario : ""}`, "", "DATOS DE LA OBRA"];
  [["Obras en curso", o.nombre], ["Emplazamiento", o.emplazamiento], ["Licencia de obra", o.licencia]].forEach(([l, x]) => { if (x) L.push(`${l}: ${x}`); });
  ROLES.forEach(([l, k]) => personasRol(o, k).forEach(p => L.push(linea({ ...p, label: l }))));
  const as = asistentesModelo(o, vv);
  const filas = [...as.obra, ...as.df, ...as.otros].filter(r => r.nombre);
  if (filas.length) L.push("", "ASISTENTES", ...filas.map(linea));
  if (vv.estado) L.push("", "DESCRIPCIÓN DEL ESTADO DE LA OBRA", vv.estado);
  L.push("", "ASUNTOS TRATADOS DURANTE LA VISITA DE OBRA");
  apuntesPorFase().forEach(([fase, list]) => {
    L.push("", fase.toUpperCase());
    for (const bq of bloquesFase(fase, list, red)) {
      const m = faseModelo(fase, bq.list, red, bq.r);
      L.push(...m.cuerpo);
      [["DEFICIENCIA", "deficiencia"], ["SUBSANACIÓN", "subsanacion"], ["NOTA", "nota"]].forEach(([l, k]) => { if (m[k].length) L.push(`${l}: ${m[k].join("\n")}`); });
    }
  });
  return L.join("\n");
}

function copiarActa() {
  const t = textoActa();
  const fallback = () => {
    const ta = h("textarea", { value: t, readonly: true, style: "min-height:60vh" });
    const lb = document.getElementById("lightbox");
    lb.replaceChildren(h("div", { class: "imgw" }, ta), h("div", { class: "bar" }, h("button", { class: "btn", onclick: closeLightbox }, "Cerrar")));
    lb.hidden = false; ta.select();
  };
  try { navigator.clipboard.writeText(t).then(() => toast("Texto del acta copiado"), fallback); } catch { fallback(); }
}

/* Logo para PDF y Word */
let logoP;
function logoDoc() {
  logoP ||= fetch("logo-doc.png").then(r => r.ok ? r.blob() : null).then(b => b && new Promise(res => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = () => res(null); fr.readAsDataURL(b); })).catch(() => null);
  return logoP;
}

/* Tipografía del estudio (Stawix Sans Beam Body): su licencia web no está confirmada, así que los archivos NO están en el
   repositorio ni en la web pública. Viven en un almacén privado de Supabase (bucket "fuentes", solo lectura con sesión iniciada;
   ver supabase/fuentes.sql) y se descargan tras entrar. Se guardan en la caché del dispositivo para abrir sin red.
   Si no cargan, se sigue con Figtree (OFL) sin ningún fallo. */
const FUENTE_ESTUDIO = [["light", "300"], ["regular", "400"], ["medium", "500"], ["bold", "700"]];
const FUENTE_CACHE = "nos-fuentes-v1";
async function cargarFuenteEstudio() {
  if (S.fuenteEstudio || S.fuenteCargando || !S.sb) return;
  S.fuenteCargando = true;
  try {
    const cache = await caches.open(FUENTE_CACHE).catch(() => null);
    const bytes = {};
    for (const [n] of FUENTE_ESTUDIO) {
      const clave = "fuente-" + n;
      let buf = null;
      try { const hit = cache && await cache.match(clave); if (hit) buf = await hit.arrayBuffer(); } catch {}
      if (!buf && !S.sesionOffline && navigator.onLine) {
        try {
          const { data, error } = await S.sb.storage.from("fuentes").download(`stawix-${n}.ttf`);
          if (!error && data) { buf = await data.arrayBuffer(); cache?.put(clave, new Response(buf.slice(0))).catch(() => {}); }
        } catch {}
      }
      if (buf) bytes[n] = new Uint8Array(buf);
    }
    for (const [n, peso] of FUENTE_ESTUDIO) {
      if (!bytes[n]) continue;
      try { const ff = new FontFace("Stawix", bytes[n].slice().buffer, { weight: peso }); await ff.load(); document.fonts.add(ff); } catch { delete bytes[n]; }
    }
    if (bytes.light && bytes.regular) S.fuenteEstudio = bytes;
    if (bytes.regular) document.documentElement.classList.add("fuente-estudio");
  } catch {}
  S.fuenteCargando = false;
}

/* Tipografía en PDF y Word: Light para el texto, Regular para títulos y etiquetas.
   La del estudio si se ha podido cargar; si no, Figtree (licencia OFL). */
let fuentesP;
function fuentes() {
  if (S.fuenteEstudio) return Promise.resolve({ light: S.fuenteEstudio.light, normal: S.fuenteEstudio.regular, estudio: true });
  fuentesP ||= Promise.all(["300", "400"].map(w => fetch(`fonts/figtree-${w}.ttf`).then(r => r.ok ? r.arrayBuffer() : null))).then(([l, n]) => (l && n) ? { light: new Uint8Array(l), normal: new Uint8Array(n), estudio: false } : null).catch(() => null);
  return fuentesP;
}
function bytesBase64(u8) { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }

/* Contenido del acta (común a PDF y Word), siguiendo el modelo de acta del estudio.
   Lo que no esté en la app se deja en blanco para completarlo después en Word. */
const PIE_ESTUDIO = [["Pintor Sorolla, 22-09", "46002 · Valencia"], ["nos-arquitectura.com"], ["nos@nos-arquitectura.com", "627 283 053 · 665 335 398"]];
const ROLES_OBRA = [["Promotor", "promotor"], ["Proyectista", "proyectista"], ["Constructor", "constructor_obra"], ["Jefe de obra", "jefe_obra"]];
const ROLES_DF = [["Director de la obra", "director_obra"], ["Director de la ejecución de la obra", "director_ejecucion"], ["Coordinador de SyS en fase de ejecución", "coordinador_sys"]];
const sinAcentos = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

const ROLES = [...ROLES_OBRA, ...ROLES_DF];
const ROL_CORTO = { promotor: "Promotor", proyectista: "Proyectista", constructor_obra: "Constructor", jefe_obra: "Jefe de obra", director_obra: "Director de obra", director_ejecucion: "Director de ejecución", coordinador_sys: "Coordinador SyS" };

// Texto antiguo "Nombre Apellido NIF: 12345678-A COL: 123 (COACV)" → { nombre, nif, col }. Una persona por línea o separadas por ";".
function parsePersonas(txt) {
  return String(txt || "").split(/\r?\n|;|\s\/\s/).map(s => s.trim()).filter(Boolean).map(l => {
    const nif = /\bNIF\.?\s*:?\s*([0-9A-Z][0-9A-Z.\-]{4,14})/i.exec(l)?.[1] || "";
    const col = /\bCOL\.?\s*:?\s*(.+?)(?=\s+NIF\b|$)/i.exec(l)?.[1]?.trim() || "";
    const nombre = l.split(/\b(?:NIF|COL)\b/i)[0].replace(/[\s,;·|–-]+$/, "").trim();
    return { nombre, nif, col };
  });
}
function idPersona(nombre) { return "p-" + sinAcentos(nombre).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60); }
// Personas de la obra: la lista guardada; en obras anteriores a la lista, las que salen de los textos de cada rol
// (con un id fijo derivado del nombre, para poder marcarlas como asistentes).
function personasDe(o) {
  if (Array.isArray(o?.personas) && o.personas.length) return o.personas;
  const mapa = new Map();
  for (const [, k] of ROLES) for (const p of parsePersonas(o?.[k])) {
    if (!p.nombre && !p.nif && !p.col) continue;
    const id = idPersona(p.nombre || p.nif || p.col), ya = mapa.get(id);
    if (ya) { if (!ya.roles.includes(k)) ya.roles.push(k); ya.nif ||= p.nif; ya.col ||= p.col; }
    else mapa.set(id, { id, nombre: p.nombre, nif: p.nif, col: p.col, roles: [k] });
  }
  return [...mapa.values()];
}
function personasRol(o, k) { return personasDe(o).filter(p => (p.roles || []).includes(k)); }
function textoRol(lista, k) { return lista.filter(p => (p.roles || []).includes(k)).map(p => [p.nombre, p.nif && "NIF: " + p.nif, p.col && "COL: " + p.col].filter(Boolean).join(" ")).join("; "); }
function filasRol(label, lista) {
  return lista.length ? lista.map((p, i) => ({ nombre: p.nombre, nif: p.nif, col: p.col, label: i ? "" : label })) : [{ label, nombre: "", nif: "", col: "" }];
}
// Asistentes: las personas marcadas en la visita y, en visitas antiguas, las que aparecen por su nombre en el texto.
function asistentesModelo(o, v) {
  const lista = personasDe(o);
  const ids = new Set(Array.isArray(v.asistentes_ids) ? v.asistentes_ids : []);
  const lineas = String(v.asistentes || "").split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const usadas = new Set();
  for (const p of lista) {
    if (!p.nombre) continue;
    const i = lineas.findIndex(l => sinAcentos(l).includes(sinAcentos(p.nombre)));
    if (i >= 0) { ids.add(p.id); usadas.add(i); }
  }
  const presentes = lista.filter(p => ids.has(p.id));
  const de = (k) => presentes.filter(p => (p.roles || []).includes(k));
  const obra = ROLES_OBRA.flatMap(([l, k]) => filasRol(l, de(k)));
  const df = ROLES_DF.flatMap(([l, k]) => filasRol(l, de(k)));
  const otros = [...presentes.filter(p => !(p.roles || []).length), ...lineas.filter((_, i) => !usadas.has(i)).map(l => ({ nombre: l, nif: "", col: "" }))]
    .map((p, i) => ({ nombre: p.nombre, nif: p.nif || "", col: p.col || "", label: i ? "" : "Otros asistentes" }));
  return { obra, df, otros };
}
// Apartados de cada asunto (fase). En visitas antiguas la redacción es un texto: cuenta como descripción.
const CAMPOS_ASUNTO = [["descripcion", "Descripción"], ["deficiencia", "Deficiencia"], ["subsanacion", "Subsanación"], ["nota", "Nota"]];
function redFase(red, fase) { const r = red?.[fase]; return !r ? {} : typeof r === "string" ? { descripcion: r } : r; }
// Texto escrito a mano para toda la fase (sin contar la redacción por apunte)
function tienePlano(r) { return typeof r === "string" ? !!r.trim() : !!r && typeof r === "object" && Object.values(r).some(t => typeof t === "string" && t.trim()); }
function tieneTexto(r) { return tienePlano(r) || (!!r && typeof r === "object" && !!r.bl && Object.values(r.bl).some(tienePlano)); }
// Si la descripción está vacía se usan los apuntes. Las líneas que empiezan por "Deficiencia:", "Subsanación:" o "Nota:"
// van a su apartado, salvo que ese apartado se haya escrito aparte.
function faseModelo(fase, list, red, rBloque) {
  const r = rBloque || redFase(red, fase);
  const ap = list.map(a => partesNota(a.nota));
  const rd = r.descripcion?.trim() ? partesNota(r.descripcion) : null;
  const lineas = (t) => String(t || "").split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  const m = { cuerpo: rd ? lineas(rd.descripcion) : ap.flatMap(p => lineas(p.descripcion)) };
  // Cada apartado: lo escrito al revisar el acta o, si está vacío, lo de todos los apuntes de la fase
  for (const k of ["deficiencia", "subsanacion", "nota"]) m[k] = typeof r[k] === "string" && r[k].trim() ? lineas(r[k]) : [...(rd ? lineas(rd[k]) : []), ...ap.flatMap(p => lineas(p[k]))];
  return m;
}
// Bloques de una fase: cada apunte con fotos cierra un bloque, así sus fotos quedan justo debajo de su texto
// (los apuntes sin fotos que le preceden van en el mismo bloque). La clave de un bloque es el id de su último apunte.
function bloquesApuntes(list) {
  const bl = []; let cur = [];
  for (const a of list) { cur.push(a); if ((a.fotos || []).length) { bl.push(cur); cur = []; } }
  if (cur.length) bl.push(cur);
  return bl.map(l => ({ list: l, key: String(l[l.length - 1].id) }));
}
// Fase redactada a mano entera (formato anterior): no se sabe qué párrafo es de qué apunte, así que cada apunte con fotos
// se asocia al párrafo que más se le parece (palabras en común). Nunca se pierde ni se reordena texto: los párrafos salen
// todos y en su orden; solo se decide detrás de cuál van las fotos. Lo que no se reconoce va al final, como antes.
const _palabras = (t) => new Set(sinAcentos(String(t || "")).toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 4));
function repartirRedactada(list, r) {
  const todo = [{ list, key: null, r }];
  const rd = partesNota(r.descripcion || "");
  const parrafos = String(rd.descripcion || "").split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  const bloques = bloquesApuntes(list).filter(b => b.list.some(a => (a.fotos || []).length));
  if (!parrafos.length || !bloques.length) return todo;
  const pp = parrafos.map(_palabras);
  const enlaces = []; // { idx de párrafo, bloque }
  const sinEnlace = [];
  for (const b of bloques) {
    const bw = _palabras(b.list.map(a => partesNota(a.nota).descripcion).join(" "));
    let mejor = -1, mejorS = 0;
    if (bw.size) pp.forEach((w, i) => { let c = 0; bw.forEach(x => { if (w.has(x)) c++; }); const sc = c / bw.size; if (sc > mejorS) { mejorS = sc; mejor = i; } });
    if (mejor >= 0 && mejorS >= 0.3) enlaces.push({ idx: mejor, b }); else sinEnlace.push(b);
  }
  if (!enlaces.length) return todo;
  enlaces.sort((a, c) => a.idx - c.idx);
  const out = []; let desde = 0;
  for (const e of enlaces) {
    out.push({ list: [], fotos: e.b.list, key: null, r: { descripcion: parrafos.slice(desde, e.idx + 1).join("\n") } });
    desde = Math.max(desde, e.idx + 1);
  }
  // Resto del texto, lo escrito como "Deficiencia:", "Subsanación:" o "Nota:" dentro de la descripción, los apartados
  // escritos aparte y las fotos que no se supo colocar: todo al final, una sola vez
  const rest = [...parrafos.slice(desde), ...[["Deficiencia", "deficiencia"], ["Subsanación", "subsanacion"], ["Nota", "nota"]].flatMap(([l, k]) => String(rd[k] || "").split(/\r?\n/).filter(Boolean).map(x => `${l}: ${x}`))];
  out.push({ list: [], fotos: sinEnlace.flatMap(b => b.list), key: null, r: { ...r, descripcion: rest.join("\n") } });
  return out;
}
// Bloques para el documento, cada uno con su redacción: la de ese bloque (escrita en "Revisar acta" apunte a apunte).
// Las actas ya redactadas a mano para toda la fase (formato anterior) siguen igual: un solo bloque y las fotos al final.
function bloquesFase(fase, list, red) {
  const r = redFase(red, fase);
  if (tienePlano(r)) return repartirRedactada(list, r);
  return bloquesApuntes(list).map(b => ({ ...b, r: r.bl?.[b.key] || {} }));
}
// Lo que no se sabe no se inventa: "XXX" para completarlo en Word.
const XXX = "XXX";
function horarioActa(hh) { const t = String(hh || "").trim(); return !t ? XXX : /[–-]\s*$/.test(t) ? t.replace(/\s*[–-]\s*$/, " – " + XXX) : t; }
function fechaActa(iso) { return iso ? fmtFecha(iso) : XXX; }
const TXT_LUGAR_FECHA = `En ${XXX} a ${XXX}.`;
function esOtros(fase) { return sinAcentos(fase).trim() === "otros"; }
const TXT_DILIGENCIA = "Para hacer constar que el Promotor queda enterado del contenido de la presente Acta y da su conformidad.";

/* Fotos: filas a la misma altura que ocupan el ancho, sin recortar.
   En cada fila caben 1, 2 o 3 fotos: se elige la cantidad cuya altura queda más cerca de la ideal
   (las verticales tienden a ir de tres en tres y las horizontales de dos en dos). */
function filasFotos(proporciones, ancho, hueco, alto, maxN = 3) {
  const n = proporciones.length;
  const fila = (i, k) => {
    const suma = proporciones.slice(i, i + k).reduce((x, y) => x + y, 0);
    const hh = (ancho - hueco * (k - 1)) / suma;
    // Coste: lo lejos que queda de la altura ideal (las filas demasiado altas se limitan, pero penalizan)
    return { k, hh, coste: Math.abs(Math.log(hh / alto)) * (hh > alto * 1.2 ? 1.5 : 1) };
  };
  // Reparto óptimo de todas las fotos (no fila a fila), para no dejar una foto suelta al final
  const mejor = Array(n + 1).fill(null); mejor[n] = { total: 0 };
  for (let i = n - 1; i >= 0; i--) {
    for (let k = 1; k <= maxN && i + k <= n; k++) {
      const f = fila(i, k), total = f.coste + mejor[i + k].total;
      if (!mejor[i] || total < mejor[i].total) mejor[i] = { total, f };
    }
  }
  const filas = [];
  for (let i = 0; i < n; i += mejor[i].f.k) {
    const { k, hh: h0 } = mejor[i].f;
    const hh = Math.min(h0, alto * 1.2); // una fila que quedaría muy alta se limita y se centra
    const anchos = proporciones.slice(i, i + k).map(x => x * hh);
    filas.push({ desde: i, hasta: i + k, alto: hh, anchos, total: anchos.reduce((x, y) => x + y, 0) + hueco * (k - 1) });
  }
  return filas;
}
async function fotosDe(list) {
  const out = [];
  for (const f of list.flatMap(a => a.fotos || [])) { const im = await imgData(f); if (im && im.w && im.h) out.push(im); }
  return out;
}
const FOTO_ALTO = 62, FOTO_HUECO = 3; // mm

/* PDF */
function loadJsPDF() { return loadScript("vendor/jspdf.umd.min.js", () => window.jspdf); }
/* ---------- anotaciones sobre fotos ----------
   La foto original no se toca. Las anotaciones van dentro del propio dato de la foto (fotos[].notas, en la misma columna
   jsonb de siempre, sin cambios en Supabase) con coordenadas relativas (0 a 1) para que valgan a cualquier tamaño:
   { t:"p", c, w, pts:[[x,y]...] } trazo · { t:"a", c, w, x1,y1,x2,y2 } flecha · { t:"x", c, s, x, y, txt } texto. */
const NOTA_COLORES = ["#e53935", "#fdd835", "#1e88e5", "#111111", "#ffffff"];
const NOTA_GROSOR = 0.006, NOTA_TEXTO = 0.04;
const notasDe = (f) => (Array.isArray(f?.notas) ? f.notas.filter(n => n && typeof n === "object") : []);
const conNotas = (f) => ({ path: f.path, ...(notasDe(f).length ? { notas: notasDe(f) } : {}) }); // lo que se guarda de cada foto
function dibujarNotas(g, notas, W, H) {
  for (const n of notas || []) {
    const lw = Math.max(2, (n.w || NOTA_GROSOR) * W);
    g.strokeStyle = g.fillStyle = n.c || NOTA_COLORES[0]; g.lineCap = g.lineJoin = "round"; g.lineWidth = lw;
    if (n.t === "p" && Array.isArray(n.pts) && n.pts.length) {
      g.beginPath();
      n.pts.forEach(([x, y], i) => { if (i) g.lineTo(x * W, y * H); else g.moveTo(x * W, y * H); });
      if (n.pts.length === 1) g.lineTo(n.pts[0][0] * W + 0.1, n.pts[0][1] * H);
      g.stroke();
    } else if (n.t === "a") {
      const x1 = n.x1 * W, y1 = n.y1 * H, x2 = n.x2 * W, y2 = n.y2 * H, ang = Math.atan2(y2 - y1, x2 - x1), cab = Math.max(lw * 4, 0.03 * W);
      g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2 - Math.cos(ang) * cab * 0.6, y2 - Math.sin(ang) * cab * 0.6); g.stroke();
      g.beginPath(); g.moveTo(x2, y2);
      g.lineTo(x2 - cab * Math.cos(ang - 0.5), y2 - cab * Math.sin(ang - 0.5));
      g.lineTo(x2 - cab * Math.cos(ang + 0.5), y2 - cab * Math.sin(ang + 0.5)); g.closePath(); g.fill();
    } else if (n.t === "x" && n.txt) {
      const fs = Math.max(10, (n.s || NOTA_TEXTO) * W);
      g.font = `700 ${fs}px Stawix, Figtree, system-ui, sans-serif`; g.textBaseline = "top"; g.lineWidth = Math.max(2, fs / 6);
      const claro = /^#(fff|ffffff|fdd835)$/i.test(n.c || "");
      String(n.txt).split("\n").forEach((l, i) => { g.strokeStyle = claro ? "#000" : "#fff"; g.strokeText(l, n.x * W, n.y * H + i * fs * 1.15); g.fillText(l, n.x * W, n.y * H + i * fs * 1.15); });
    }
  }
}
// Foto con sus anotaciones dibujadas encima (solo para verla o para el documento; el archivo original no cambia)
const _anotadas = new Map();
async function fotoAnotada(f, max) {
  const key = f.path + "|" + max + "|" + JSON.stringify(notasDe(f));
  if (_anotadas.has(key)) return _anotadas.get(key);
  const url = URL.createObjectURL(await traerArchivo(f));
  try {
    const im = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = url; });
    const sc = Math.min(1, max / Math.max(im.naturalWidth, im.naturalHeight));
    const c = document.createElement("canvas"); c.width = Math.round(im.naturalWidth * sc); c.height = Math.round(im.naturalHeight * sc);
    const g = c.getContext("2d"); g.drawImage(im, 0, 0, c.width, c.height); dibujarNotas(g, notasDe(f), c.width, c.height);
    const out = c.toDataURL("image/jpeg", 0.85); _anotadas.set(key, out); return out;
  } finally { URL.revokeObjectURL(url); }
}
// <img> que se cambia por la versión con anotaciones cuando la foto las tiene
function imgFoto(f, props, max = 480) {
  const im = h("img", { ...props, src: src(f) });
  if (notasDe(f).length) fotoAnotada(f, max).then(u => { im.src = u; }).catch(() => {});
  return im;
}

// Editor: dibujar a mano, flechas y texto sobre la foto. Llama a alGuardar(notas) con la lista completa.
function editarNotas(f, alGuardar) {
  let notas = notasDe(f).map(n => JSON.parse(JSON.stringify(n)));
  let herr = "p", color = NOTA_COLORES[0], actual = null;
  const cv = h("canvas", { class: "anot-cv" });
  const im = new Image(); let W = 0, H = 0;
  const pintar = () => {
    if (!W) return;
    const g = cv.getContext("2d"); g.clearRect(0, 0, cv.width, cv.height); g.drawImage(im, 0, 0, cv.width, cv.height);
    dibujarNotas(g, actual ? [...notas, actual] : notas, cv.width, cv.height);
  };
  const medir = () => {
    if (!im.naturalWidth) return;
    const zona = cv.parentElement.getBoundingClientRect();
    const sc = Math.min(zona.width / im.naturalWidth, zona.height / im.naturalHeight), dpr = window.devicePixelRatio || 1;
    W = Math.round(im.naturalWidth * sc); H = Math.round(im.naturalHeight * sc);
    cv.style.width = W + "px"; cv.style.height = H + "px"; cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); pintar();
  };
  const punto = (e) => { const r = cv.getBoundingClientRect(); return [Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), Math.min(1, Math.max(0, (e.clientY - r.top) / r.height))]; };
  const pedirTexto = (x, y, e) => {
    const r = cv.getBoundingClientRect(), z = cv.parentElement.getBoundingClientRect();
    const inp = h("input", { class: "anot-txt", type: "text", placeholder: "Escribe y pulsa Intro", style: `left:${Math.min(r.left - z.left + x * r.width, z.width - 180)}px;top:${r.top - z.top + y * r.height}px;color:${color}` });
    let hecho = false;
    const fin = (ok) => { if (hecho) return; hecho = true; const t = inp.value.trim(); inp.remove(); if (ok && t) { notas.push({ t: "x", c: color, s: NOTA_TEXTO, x, y, txt: t }); pintar(); } };
    inp.addEventListener("keydown", (ev) => { if (ev.key === "Enter") fin(true); else if (ev.key === "Escape") fin(false); });
    inp.addEventListener("blur", () => fin(true));
    cv.parentElement.appendChild(inp); setTimeout(() => inp.focus(), 0);
  };
  cv.style.touchAction = "none";
  cv.addEventListener("pointerdown", (e) => {
    const [x, y] = punto(e);
    if (herr === "x") { e.preventDefault(); pedirTexto(x, y, e); return; }
    cv.setPointerCapture(e.pointerId);
    actual = herr === "p" ? { t: "p", c: color, w: NOTA_GROSOR, pts: [[x, y]] } : { t: "a", c: color, w: NOTA_GROSOR, x1: x, y1: y, x2: x, y2: y };
    pintar();
  });
  cv.addEventListener("pointermove", (e) => {
    if (!actual) return; const [x, y] = punto(e);
    if (actual.t === "p") actual.pts.push([x, y]); else { actual.x2 = x; actual.y2 = y; }
    pintar();
  });
  const soltar = () => {
    if (!actual) return;
    const corto = actual.t === "a" && Math.hypot(actual.x2 - actual.x1, actual.y2 - actual.y1) < 0.02;
    if (!corto) notas.push(actual);
    actual = null; pintar();
  };
  cv.addEventListener("pointerup", soltar); cv.addEventListener("pointercancel", () => { actual = null; pintar(); });
  const cerrar = () => { ov.remove(); document.removeEventListener("keydown", tecla); window.removeEventListener("resize", medir); };
  const tecla = (e) => { if (e.key === "Escape" && !document.querySelector(".anot-txt")) cerrar(); };
  const hbtn = (k, txt) => h("button", { type: "button", class: "btn btn-secondary btn-sm", "data-h": k, onclick: () => { herr = k; marcar(); } }, txt);
  const barra = h("div", { class: "anot-bar" });
  const marcar = () => {
    barra.querySelectorAll("[data-h]").forEach(b => b.classList.toggle("on", b.dataset.h === herr));
    barra.querySelectorAll("[data-c]").forEach(b => b.classList.toggle("on", b.dataset.c === color));
  };
  barra.append(hbtn("p", "✎ Dibujar"), hbtn("a", "➚ Flecha"), hbtn("x", "T Texto"),
    ...NOTA_COLORES.map(c => h("button", { type: "button", class: "anot-col", "aria-label": "Color", "data-c": c, style: `background:${c}`, onclick: () => { color = c; marcar(); } })),
    h("button", { type: "button", class: "btn btn-secondary btn-sm", onclick: () => { notas.pop(); pintar(); } }, "Deshacer"),
    h("button", { type: "button", class: "btn btn-secondary btn-sm", onclick: () => { notas = []; pintar(); } }, "Borrar todo"));
  const ov = h("div", { class: "anot" }, h("div", { class: "anot-zona" }, cv), barra,
    h("div", { class: "bar" },
      h("button", { type: "button", class: "btn", onclick: cerrar }, "Cancelar"),
      h("button", { type: "button", class: "btn btn-primary", onclick: () => { cerrar(); alGuardar(notas); } }, "Aplicar")));
  document.body.appendChild(ov); marcar();
  document.addEventListener("keydown", tecla); window.addEventListener("resize", medir);
  im.onload = medir; im.onerror = () => { cerrar(); toast("No se pudo abrir la foto para anotarla.", true); };
  traerArchivo(f).then(b => { im.src = URL.createObjectURL(b); }).catch(() => im.onerror());
}

async function imgData(f) {
  let url;
  try { url = URL.createObjectURL(await traerArchivo(f)); } catch { return null; }
  return new Promise((res) => {
    const im = new Image();
    im.onload = () => {
      const sc = Math.min(1, 1200 / Math.max(im.naturalWidth, im.naturalHeight));
      const c = document.createElement("canvas"); c.width = Math.round(im.naturalWidth * sc); c.height = Math.round(im.naturalHeight * sc);
      const g = c.getContext("2d"); g.drawImage(im, 0, 0, c.width, c.height);
      dibujarNotas(g, notasDe(f), c.width, c.height); // las anotaciones solo se dibujan en el documento, el original no cambia
      URL.revokeObjectURL(url);
      try { res({ data: c.toDataURL("image/jpeg", 0.8), w: c.width, h: c.height }); } catch { res(null); }
    };
    im.onerror = () => { URL.revokeObjectURL(url); res(null); };
    im.src = url;
  });
}

async function construirPdf(o = curObra(), v = curVisita(), lista = apuntesOrden()) {
  await loadJsPDF();
  const red = { ...(v.redaccion || {}), ...(v.id === S.route.visitaId ? (S.visitaQueue.redaccion || {}) : {}) };
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ unit: "mm", format: "a4" });
  const fu = await fuentes();
  let FL = "helvetica", FR = "helvetica", SR = "bold";
  if (fu) {
    try {
      const nf = fu.estudio ? "Stawix" : "Figtree";
      doc.addFileToVFS(nf + "-Light.ttf", bytesBase64(fu.light)); doc.addFont(nf + "-Light.ttf", nf + "Light", "normal");
      doc.addFileToVFS(nf + "-Regular.ttf", bytesBase64(fu.normal)); doc.addFont(nf + "-Regular.ttf", nf, "normal");
      FL = nf + "Light"; FR = nf; SR = "normal";
    } catch {}
  }
  const W = 210, H = 297, ML = 20, CW = W - 2 * ML, TOP = 44, BOTTOM = 262;
  const TXT = [90, 90, 90], OSC = [30, 30, 30], GRIS = [155, 155, 155];
  const FS = 8;
  const lhDe = (size) => size * 0.3528 * 1.4;
  let y = TOP;
  const ensure = (hh) => { if (y + hh > BOTTOM) { doc.addPage(); y = TOP; } };
  const fuente = (f, size, color) => { if (f === "R") doc.setFont(FR, SR); else doc.setFont(FL, "normal"); doc.setFontSize(size); doc.setTextColor(...color); };
  const centrado = (txt, size, f, color, yy) => { fuente(f, size, color); doc.text(txt, W / 2, yy, { align: "center" }); };

  // Párrafo con tramos de distinto estilo, justificado (salvo la última línea) y con saltos de página.
  const parrafo = (segs, { size = FS, justify = true, indent = 0, after = 2.4, align } = {}) => {
    const items = [];
    for (const s of segs) String(s.t ?? "").split("\n").forEach((part, i) => {
      if (i) items.push({ br: true });
      part.split(/ +/).filter(Boolean).forEach(w => items.push({ w, f: s.f || "L", color: s.color || TXT }));
    });
    const maxW = CW - indent;
    fuente("L", size, TXT); const esp = doc.getTextWidth(" ");
    const lineas = []; let cur = [], curW = 0;
    for (const it of items) {
      if (it.br) { lineas.push({ it: cur, ult: true }); cur = []; curW = 0; continue; }
      fuente(it.f, size, it.color); it.ancho = doc.getTextWidth(it.w);
      if (cur.length && curW + esp + it.ancho > maxW) { lineas.push({ it: cur, ult: false }); cur = []; curW = 0; }
      curW += (cur.length ? esp : 0) + it.ancho; cur.push(it);
    }
    lineas.push({ it: cur, ult: true });
    const lh = lhDe(size);
    for (const ln of lineas) {
      ensure(lh);
      const tot = ln.it.reduce((s, i) => s + i.ancho, 0);
      const gap = justify && !ln.ult && ln.it.length > 1 ? (maxW - tot) / (ln.it.length - 1) : esp;
      let x = align === "center" ? ML + (CW - tot - esp * Math.max(0, ln.it.length - 1)) / 2 : ML + indent;
      for (const it of ln.it) { fuente(it.f, size, it.color); doc.text(it.w, x, y + lh * 0.75); x += it.ancho + gap; }
      y += lh;
    }
    y += after;
  };
  const titulo = (txt, before = 7, after = 3.5) => { y += before; ensure(lhDe(8.5) * 4); fuente("R", 8.5, OSC); doc.text(txt.toUpperCase(), ML, y + lhDe(8.5) * 0.75); y += lhDe(8.5) + after; };

  // Tabla de datos: etiqueta · nombre · NIF · COL (vacíos si no hay dato)
  const COLS = [ML, ML + 55, ML + 113, ML + 140], ANCH = [53, 56, 25, 30];
  const fila = (r, labelF = "R") => {
    const celdas = [r.label || "", r.nombre || "", r.nif ? "NIF: " + r.nif : "", r.col ? "COL: " + r.col : ""];
    fuente("L", FS, TXT);
    const partes = celdas.map((c, i) => doc.splitTextToSize(c, ANCH[i]));
    const lh = lhDe(FS), hh = Math.max(1, ...partes.map(p => p.length)) * lh;
    ensure(hh);
    partes.forEach((p, i) => { if (i === 0) fuente(labelF, FS, labelF === "R" ? OSC : TXT); else fuente("L", FS, TXT); p.forEach((ln, j) => doc.text(ln, COLS[i], y + lh * 0.75 + j * lh)); });
    y += hh + 0.3;
  };
  const filas = (rs, labelF) => rs.forEach(r => fila(r, labelF));
  const subtitulo = (txt) => { y += 4; ensure(lhDe(FS) * 3); fuente("R", FS, OSC); doc.text(txt, ML, y + lhDe(FS) * 0.75); y += lhDe(FS) + 0.3; };
  const hueco = () => { y += 4; };

  // Portada
  y = 50;
  centrado("ACTA DE VISITA DE OBRA", 10.5, "R", OSC, y);
  centrado(fechaActa(v.fecha), 9, "L", TXT, y + 5);
  centrado(horarioActa(v.horario), 7, "L", TXT, y + 10.5);
  y = 76;

  titulo("Datos de la obra", 0, 1.5);
  fila({ label: "Obras en curso", nombre: o.nombre });
  fila({ label: "Emplazamiento", nombre: o.emplazamiento });
  fila({ label: "Licencia de obra", nombre: o.licencia });
  hueco();
  ROLES_OBRA.forEach(([l, k], i) => { filas(filasRol(l, personasRol(o, k)), "R"); if (i === 1) hueco(); });
  subtitulo("Dirección facultativa");
  ROLES_DF.forEach(([l, k]) => filas(filasRol(l, personasRol(o, k)), "L"));

  const asis = asistentesModelo(o, v);
  titulo("Asistentes", 10, 1.5);
  filas(asis.obra, "R");
  subtitulo("Dirección facultativa");
  filas(asis.df, "L");
  if (asis.otros.length) { hueco(); filas(asis.otros, "R"); }

  titulo("Descripción del estado de la obra", 12, 3);
  String(v.estado || "").split(/\r?\n/).map(s => s.trim()).filter(Boolean).forEach(p => parrafo([{ t: p }]));

  // Asuntos tratados
  doc.addPage(); y = TOP + 6;
  titulo("Asuntos tratados durante la visita de obra", 0, 6);
  const grupos = apuntesPorFase(o, lista);
  const filasDe = (ims) => filasFotos(ims.map(im => im.w / im.h), CW, FOTO_HUECO, FOTO_ALTO);
  const fotosFase = (ims) => {
    if (!ims.length) return;
    y += 1;
    for (const fila of filasDe(ims)) {
      ensure(fila.alto + FOTO_HUECO);
      let x = ML + (CW - fila.total) / 2;
      ims.slice(fila.desde, fila.hasta).forEach((im, j) => { doc.addImage(im.data, "JPEG", x, y, fila.anchos[j], fila.alto); x += fila.anchos[j] + FOTO_HUECO; });
      y += fila.alto + FOTO_HUECO;
    }
    y += 2;
  };
  // Deficiencia, subsanación y nota solo salen si se han rellenado
  const etiqueta = (lab, vals, color = TXT, labColor = OSC) => vals.length && parrafo([{ t: lab + ":", f: "R", color: labColor }, { t: vals.join("\n"), color }]);
  let otros = null;
  for (const [fase, list] of grupos) {
    if (esOtros(fase)) { otros = [fase, list]; continue; }
    let primero = true;
    for (const bq of bloquesFase(fase, list, red)) {
      const m = faseModelo(fase, bq.list, red, bq.r);
      const ims = await fotosDe(bq.fotos || bq.list);
      // Que el título y el texto no queden en una página y las fotos en la siguiente
      if (ims.length) {
        fuente("L", FS, TXT);
        const extras = [["DEFICIENCIA", m.deficiencia], ["SUBSANACIÓN", m.subsanacion], ["NOTA", m.nota]].filter(([, v]) => v.length);
        const lineas = [...m.cuerpo, ...extras.map(([l, v]) => l + ": " + v.join(" "))].reduce((n, t) => n + doc.splitTextToSize(t, CW).length, 0);
        const alto = (primero ? 4 + lhDe(8.5) * 4 : 2) + lineas * lhDe(FS) + (m.cuerpo.length + extras.length) * 2.4 + filasDe(ims)[0].alto + 4;
        if (alto < BOTTOM - TOP) ensure(alto);
      }
      if (primero) titulo(fase, 4, 2.5); else y += 2;
      primero = false;
      m.cuerpo.forEach(p => parrafo([{ t: p }]));
      etiqueta("DEFICIENCIA", m.deficiencia);
      etiqueta("SUBSANACIÓN", m.subsanacion);
      etiqueta("NOTA", m.nota, GRIS, GRIS);
      fotosFase(ims);
    }
  }
  doc.addPage(); y = TOP + 6; // la última hoja (otros, firmas y diligencia) va siempre en página nueva
  titulo("Otros", 0, 2.5);
  if (otros) {
    for (const bq of bloquesFase(otros[0], otros[1], red)) {
      const m = faseModelo(otros[0], bq.list, red, bq.r);
      [...m.cuerpo, ...m.deficiencia, ...m.subsanacion, ...m.nota].forEach(p => {
        const vi = /^[-·•–]\s*/.test(p);
        if (vi || !bq.r.descripcion?.trim()) { ensure(lhDe(FS)); fuente("L", FS, TXT); doc.text("-", ML + 1.5, y + lhDe(FS) * 0.75); parrafo([{ t: p.replace(/^[-·•–]\s*/, "") }], { indent: 6, after: 1 }); }
        else parrafo([{ t: p }]);
      });
      fotosFase(await fotosDe(bq.fotos || bq.list));
    }
  }

  // Firmas
  const nombres = (k) => personasRol(o, k).map(p => p.nombre).filter(Boolean);
  y += 14; ensure(125); // todo el bloque de firmas, diligencia y promotores junto
  const firma = (label, ns, cx) => {
    fuente("L", FS, OSC);
    const lb = doc.splitTextToSize(label, CW / 2 - 6); lb.forEach((l, i) => doc.text(l, cx, y + i * lhDe(FS), { align: "center" }));
    fuente("L", FS, GRIS); ns.forEach((n, i) => doc.text(n, cx, y + (lb.length + i) * lhDe(FS), { align: "center" }));
    return (lb.length + ns.length) * lhDe(FS);
  };
  const c1 = ML + CW / 4, c2 = ML + 3 * CW / 4;
  y += 8;
  y += Math.max(firma("El Constructor", nombres("constructor_obra"), c1), firma("Los directores de Obra", nombres("director_obra"), c2)) + 24;
  y += Math.max(firma("El director de la Ejecución de la Obra", nombres("director_ejecucion"), c1), firma("El Coordinador de Seguridad y Salud en fase de ejecución", nombres("coordinador_sys"), c2)) + 26;
  parrafo([{ t: "Diligencia:", f: "R", color: OSC }, { t: TXT_DILIGENCIA }], { after: 9 });
  parrafo([{ t: TXT_LUGAR_FECHA }], { align: "center", justify: false, after: 9 });
  const prom = nombres("promotor");
  parrafo([{ t: prom.length === 1 ? "El promotor" : "Los promotores" }], { align: "center", justify: false, after: 18 });
  fuente("L", FS, TXT);
  if (prom.length === 1) doc.text(prom[0], W / 2, y, { align: "center" });
  else for (let i = 0; i < prom.length; i += 2) { ensure(lhDe(FS) * 2); doc.text(prom[i], ML, y); if (prom[i + 1]) doc.text(prom[i + 1], W - ML, y, { align: "right" }); y += 14; }

  // Logo y pie en todas las páginas
  const logo = await logoDoc();
  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    if (logo) { const lw = 17, lh = lw * 270 / 600; doc.addImage(logo, "PNG", (W - lw) / 2, 22, lw, lh); }
    else centrado("nos arquitectura", 10, "R", OSC, 27);
    fuente("L", 6.5, GRIS);
    const yp = H - 21, lp = 2.9;
    PIE_ESTUDIO[0].forEach((t, i) => doc.text(t, ML, yp + i * lp));
    PIE_ESTUDIO[1].forEach((t, i) => doc.text(t, W / 2, yp + i * lp, { align: "center" }));
    PIE_ESTUDIO[2].forEach((t, i) => doc.text(t, W - ML, yp + i * lp, { align: "right" }));
  }
  return doc.output("blob");
}

/* Word (.docx) editable, con la misma estructura que el PDF y los huecos listos para rellenar */
function loadDocx() { return loadScript("vendor/docx.min.js", () => window.docx); }

async function construirDocx(o = curObra(), v = curVisita(), lista = apuntesOrden()) {
  await loadDocx();
  const D = window.docx;
  const { Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, WidthType, AlignmentType, ImageRun, BorderStyle, Footer, Header, TableLayoutType } = D;
  const red = { ...(v.redaccion || {}), ...(v.id === S.route.visitaId ? (S.visitaQueue.redaccion || {}) : {}) };
  const fu = await fuentes();
  const FL = fu?.estudio ? "SansBeam Body Light" : fu ? "Figtree Light" : "Calibri Light", FR = fu?.estudio ? "SansBeam Body" : fu ? "Figtree" : "Calibri";
  const TXT = "5A5A5A", OSC = "1E1E1E", GRIS = "9B9B9B";
  const FS = 16; // 8 pt
  const ninguno = { style: BorderStyle.NONE, size: 0, color: "FFFFFF" };
  const sinBorde = { top: ninguno, bottom: ninguno, left: ninguno, right: ninguno, insideHorizontal: ninguno, insideVertical: ninguno };
  const L = (text, o2 = {}) => new TextRun({ text: String(text ?? ""), font: FL, size: o2.size || FS, color: o2.color || TXT });
  const R = (text, o2 = {}) => new TextRun({ text: String(text ?? ""), font: FR, size: o2.size || FS, color: o2.color || OSC });
  const P = (children, o2 = {}) => new Paragraph({ children, alignment: o2.align ?? AlignmentType.JUSTIFIED, spacing: { before: o2.before || 0, after: o2.after ?? 100, line: 276 }, indent: o2.indent, pageBreakBefore: o2.pageBreak, keepNext: o2.keepNext });
  const titulo = (txt, before = 360, o2 = {}) => P([R(txt.toUpperCase(), { size: 17 })], { before, after: 140, align: AlignmentType.LEFT, keepNext: true, ...o2 });
  const vacio = (after = 100) => P([L("")], { after });

  // Tablas de datos: 4 columnas fijas (170 mm)
  const ANCH = [3150, 2900, 1650, 1938];
  const celda = (run, w) => new TableCell({ width: { size: w, type: WidthType.DXA }, children: [new Paragraph({ spacing: { after: 20 }, children: [run] })] });
  const tabla = (rs, labelF = "R") => new Table({
    width: { size: 9638, type: WidthType.DXA }, columnWidths: ANCH, layout: TableLayoutType.FIXED, borders: sinBorde, margins: { left: 0, right: 80, top: 0, bottom: 0 },
    rows: rs.map(r => new TableRow({ children: [
      celda(labelF === "R" ? R(r.label || "") : L(r.label || ""), ANCH[0]),
      celda(L(r.nombre || ""), ANCH[1]),
      celda(L(r.nif ? "NIF: " + r.nif : ""), ANCH[2]),
      celda(L(r.col ? "COL: " + r.col : ""), ANCH[3])
    ] }))
  });
  const subtitulo = (txt) => P([R(txt)], { before: 200, after: 20, align: AlignmentType.LEFT, keepNext: true });

  const hijos = [
    P([R("ACTA DE VISITA DE OBRA", { size: 21 })], { before: 300, after: 20, align: AlignmentType.CENTER }),
    P([L(fechaActa(v.fecha), { size: 18 })], { after: 20, align: AlignmentType.CENTER }),
    P([L(horarioActa(v.horario), { size: 14 })], { after: 600, align: AlignmentType.CENTER }),
    titulo("Datos de la obra", 0),
    tabla([{ label: "Obras en curso", nombre: o.nombre }, { label: "Emplazamiento", nombre: o.emplazamiento }, { label: "Licencia de obra", nombre: o.licencia }]),
    vacio(),
    tabla(ROLES_OBRA.slice(0, 2).flatMap(([l, k]) => filasRol(l, personasRol(o, k)))),
    vacio(60),
    tabla(ROLES_OBRA.slice(2).flatMap(([l, k]) => filasRol(l, personasRol(o, k)))),
    subtitulo("Dirección facultativa"),
    tabla(ROLES_DF.flatMap(([l, k]) => filasRol(l, personasRol(o, k))), "L")
  ];
  const asis = asistentesModelo(o, v);
  hijos.push(titulo("Asistentes", 480), tabla(asis.obra), subtitulo("Dirección facultativa"), tabla(asis.df, "L"));
  if (asis.otros.length) hijos.push(vacio(60), tabla(asis.otros));
  hijos.push(titulo("Descripción del estado de la obra", 600));
  const est = String(v.estado || "").split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  (est.length ? est : [""]).forEach(p => hijos.push(P([L(p)])));

  // Asuntos tratados
  hijos.push(titulo("Asuntos tratados durante la visita de obra", 0, { pageBreak: true }));
  // Una tabla sin bordes por fila de fotos, centrada; en Word se pueden mover o cambiar de tamaño
  const fotosFase = async (list) => {
    const ims = Array.isArray(list) && list[0]?.data ? list : await fotosDe(list);
    if (!ims.length) return;
    const MM_PX = 96 / 25.4, MM_TW = 1440 / 25.4;
    const ANCHO = 170 - 0.5; // un poco menos que el texto para que Word no lo desborde
    for (const fila of filasFotos(ims.map(im => im.w / im.h), ANCHO, FOTO_HUECO, FOTO_ALTO)) {
      const anchosTw = fila.anchos.map((w, j) => Math.round((w + (j ? FOTO_HUECO : 0)) * MM_TW));
      hijos.push(new Table({
        alignment: AlignmentType.CENTER, layout: TableLayoutType.FIXED, borders: sinBorde,
        width: { size: anchosTw.reduce((a, b) => a + b, 0), type: WidthType.DXA }, columnWidths: anchosTw,
        rows: [new TableRow({ cantSplit: true, children: ims.slice(fila.desde, fila.hasta).map((im, j) => new TableCell({
          width: { size: anchosTw[j], type: WidthType.DXA },
          margins: { left: j ? Math.round(FOTO_HUECO * MM_TW) : 0, right: 0, top: 0, bottom: 0 },
          children: [new Paragraph({ spacing: { before: 0, after: 0 }, children: [new ImageRun({ type: "jpg", data: Uint8Array.from(atob(im.data.split(",")[1]), c => c.charCodeAt(0)),
            transformation: { width: Math.round(fila.anchos[j] * MM_PX), height: Math.round(fila.alto * MM_PX) } })] })]
        })) })]
      }));
      hijos.push(new Paragraph({ spacing: { before: 0, after: 0, line: 240 }, children: [new TextRun({ text: "", size: 8 })] }));
    }
  };
  const etiqueta = (lab, vals, gris, juntas) => {
    if (!vals.length) return; // solo si se ha rellenado
    const runs = [R(lab + ":", gris ? { color: GRIS } : {}), L(" ", gris ? { color: GRIS } : {})];
    vals.forEach((t, i) => { if (i) runs.push(new TextRun({ break: 1 })); runs.push(L(t, gris ? { color: GRIS } : {})); });
    hijos.push(P(runs, { after: 140, keepNext: juntas }));
  };
  let otros = null;
  for (const [fase, list] of apuntesPorFase(o, lista)) {
    if (esOtros(fase)) { otros = [fase, list]; continue; }
    let primero = true;
    for (const bq of bloquesFase(fase, list, red)) {
      const m = faseModelo(fase, bq.list, red, bq.r);
      const ims = await fotosDe(bq.fotos || bq.list), juntas = ims.length > 0; // el texto se mantiene con la primera fila de fotos
      if (primero) hijos.push(titulo(fase, 360));
      (m.cuerpo.length ? m.cuerpo : (primero ? [""] : [])).forEach(p => hijos.push(P([L(p)], { after: 140, keepNext: juntas })));
      primero = false;
      etiqueta("DEFICIENCIA", m.deficiencia, false, juntas);
      etiqueta("SUBSANACIÓN", m.subsanacion, false, juntas);
      etiqueta("NOTA", m.nota, true, juntas);
      await fotosFase(ims);
    }
  }
  hijos.push(titulo("Otros", 0, { pageBreak: true })); // la última hoja empieza en página nueva
  const vineta = (t) => P([L("-\t" + t)], { after: 40, indent: { left: 340, hanging: 340 } });
  if (otros) {
    for (const bq of bloquesFase(otros[0], otros[1], red)) {
      const m = faseModelo(otros[0], bq.list, red, bq.r);
      const items = [...m.cuerpo, ...m.deficiencia, ...m.subsanacion, ...m.nota];
      items.forEach(p => { if (/^[-·•–]\s*/.test(p) || !bq.r.descripcion?.trim()) hijos.push(vineta(p.replace(/^[-·•–]\s*/, ""))); else hijos.push(P([L(p)], { after: 140 })); });
      await fotosFase(await fotosDe(bq.fotos || bq.list));
    }
  } else hijos.push(vineta(""));

  // Firmas
  const nombres = (k) => personasRol(o, k).map(p => p.nombre).filter(Boolean);
  const firma = (label, ns, juntas) => new TableCell({ width: { size: 4819, type: WidthType.DXA }, children: [
    new Paragraph({ alignment: AlignmentType.CENTER, keepNext: juntas, spacing: { before: 1100, after: 0 }, children: [L(label, { color: OSC })] }),
    ...(ns.length ? ns : [""]).map(n => new Paragraph({ alignment: AlignmentType.CENTER, keepNext: juntas, spacing: { after: 0 }, children: [L(n, { color: GRIS })] }))
  ] });
  hijos.push(new Table({ width: { size: 9638, type: WidthType.DXA }, columnWidths: [4819, 4819], layout: TableLayoutType.FIXED, borders: sinBorde, rows: [
    new TableRow({ cantSplit: true, children: [firma("El Constructor", nombres("constructor_obra"), true), firma("Los directores de Obra", nombres("director_obra"), true)] }),
    new TableRow({ cantSplit: true, children: [firma("El director de la Ejecución de la Obra", nombres("director_ejecucion"), true), firma("El Coordinador de Seguridad y Salud en fase de ejecución", nombres("coordinador_sys"), true)] })
  ] }));
  const prom = nombres("promotor");
  hijos.push(
    P([R("Diligencia:"), L(" " + TXT_DILIGENCIA)], { before: 1300, after: 500, keepNext: true }),
    P([L(TXT_LUGAR_FECHA)], { align: AlignmentType.CENTER, after: 500, keepNext: true }),
    P([L(prom.length === 1 ? "El promotor" : "Los promotores")], { align: AlignmentType.CENTER, after: 900, keepNext: true })
  );
  const pares = []; for (let i = 0; i < Math.max(2, prom.length); i += 2) pares.push([prom[i] || "", prom[i + 1] || ""]);
  if (prom.length === 1) hijos.push(P([L(prom[0])], { align: AlignmentType.CENTER }));
  else hijos.push(new Table({ width: { size: 9638, type: WidthType.DXA }, columnWidths: [4819, 4819], layout: TableLayoutType.FIXED, borders: sinBorde, rows: pares.map(([a, b]) => new TableRow({ children: [
    new TableCell({ width: { size: 4819, type: WidthType.DXA }, children: [new Paragraph({ spacing: { after: 500 }, children: [L(a)] })] }),
    new TableCell({ width: { size: 4819, type: WidthType.DXA }, children: [new Paragraph({ alignment: AlignmentType.RIGHT, spacing: { after: 500 }, children: [L(b)] })] })
  ] })) }));

  // Cabecera (logo) y pie del estudio en todas las páginas
  const logo = await logoDoc();
  const cabecera = new Header({ children: [new Paragraph({ alignment: AlignmentType.CENTER, children: logo
    ? [new ImageRun({ type: "png", data: Uint8Array.from(atob(logo.split(",")[1]), c => c.charCodeAt(0)), transformation: { width: 64, height: 29 } })]
    : [R("nos arquitectura", { size: 20 })] })] });
  const piePar = (lineas, align) => new Paragraph({ alignment: align, spacing: { after: 0 }, children: lineas.flatMap((t, i) => i ? [new TextRun({ break: 1 }), L(t, { size: 13, color: GRIS })] : [L(t, { size: 13, color: GRIS })]) });
  const pie = new Footer({ children: [new Table({ width: { size: 9638, type: WidthType.DXA }, columnWidths: [3213, 3212, 3213], layout: TableLayoutType.FIXED, borders: sinBorde, rows: [new TableRow({ children: [
    new TableCell({ width: { size: 3213, type: WidthType.DXA }, children: [piePar(PIE_ESTUDIO[0], AlignmentType.LEFT)] }),
    new TableCell({ width: { size: 3212, type: WidthType.DXA }, children: [piePar(PIE_ESTUDIO[1], AlignmentType.CENTER)] }),
    new TableCell({ width: { size: 3213, type: WidthType.DXA }, children: [piePar(PIE_ESTUDIO[2], AlignmentType.RIGHT)] })
  ] })] })] });

  const doc = new Document({
    fonts: fu && !fu.estudio ? [{ name: "Figtree Light", data: fu.light, characterSet: D.CharacterSet.ANSI }, { name: "Figtree", data: fu.normal, characterSet: D.CharacterSet.ANSI }] : undefined,
    creator: "nos arquitectura", title: `Acta de visita ${o.nombre || ""} ${fmtFecha(v.fecha)}`,
    styles: { default: { document: { run: { font: FL, size: FS, color: TXT } } } },
    sections: [{
      properties: { page: { size: { width: 11906, height: 16838 }, margin: { top: 2490, bottom: 1980, left: 1134, right: 1134, header: 1250, footer: 850 } } },
      headers: { default: cabecera }, footers: { default: pie },
      children: hijos
    }]
  });
  return Packer.toBlob(doc);
}

async function descargarWord() {
  const btn = document.getElementById("btnWord");
  if (!apuntesPorFase().length) { toast("Añade apuntes antes de generar el acta.", true); return; }
  btn.disabled = true; btn.textContent = "Generando Word…";
  await flushVisita();
  try { const blob = await construirDocx(); await guardarArchivo(nombreArchivo("docx"), blob, "Word"); }
  catch (e) { console.error(e); toast("No se pudo generar el Word. Comprueba la conexión.", true); }
  btn.disabled = false; btn.textContent = "Descargar Word";
}

const limpio = (s) => (s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9_-]+/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "") || "sin_nombre";
function nombreArchivo(ext) {
  const o = curObra(), v = curVisita();
  return `acta_${limpio(o?.nombre || "obra")}_${v?.fecha || isoHoy()}.${ext}`;
}

// Descarga: en el móvil abre el menú de compartir si puede (guardar en Archivos, enviar por correo…); si no, descarga normal.
async function guardarArchivo(filename, data, label) {
  const blob = data instanceof Blob ? data : new Blob([data], { type: "text/plain" });
  const file = new File([blob], filename, { type: blob.type || "application/octet-stream" });
  const movil = matchMedia("(pointer: coarse)").matches;
  if (movil && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file], title: filename }); toast(`${label} listo`); return; }
    catch (e) { if (e?.name === "AbortError") return; }
  }
  const url = URL.createObjectURL(blob);
  const a = h("a", { href: url, download: filename, style: "display:none" });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  toast(`${label} listo`);
}

async function descargarPdf() {
  const btn = document.getElementById("btnPdf");
  if (!apuntesPorFase().length) { toast("Añade apuntes antes de generar el acta.", true); return; }
  btn.disabled = true; btn.textContent = "Generando PDF…";
  await flushVisita();
  try { const blob = await construirPdf(); await guardarArchivo(nombreArchivo("pdf"), blob, "PDF"); }
  catch { toast("No se pudo generar el PDF. Comprueba la conexión.", true); }
  btn.disabled = false; btn.textContent = "Descargar acta PDF";
}

function exportarCsv(o, v) {
  const rows = [["Obra", "Fecha", "Hora", "Fase", "Nota", "Fotos", "Audios"]];
  apuntesOrden().forEach(a => rows.push([o.nombre || "", fmtFecha(v.fecha), fmtHora(a.ts), a.fase, (a.nota || "").replace(/\n/g, " "), String((a.fotos || []).length), String(audiosDe(a).length)]));
  const csv = "﻿" + rows.map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
  guardarArchivo(nombreArchivo("csv"), new Blob([csv], { type: "text/csv" }), "CSV");
}

/* ---------- finalizar y archivar obra ---------- */
function finalizarCard(o) {
  const estado = h("div", { class: "hint", role: "status" });
  const ya = S.archivadas[o.id] || o.archivada_en;
  const zipBtn = h("button", { class: "btn btn-secondary btn-block", style: "margin-top:10px" }, "1. Descargar carpeta de la obra (ZIP)");
  const admin = puedeBorrarObras();
  const delBtn = h("button", { class: "btn btn-danger btn-block", style: "margin-top:10px", disabled: !ya || !admin }, "2. Borrar la obra de la aplicación");
  zipBtn.addEventListener("click", async () => {
    const r = await archivarObra(o, zipBtn, estado);
    zipBtn.disabled = false;
    if (r?.ok) {
      S.archivadas[o.id] = true;
      S.sb.from("obras").update({ archivada_en: new Date().toISOString() }).eq("id", o.id).then(() => {});
      estado.textContent = r.fallos ? `Carpeta descargada, pero ${r.fallos} archivo${r.fallos === 1 ? "" : "s"} no se pudo incluir. Revísala antes de borrar.` : "Carpeta descargada. Comprueba que se abre bien antes de borrar la obra.";
      delBtn.disabled = !admin;
    }
  });
  armButton(delBtn, "2. Borrar la obra de la aplicación", "Pulsa otra vez: se borra todo de la aplicación (visitas, fotos y audios)", () => borrarObra(o.id, delBtn, "2. Borrar la obra de la aplicación"));
  return h("div", { class: "card", style: "margin-top:24px" },
    h("span", { class: "lbl", style: "margin-top:0" }, "Finalizar obra"),
    h("p", { class: "hint", style: "margin-top:0" }, "Cuando la obra termine, descarga una carpeta comprimida con todas las actas en PDF, las fotos y audios de cada visita y los datos completos. Después puedes borrarla de la aplicación para liberar espacio."),
    o.archivada_en ? h("p", { class: "hint" }, "Carpeta descargada el " + new Date(o.archivada_en).toLocaleDateString("es-ES") + ".") : null,
    zipBtn, estado, admin ? delBtn : h("p", { class: "hint" }, "Tu usuario no puede borrar obras."));
}

function loadZip() { return loadScript("vendor/jszip.min.js", () => window.JSZip); }

async function archivarObra(o, btn, estado) {
  btn.disabled = true;
  const set = (t) => { estado.textContent = t; };
  try {
    set("Preparando…");
    await loadZip();
    const zip = new window.JSZip();
    const fallos = await obraAlZip(zip.folder(limpio(o.nombre)), o, set);
    const blob = await zip.generateAsync({ type: "blob" }, (m) => set(`Comprimiendo… ${Math.round(m.percent)} %`));
    set("Guardando el archivo…");
    await guardarArchivo(`obra_${limpio(o.nombre)}_${isoHoy()}.zip`, blob, "ZIP");
    return { ok: true, fallos };
  } catch {
    set("No se pudo preparar la carpeta. Comprueba la conexión y vuelve a intentarlo.");
    return null;
  } finally { btn.disabled = false; }
}

// Carpeta de una obra: una subcarpeta por visita con el acta (PDF y Word), fotos y audios, y datos_obra.json para recuperarla
async function obraAlZip(raiz, o, set) {
    const vs = (await q(S.sb.from("visitas").select("*").eq("obra_id", o.id))).sort((a, b) => (a.fecha || "").localeCompare(b.fecha || "") || tsNum(a.creada) - tsNum(b.creada));
    const datos = { ...o, visitas: [] };
    let fallos = 0;
    const usados = {};
    for (let i = 0; i < vs.length; i++) {
      const v = vs[i];
      set(`Preparando visita ${i + 1} de ${vs.length}…`);
      const lista = await q(S.sb.from("apuntes").select("*").eq("visita_id", v.id).order("ts", { ascending: true }));
      let nombreCarpeta = `${v.fecha || "sin_fecha"}_visita`;
      usados[nombreCarpeta] = (usados[nombreCarpeta] || 0) + 1;
      if (usados[nombreCarpeta] > 1) nombreCarpeta += "_" + usados[nombreCarpeta];
      const carpeta = raiz.folder(nombreCarpeta);
      if (lista.length) { try { carpeta.file(`acta_${limpio(o.nombre)}_${v.fecha || ""}.pdf`, await construirPdf(o, v, lista)); } catch { fallos++; } }
      if (lista.length) { try { carpeta.file(`acta_${limpio(o.nombre)}_${v.fecha || ""}.docx`, await construirDocx(o, v, lista)); } catch { fallos++; } }
      const apuntes = []; let nf = 0, na = 0;
      for (const a of lista) {
        const aj = { ...a, fotos: [], fotos_notas: {}, audio: [] };
        for (const f of a.fotos || []) {
          nf++; const nombre = `fotos/${String(nf).padStart(2, "0")}_${limpio(a.fase)}.jpg`;
          try { carpeta.file(nombre, await traerArchivo(f)); aj.fotos.push(nombre); if (notasDe(f).length) aj.fotos_notas[nombre] = notasDe(f); } catch { fallos++; }
        }
        for (const au of audiosDe(a)) {
          na++;
          try { const b = await traerArchivo(au); const nombre = `audios/${String(na).padStart(2, "0")}_${limpio(a.fase)}.${extAudio(au, b.type)}`; carpeta.file(nombre, b); aj.audio.push(nombre); } catch { fallos++; }
        }
        apuntes.push(aj);
      }
      datos.visitas.push({ ...v, carpeta: nombreCarpeta, apuntes });
    }
    raiz.file("datos_obra.json", JSON.stringify(datos, null, 2));
    raiz.file("LEEME.txt", [
      `Obra: ${o.nombre || ""}`, `Emplazamiento: ${o.emplazamiento || ""}`, `Archivada el ${new Date().toLocaleDateString("es-ES")} desde Actas de Visita de Obra · nos arquitectura.`, "",
      "Contenido:", "- Una carpeta por visita (fecha_visita) con el acta en PDF y en Word, las fotos y los audios.",
      "- Los nombres de fotos y audios indican el orden y la fase.", "- datos_obra.json: todos los datos de la obra, visitas y apuntes, por si hay que recuperarlos (se puede volver a importar en la aplicación)."
    ].join("\r\n"));
    return fallos;
}

/* ---------- copia de seguridad de todas las obras ---------- */
const COPIA_KEY = "nos_ultima_copia";
const ultimaCopia = () => { try { return localStorage.getItem(COPIA_KEY) || ""; } catch { return ""; } };
const diasDesde = (iso) => iso ? Math.floor((Date.now() - Date.parse(iso)) / 86400000) : Infinity;
function copiaCard() {
  const estado = h("div", { class: "hint", role: "status" });
  const ult = ultimaCopia();
  const btn = h("button", { class: "btn btn-secondary btn-block", style: "margin-top:10px" }, "Descargar copia de seguridad (todas las obras)");
  btn.addEventListener("click", () => copiaSeguridad(btn, estado));
  return h("div", { class: "card", style: "margin-top:24px" },
    h("span", { class: "lbl", style: "margin-top:0" }, "Copia de seguridad"),
    h("p", { class: "hint", style: "margin-top:0" }, "Un ZIP con todas las obras: actas en PDF y Word, fotos, audios y los datos para recuperarlas (con “Importar obra”). Hazla una vez al mes desde un ordenador y guárdala fuera de la aplicación (disco, nube del estudio…)."),
    h("p", { class: "hint" }, ult ? `Última copia desde este dispositivo: ${new Date(ult).toLocaleDateString("es-ES")}.` : "Aún no se ha hecho ninguna copia desde este dispositivo."),
    btn, estado);
}
// Aviso mensual: en el dispositivo donde se hacen las copias (o en un ordenador si aún no se ha hecho ninguna)
function avisoCopia() {
  if (S.readOnly || !S.obras.size) return null;
  const ult = ultimaCopia(), movil = matchMedia("(pointer: coarse)").matches;
  if (ult ? diasDesde(ult) < 30 : movil) return null;
  return h("div", { class: "banner" }, ult ? `Han pasado ${diasDesde(ult)} días desde la última copia de seguridad. ` : "Todavía no se ha hecho ninguna copia de seguridad. ",
    h("button", { class: "btn-link", style: "padding:0;font-size:inherit;text-decoration:underline", onclick: () => document.getElementById("copiaCard")?.scrollIntoView({ behavior: "smooth" }) }, "Hacerla ahora"));
}
async function copiaSeguridad(btn, estado) {
  btn.disabled = true;
  const set = (t) => { estado.textContent = t; };
  try {
    set("Preparando…");
    await loadZip();
    await cargarObras();
    const zip = new window.JSZip();
    const raiz = zip.folder(`copia_nos_actas_${isoHoy()}`);
    const obras = [...S.obras.values()].sort((a, b) => (a.nombre || "").localeCompare(b.nombre || ""));
    let fallos = 0; const usados = {};
    for (let i = 0; i < obras.length; i++) {
      const o = obras[i];
      let nombre = limpio(o.nombre); usados[nombre] = (usados[nombre] || 0) + 1; if (usados[nombre] > 1) nombre += "_" + usados[nombre];
      fallos += await obraAlZip(raiz.folder(nombre), o, (t) => set(`Obra ${i + 1} de ${obras.length} (${o.nombre || "sin nombre"}) · ${t}`));
    }
    raiz.file("LEEME.txt", [`Copia de seguridad de Actas de Visita de Obra · nos arquitectura, ${new Date().toLocaleString("es-ES")}.`, `${obras.length} obras, una carpeta por obra.`, "",
      "Para recuperar: en la aplicación, “Importar obra desde el portal anterior (ZIP)” y elegir este archivo (se importan todas las obras)."].join("\r\n"));
    const blob = await zip.generateAsync({ type: "blob" }, (m) => set(`Comprimiendo… ${Math.round(m.percent)} %`));
    set("Guardando el archivo…");
    await guardarArchivo(`copia_nos_actas_${isoHoy()}.zip`, blob, "Copia de seguridad");
    try { localStorage.setItem(COPIA_KEY, new Date().toISOString()); } catch {}
    const pend = S.salida.size + S.pendArch.size;
    set((fallos ? `Copia descargada, pero ${fallos} archivo${fallos === 1 ? "" : "s"} no se pudo incluir.` : `Copia descargada: ${obras.length} obra${obras.length === 1 ? "" : "s"}.`) + (pend ? " Ojo: en este dispositivo hay cosas sin subir que no van en la copia." : ""));
    document.querySelector(".banner.copia")?.remove();
  } catch (e) {
    console.error(e);
    set("No se pudo hacer la copia. Comprueba la conexión y vuelve a intentarlo (mejor desde un ordenador).");
  } finally { btn.disabled = false; }
}

/* ---------- importar una obra desde un ZIP (portal anterior o esta misma app) ---------- */
function viewImportar() {
  const out = [topnav("Importar obra", "")];
  const input = h("input", { type: "file", accept: ".zip,application/zip", hidden: true });
  const estado = h("div", { class: "hint", role: "status" });
  const btn = h("button", { class: "btn btn-primary btn-block", style: "margin-top:12px", onclick: () => input.click() }, "Elegir archivo ZIP");
  input.addEventListener("change", () => { const f = input.files[0]; input.value = ""; if (f) importarZip(f, btn, estado); });
  out.push(h("div", { class: "card" },
    h("p", { style: "margin-top:0" }, "Para pasar una obra del portal anterior (el de Claude):"),
    h("ol", { style: "padding-left:20px;margin:0" },
      h("li", null, "En el portal anterior, abre la obra y pulsa “1. Descargar carpeta de la obra (ZIP)”."),
      h("li", null, "Aquí, pulsa “Elegir archivo ZIP” y selecciona ese archivo."),
      h("li", null, "Se crean la obra, sus visitas y apuntes, y se suben las fotos y audios.")),
    h("p", { class: "hint" }, "No borres la obra del portal anterior hasta comprobar que aquí está completa."),
    h("p", { class: "hint" }, "También sirve para recuperar una copia de seguridad: se importan todas sus obras como obras nuevas (si alguna ya existe, quedará repetida)."),
    btn, estado, input));
  return out;
}

async function importarZip(file, btn, estado) {
  btn.disabled = true;
  const set = (t) => { estado.textContent = t; };
  let fallos = 0;
  try {
    set("Leyendo el archivo…");
    await loadZip();
    const zip = await window.JSZip.loadAsync(file);
    const todos = Object.values(zip.files).filter(f => !f.dir && /(^|\/)datos_obra\.json$/.test(f.name));
    if (!todos.length) { set("Este ZIP no contiene datos_obra.json. Usa el ZIP de “Descargar carpeta de la obra” o una copia de seguridad."); btn.disabled = false; return; }
    let obraId;
    for (let k = 0; k < todos.length; k++) {
    const pre = todos.length > 1 ? `Obra ${k + 1} de ${todos.length} · ` : "";
    const datosF = todos[k];
    const base = datosF.name.replace(/datos_obra\.json$/, "");
    const d = JSON.parse(await datosF.async("string"));
    obraId = uuid();
    const obra = { id: obraId, fases: Array.isArray(d.fases) && d.fases.length ? d.fases : [...DEFAULT_FASES] };
    OBRA_FIELDS.forEach(([k]) => { const legacy = Object.keys(LEGACY_KEYS).find(x => LEGACY_KEYS[x] === k); const val = d[k] ?? (legacy ? d[legacy] : ""); obra[k] = typeof val === "string" ? val : ""; });
    if (!obra.nombre) obra.nombre = "Obra importada";
    if (Array.isArray(d.personas)) obra.personas = d.personas.filter(p => p && typeof p === "object").map(p => ({ id: String(p.id || uuid()), nombre: String(p.nombre || ""), nif: String(p.nif || ""), col: String(p.col || ""), roles: Array.isArray(p.roles) ? p.roles.filter(k => ROLES.some(([, r]) => r === k)) : [] }));
    if (d.archivadaEn || d.archivada_en) obra.archivada_en = null;
    await escribir(x => S.sb.from("obras").insert(x), obra);
    const visitas = d.visitas || [];
    for (let i = 0; i < visitas.length; i++) {
      const v = visitas[i];
      const visitaId = uuid();
      await escribir(x => S.sb.from("visitas").insert(x), {
        id: visitaId, obra_id: obraId, fecha: /^\d{4}-\d{2}-\d{2}/.test(v.fecha || "") ? v.fecha.slice(0, 10) : isoHoy(),
        horario: v.horario || "", asistentes: v.asistentes || "", estado: v.estado || "",
        fase_activa: v.faseActiva || v.fase_activa || obra.fases[0], redaccion: v.redaccion && typeof v.redaccion === "object" ? v.redaccion : {},
        asistentes_ids: Array.isArray(v.asistentes_ids) ? v.asistentes_ids.map(String) : []
      });
      const aps = v.apuntes || [];
      for (let j = 0; j < aps.length; j++) {
        const a = aps[j];
        set(`${pre}Visita ${i + 1} de ${visitas.length} · apunte ${j + 1} de ${aps.length}…`);
        const fotos = [];
        for (const nombre of a.fotos || []) {
          const zf = typeof nombre === "string" && zip.file(`${base}${v.carpeta}/${nombre}`);
          if (!zf) { fallos++; continue; }
          try { const r = await subir(await zf.async("blob"), "image/jpeg", "jpg", obraId, visitaId); URL.revokeObjectURL(r.localUrl); const nt = Array.isArray(a.fotos_notas?.[nombre]) ? a.fotos_notas[nombre] : []; fotos.push(nt.length ? { path: r.path, notas: nt } : { path: r.path }); } catch { fallos++; }
        }
        const audios = [];
        for (const nombre of (Array.isArray(a.audio) ? a.audio : typeof a.audio === "string" ? [a.audio] : [])) {
          const zf = typeof nombre === "string" && zip.file(`${base}${v.carpeta}/${nombre}`);
          if (!zf) { fallos++; continue; }
          try {
            const ext = /\.webm$/i.test(nombre) ? "webm" : /\.mp3$/i.test(nombre) ? "mp3" : "m4a";
            const r = await subir(await zf.async("blob"), { webm: "audio/webm", mp3: "audio/mpeg", m4a: "audio/mp4" }[ext], ext, obraId, visitaId);
            URL.revokeObjectURL(r.localUrl);
            audios.push({ path: r.path, nombre: nombre.split("/").pop(), formato: ext === "m4a" ? "mp4" : ext });
          } catch { fallos++; }
        }
        const audio = audios.length ? audios : null;
        const ts = typeof a.ts === "number" ? new Date(a.ts).toISOString() : (a.ts || new Date().toISOString());
        await q(S.sb.from("apuntes").insert({ visita_id: visitaId, obra_id: obraId, ts, fase: a.fase || "Otros", nota: a.nota || "", fotos, audio }));
      }
    }
    }
    await cargarObras();
    const que = todos.length > 1 ? `${todos.length} obras importadas` : "Obra importada";
    set(fallos ? `${que}, pero ${fallos} foto${fallos === 1 ? "" : "s"} o audio${fallos === 1 ? "" : "s"} no se pudo subir.` : `${que}.`);
    toast(que, !!fallos);
    setTimeout(() => go(todos.length > 1 ? "" : "obra-" + obraId), 1200);
  } catch {
    set("Se interrumpió la importación. Lo ya importado se ha guardado; revisa la obra antes de repetir para no duplicar.");
    btn.disabled = false;
  }
}

/* ---------- visor ---------- */
function lightbox(url, f) {
  const lb = document.getElementById("lightbox");
  const big = h("img", { src: url, alt: "Foto ampliada" });
  if (f && notasDe(f).length) fotoAnotada(f, 1600).then(u => { if (!lb.hidden) big.src = u; }).catch(() => {});
  lb.replaceChildren(h("div", { class: "imgw", onclick: closeLightbox }, big), h("div", { class: "bar" }, h("button", { class: "btn", onclick: closeLightbox }, "Cerrar")));
  lb.hidden = false;
}
function closeLightbox() { const lb = document.getElementById("lightbox"); lb.hidden = true; lb.replaceChildren(); }
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeLightbox(); });

/* ---------- app instalable ---------- */
if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});

init();
})();
