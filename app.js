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
  ["promotor", "Promotor", "Nombre(s) + NIF"],
  ["proyectista", "Proyectista", "Nombre + NIF + COL"],
  ["constructor_obra", "Constructor", "Empresa constructora"],
  ["jefe_obra", "Jefe de obra", "Nombre + NIF"],
  ["director_obra", "Director de la obra", ""],
  ["director_ejecucion", "Director de la ejecución de la obra", ""],
  ["coordinador_sys", "Coordinador de SyS en fase de ejecución", ""]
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
  urls: new Map(),
  route: { view: "obras" },
  pendFotos: [], pendAudio: null,
  editing: null,
  dict: null, dictKey: null, dictState: "idle", dictOff: false,
  rec: null,
  visitaQueue: {}, visitaFlying: false, visitaT: null,
  archivadas: {}
};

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
    if (armed) { clearTimeout(t); action(); return; }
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

/* ---------- arranque y sesión ---------- */
async function init() {
  parseRoute();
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
    if (ev === "SIGNED_OUT") { S.me = null; S.loaded = false; S.obras = new Map(); render(); }
    else if (session && session.user.id !== antes) setTimeout(arrancarDatos, 0);
  });
  const { data } = await S.sb.auth.getSession();
  S.session = data.session;
  if (/access_token|error_description/.test(location.hash)) history.replaceState(null, "", location.pathname + location.search);
  if (authError) toast(decodeURIComponent(authError.replace(/\+/g, " ")), true);
  if (S.session) await arrancarDatos(); else render();
}

let arrancando = false;
async function arrancarDatos() {
  if (arrancando || !S.session) return;
  arrancando = true;
  try {
    const miembros = await q(S.sb.from("miembros").select("user_id,nombre,rol"));
    miembros.forEach(m => { S.names[m.user_id] = m.nombre || ""; });
    S.me = miembros.find(m => m.user_id === S.session.user.id) || null;
    if (!S.me) { S.loadError = "Tu usuario no está dado de alta en el equipo. Pide a quien administra la aplicación que te invite."; render(); return; }
    S.readOnly = S.me.rol === "lector";
    await cargarObras();
    S.loaded = true; S.loadError = null;
    suscribirCambios();
    render();
  } catch (e) {
    console.error(e);
    const det = [e?.code, e?.message].filter(Boolean).join(" · ");
    S.loadError = "No se pudieron cargar las obras. Comprueba la conexión y vuelve a abrir la aplicación." + (det ? ` (Detalle: ${det})` : "");
    render();
  } finally { arrancando = false; }
}

/* ---------- datos ---------- */
async function cargarObras() {
  const rows = await q(S.sb.from("obras").select("*, visitas(fecha)").order("updated_at", { ascending: false }).limit(500));
  S.obras = new Map(rows.map(o => {
    const fechas = (o.visitas || []).map(v => v.fecha).sort();
    const { visitas, ...rest } = o;
    return [o.id, { ...rest, nVisitas: fechas.length, ultimaVisita: fechas[fechas.length - 1] || "" }];
  }));
}
async function cargarVisitas(obraId) {
  const rows = await q(S.sb.from("visitas").select("*, apuntes(count)").eq("obra_id", obraId).order("fecha", { ascending: false }).limit(500));
  if (S.visitasDe !== obraId) return;
  S.visitas = new Map(rows.map(v => [v.id, { ...v, nApuntes: v.apuntes?.[0]?.count || 0 }]));
}
async function cargarApuntes(visitaId) {
  const rows = await q(S.sb.from("apuntes").select("*").eq("visita_id", visitaId).order("ts", { ascending: true }).limit(1000));
  await firmar(rows.flatMap(a => [...(a.fotos || []), ...(a.audio ? [a.audio] : [])]));
  if (S.apuntesDe !== visitaId) return;
  S.apuntes = new Map(rows.map(a => [a.id, a]));
  S.apuntesLoaded = true;
}

// Las fotos y audios son privados: se piden enlaces firmados válidos una hora.
async function firmar(files) {
  const paths = [...new Set(files.map(f => f?.path).filter(p => p && !S.urls.has(p)))];
  for (let i = 0; i < paths.length; i += 100) {
    const lote = paths.slice(i, i + 100);
    try {
      const data = await q(S.sb.storage.from(BUCKET).createSignedUrls(lote, 3600));
      data.forEach(d => { if (d.signedUrl) S.urls.set(d.path, d.signedUrl); });
    } catch {}
  }
  clearTimeout(firmar.t); firmar.t = setTimeout(() => S.urls.clear(), 50 * 60 * 1000);
}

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
  if (S.loaded) { refrescar("obras"); refrescar("visitas"); refrescar("apuntes"); }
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
  discardPending();
  S.editing = null;
  parseRoute(); render(); window.scrollTo(0, 0);
});

function discardPending() {
  for (const f of S.pendFotos) if (f.path) borrarAsset(f);
  if (S.pendAudio?.path) borrarAsset(S.pendAudio);
  S.pendFotos = []; S.pendAudio = null;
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
    if (kind === "obras") return renderFases();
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
  if (S.route.view === "visita" && document.getElementById("visitaView")) { renderApuntes(); renderFases(); renderPending(); }
  syncMics();
}

function topnav(title, backHash, right) {
  return h("div", { class: "topnav" },
    backHash != null ? h("button", { class: "back", onclick: () => go(backHash) }, "← Volver") : h("span"),
    h("h1", { text: title }),
    h("span", { class: "st", id: "saveState" }, right || ""));
}
function salirBtn() { return h("button", { onclick: () => S.sb.auth.signOut() }, "Salir"); }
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
  const obras = [...S.obras.values()].sort((a, b) => tsNum(b.updated_at) - tsNum(a.updated_at));
  if (!obras.length) out.push(h("div", { class: "empty" }, "Todavía no hay ninguna obra.", h("br"), S.readOnly ? "" : "Pulsa “+” para crear la primera, o importa una desde el portal anterior."));
  obras.forEach(o => out.push(h("a", { class: "obra-card", href: "#obra-" + o.id },
    h("div", { class: "name", text: o.nombre || "Sin nombre" }),
    o.emplazamiento ? h("div", { class: "meta", text: o.emplazamiento }) : null,
    h("div", { class: "count" }, `${o.nVisitas || 0} visita${o.nVisitas === 1 ? "" : "s"}${o.ultimaVisita ? " · última " + fmtFecha(o.ultimaVisita) : ""}`))));
  if (!S.readOnly) {
    out.push(h("button", { class: "btn btn-secondary btn-block", style: "margin-top:20px", onclick: () => go("importar") }, "Importar obra desde el portal anterior (ZIP)"));
    out.push(h("button", { class: "fab", "aria-label": "Nueva obra", onclick: () => go("nueva-obra") }, "+"));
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
  out.push(h("div", { class: "card" },
    h("h2", { class: "section" }, "Datos de la obra"), OBRA_FIELDS.slice(0, 7).map(field),
    h("h2", { class: "section" }, "Dirección facultativa"), OBRA_FIELDS.slice(7).map(field)));
  if (S.readOnly) return out;
  const guardar = h("button", { class: "btn btn-primary btn-block", style: "margin-top:14px", onclick: async () => {
    const data = {}; OBRA_FIELDS.forEach(([k]) => data[k] = inputs[k].value.trim());
    if (!data.nombre) { toast("Ponle un nombre a la obra.", true); inputs.nombre.focus(); return; }
    guardar.disabled = true;
    try {
      if (o) { await q(S.sb.from("obras").update(data).eq("id", o.id)); await cargarObras(); go("obra-" + o.id); }
      else {
        const id = uuid();
        await q(S.sb.from("obras").insert({ id, ...data, fases: [...DEFAULT_FASES] }));
        await cargarObras(); go("obra-" + id);
      }
    } catch { guardar.disabled = false; toast("No se pudo guardar la obra. Comprueba la conexión.", true); }
  } }, o ? "Guardar cambios" : "Crear obra");
  out.push(guardar);
  if (o) {
    const del = h("button", { class: "btn btn-danger btn-block", style: "margin-top:10px" }, "Eliminar obra");
    armButton(del, "Eliminar obra", "Pulsa otra vez: se borran la obra y todas sus visitas", () => borrarObra(o.id, del));
    out.push(del);
  }
  return out;
}

async function borrarArchivosDe(filtroCol, id) {
  const rows = await q(S.sb.from("apuntes").select("fotos,audio").eq(filtroCol, id));
  const paths = rows.flatMap(a => [...(a.fotos || []).map(f => f.path), a.audio?.path]).filter(Boolean);
  for (let i = 0; i < paths.length; i += 100) await S.sb.storage.from(BUCKET).remove(paths.slice(i, i + 100));
}
async function borrarObra(id, btn) {
  btn.disabled = true; btn.textContent = "Eliminando…";
  try {
    await borrarArchivosDe("obra_id", id);
    await q(S.sb.from("obras").delete().eq("id", id));
    S.obras.delete(id);
    toast("Obra eliminada"); go("");
  } catch { btn.disabled = false; btn.textContent = "Eliminar obra"; toast("No se pudo eliminar la obra.", true); }
}

/* ---------- vista: detalle de obra ---------- */
function viewObraDetail(obraId) {
  const o = S.obras.get(obraId);
  if (!o) return [topnav("Obra", ""), h("p", { class: "empty" }, "Esta obra no existe o se ha eliminado.")];
  const out = [topnav(o.nombre || "Obra", "")];
  const ag = OBRA_FIELDS.slice(2).filter(([k]) => o[k]);
  out.push(h("div", { class: "card" },
    h("div", { style: "font-size:13px;color:var(--muted)", text: o.emplazamiento || "Sin emplazamiento" }),
    ag.length ? h("dl", { class: "agentes" }, ag.map(([k, l]) => [h("dt", { text: l }), h("dd", { text: o[k] })])) : null,
    S.readOnly ? null : h("button", { class: "btn btn-secondary btn-sm", style: "margin-top:12px", onclick: () => go(`obra-${o.id}-editar`) }, "Editar datos de la obra")));
  out.push(h("h2", { class: "section" }, "Visitas"));
  const vs = [...S.visitas.values()].sort((a, b) => (b.fecha || "").localeCompare(a.fecha || "") || tsNum(b.creada) - tsNum(a.creada));
  if (!S.visitasLoaded) out.push(h("div", { class: "empty" }, "Cargando visitas…"));
  else if (!vs.length) out.push(h("div", { class: "empty" }, "Aún no hay visitas registradas en esta obra."));
  vs.forEach(v => out.push(h("a", { class: "visita-row", href: `#visita-${o.id}-${v.id}` },
    h("div", null, h("div", { class: "d", text: fmtFecha(v.fecha) }), h("div", { class: "h", text: v.horario || "" })),
    h("div", { class: "n" }, `${v.nApuntes || 0} apunte${v.nApuntes === 1 ? "" : "s"}`, v.redaccion && Object.values(v.redaccion).some(t => t?.trim?.()) ? [h("br"), h("span", { class: "tag" }, "Acta redactada")] : null))));
  if (!S.readOnly) out.push(h("button", { class: "btn btn-primary btn-block", style: "margin-top:16px", onclick: () => nuevaVisita(o) }, "+ Nueva visita"));
  out.push(finalizarCard(o));
  return out;
}

async function nuevaVisita(o) {
  const id = uuid();
  try {
    await q(S.sb.from("visitas").insert({ id, obra_id: o.id, fecha: isoHoy(), horario: new Date().toTimeString().slice(0, 5).replace(":", ".") + "h – ", fase_activa: fasesDe(o)[0] }));
    await cargarVisitas(o.id);
    go(`visita-${o.id}-${id}`);
  } catch { toast("No se pudo crear la visita.", true); }
}

/* ---------- vista: visita ---------- */
function viewVisita(obraId, visitaId) {
  const o = S.obras.get(obraId);
  const v = S.visitas.get(visitaId);
  if (!o) return [topnav("Visita", ""), h("p", { class: "empty" }, "Esta obra no existe o se ha eliminado.")];
  if (!v) return [topnav(o.nombre, "obra-" + obraId), h("p", { class: "empty" }, S.visitasLoaded ? "Esta visita no existe o se ha eliminado." : "Cargando visita…")];
  const ro = S.readOnly;
  const vf = (key, el) => { el.dataset.vf = key; el.addEventListener("input", () => queueVisita({ [key]: el.value })); return el; };

  const out = [topnav(o.nombre || "Visita", "obra-" + obraId)];
  const root = h("div", { id: "visitaView" });
  root.append(h("div", { class: "card" },
    h("div", { class: "row" },
      h("div", null, h("label", { class: "lbl", for: "v_fecha" }, "Fecha"), vf("fecha", h("input", { type: "date", id: "v_fecha", value: v.fecha || "", disabled: ro }))),
      h("div", null, h("label", { class: "lbl", for: "v_horario" }, "Horario"), vf("horario", h("input", { type: "text", id: "v_horario", value: v.horario || "", placeholder: "9.30h – 11.30h", disabled: ro })))),
    h("label", { class: "lbl", for: "v_asistentes" }, "Asistentes"),
    vf("asistentes", h("textarea", { id: "v_asistentes", placeholder: "Nombre – rol, uno por línea", disabled: ro, value: v.asistentes || "" })),
    h("div", { class: "lblrow" }, h("span", { class: "lbl" }, "Estado general de la obra"), ro ? null : micBtn("estado")),
    h("div", { class: "live", dataset: { live: "estado" } }),
    vf("estado", h("textarea", { id: "v_estado", placeholder: "Resumen del estado en el momento de la visita", disabled: ro, value: v.estado || "", dataset: { field: "estado" } }))));

  if (!ro) {
    const nota = h("textarea", { id: "notaInput", placeholder: "Qué observas, qué hay que corregir…", dataset: { field: "nota" } });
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
      h("div", { class: "lblrow", style: "margin-top:16px" }, h("label", { class: "lbl", for: "notaInput" }, "Apunte"), micBtn("nota")),
      h("div", { class: "live", dataset: { live: "nota" } }),
      nota,
      h("div", { id: "pending" }),
      h("div", { class: "row", style: "margin-top:12px" },
        h("button", { class: "btn btn-secondary", onclick: () => fotoCam.click() }, "Hacer foto"),
        h("button", { class: "btn btn-secondary", onclick: () => fotoGal.click() }, "Elegir foto")),
      h("div", { class: "row", style: "margin-top:10px" },
        grabar,
        h("button", { class: "btn btn-secondary", onclick: () => audioIn.click() }, "Elegir audio")),
      fotoCam, fotoGal, audioIn, audioCap,
      h("button", { class: "btn btn-primary btn-block", id: "addBtn", style: "margin-top:12px", onclick: addApunte }, "Añadir apunte")));
  }

  root.append(h("h2", { class: "section" }, "Apuntes de esta visita", h("span", { class: "r", id: "nApuntes" })));
  root.append(h("div", { id: "entries" }));

  const acta = h("div", { class: "card", id: "actaCard" },
    h("span", { class: "lbl", style: "margin-top:0" }, "Asuntos tratados en obra"),
    h("p", { class: "hint", style: "margin-top:0" }, "Así quedará cada apartado del acta. Si lo dejas vacío, se usan los apuntes tal cual." + (CFG.IA_ACTIVA ? " “Redactar con IA” convierte los apuntes en texto de acta para que lo revises." : "")),
    h("div", { id: "actaFases" }),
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
        await borrarArchivosDe("visita_id", visitaId);
        await q(S.sb.from("visitas").delete().eq("id", visitaId));
        S.visitas.delete(visitaId); cargarObras().catch(() => {});
        toast("Visita eliminada"); go("obra-" + obraId);
      } catch { del.disabled = false; toast("No se pudo eliminar la visita.", true); }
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
  renderActaFases();
}

/* guardado de la visita: cambios agrupados, una escritura a la vez */
function queueVisita(patch) {
  Object.assign(S.visitaQueue, patch);
  setSaveState("Sin guardar");
  clearTimeout(S.visitaT); S.visitaT = setTimeout(flushVisita, 700);
}
async function flushVisita() {
  clearTimeout(S.visitaT);
  if (S.visitaFlying || !Object.keys(S.visitaQueue).length || !S.route.visitaId) return;
  const { visitaId } = S.route;
  const patch = S.visitaQueue; S.visitaQueue = {}; S.visitaFlying = true;
  if (patch.fecha === "") delete patch.fecha;
  setSaveState("Guardando…");
  try {
    if (Object.keys(patch).length) await q(S.sb.from("visitas").update(patch).eq("id", visitaId));
    const v = S.visitas.get(visitaId); if (v) Object.assign(v, patch);
    setSaveState("Guardado");
  } catch {
    S.visitaQueue = { ...patch, ...S.visitaQueue };
    setSaveState("No guardado", true); toast("No se guardaron los cambios. Se reintentará con el próximo cambio.", true);
  } finally {
    S.visitaFlying = false;
    if (Object.keys(S.visitaQueue).length && !document.getElementById("saveState")?.classList.contains("err")) S.visitaT = setTimeout(flushVisita, 300);
  }
}
window.addEventListener("pagehide", flushVisita);

/* ---------- apuntes ---------- */
function apuntesOrden() { return [...S.apuntes.values()].sort((a, b) => tsNum(a.ts) - tsNum(b.ts)); }

function renderApuntes() {
  const box = document.getElementById("entries");
  if (!box) return;
  const list = apuntesOrden().reverse();
  document.getElementById("nApuntes").textContent = list.length ? `${list.length}` : "";
  if (!S.apuntesLoaded) { box.replaceChildren(h("div", { class: "empty" }, "Cargando apuntes…")); return; }
  if (!list.length) { box.replaceChildren(h("div", { class: "empty" }, "Sin apuntes todavía.")); renderActaFases(); return; }
  const keep = S.editing && box.querySelector(`[data-entry="${S.editing}"]`);
  box.replaceChildren(...list.map(a => (keep && a.id === S.editing) ? keep : entryEl(a)));
  renderActaFases();
}

function entryEl(a) {
  const autor = a.autor_id && S.names[a.autor_id];
  const el = h("div", { class: "entry", dataset: { entry: a.id } },
    h("div", { class: "entry-top" }, h("span", { class: "badge", text: a.fase || "Otros" }), h("span", { class: "time" }, fmtHora(a.ts), autor ? " · " + autor : "")),
    a.nota ? h("p", { text: a.nota }) : null,
    (a.fotos || []).length ? h("div", { class: "thumbs" }, a.fotos.map(f => h("button", { type: "button", class: "thumb", onclick: () => lightbox(src(f)), "aria-label": "Ver foto" }, h("img", { src: src(f), alt: "Foto del apunte", loading: "lazy" })))) : null,
    a.audio ? audioEl(a.audio) : null);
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
      try { const b = await traerArchivo(au); guardarArchivo((limpio((au.nombre || "audio").replace(/\.[^.]+$/, "")) || "audio") + (au.formato === "webm" ? ".webm" : ".m4a"), b, "Audio"); }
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
  S.editing = a.id;
  const key = "edit:" + a.id;
  const ta = h("textarea", { value: a.nota || "", dataset: { field: key } });
  const sel = h("select", { "aria-label": "Fase" }, [...new Set([...fasesDe(curObra()), a.fase])].map(f => h("option", { value: f, text: f })));
  sel.value = a.fase;
  const save = h("button", { class: "btn btn-primary btn-sm" }, "Guardar");
  const cancel = h("button", { class: "btn btn-secondary btn-sm" }, "Cancelar");
  const close = () => { S.editing = null; if (S.dictKey === key) pararDictado(); renderApuntes(); };
  save.addEventListener("click", async () => {
    save.disabled = true;
    try { await q(S.sb.from("apuntes").update({ nota: ta.value.trim(), fase: sel.value }).eq("id", a.id)); Object.assign(a, { nota: ta.value.trim(), fase: sel.value }); close(); }
    catch { save.disabled = false; toast("No se pudo guardar el apunte.", true); }
  });
  cancel.addEventListener("click", close);
  el.replaceChildren(h("div", { class: "lblrow", style: "margin-top:0" }, sel, micBtn(key)), h("div", { class: "live", dataset: { live: key } }), ta, h("div", { class: "row", style: "margin-top:8px" }, save, cancel));
  syncMics(); ta.focus();
}

async function borrarApunte(a) {
  try {
    await q(S.sb.from("apuntes").delete().eq("id", a.id));
    (a.fotos || []).forEach(borrarAsset); if (a.audio) borrarAsset(a.audio);
    S.apuntes.delete(a.id); renderApuntes();
  } catch { toast("No se pudo eliminar el apunte.", true); }
}

async function addApunte() {
  const nota = document.getElementById("notaInput");
  const texto = nota.value.trim();
  if (S.rec) { toast("Para la grabación antes de añadir el apunte.", true); return; }
  if (S.pendFotos.some(f => f.busy) || S.pendAudio?.busy) { toast("Espera a que terminen de subirse los adjuntos.", true); return; }
  if (!texto && !S.pendFotos.length && !S.pendAudio) { toast("Añade texto, foto o audio.", true); return; }
  const btn = document.getElementById("addBtn"); btn.disabled = true;
  if (S.dictKey === "nota") pararDictado();
  const v = curVisita();
  const fase = S.faseLocal ?? v?.fase_activa ?? fasesDe(curObra())[0];
  const row = {
    id: uuid(), visita_id: S.route.visitaId, obra_id: S.route.obraId, ts: new Date().toISOString(), fase, nota: texto,
    fotos: S.pendFotos.map(({ path }) => ({ path })),
    audio: S.pendAudio ? { path: S.pendAudio.path, nombre: S.pendAudio.nombre, formato: S.pendAudio.formato || "" } : null
  };
  try {
    await q(S.sb.from("apuntes").insert(row));
    S.pendFotos.forEach(f => f.localUrl && S.urls.set(f.path, f.localUrl));
    if (S.pendAudio?.localUrl) S.urls.set(S.pendAudio.path, S.pendAudio.localUrl);
    S.apuntes.set(row.id, { ...row, autor_id: S.me?.user_id });
    nota.value = ""; S.pendFotos = []; S.pendAudio = null; renderPending(); renderApuntes();
    toast("Apunte guardado");
  } catch { toast("No se pudo guardar el apunte. Comprueba la conexión.", true); }
  btn.disabled = false;
}

/* ---------- adjuntos ---------- */
function renderPending() {
  const box = document.getElementById("pending");
  if (!box) return;
  const kids = [];
  if (S.pendFotos.length) kids.push(h("div", { class: "thumbs" }, S.pendFotos.map(f => f.busy
    ? h("div", { class: "thumb busy" }, f.busy)
    : h("div", { class: "thumb" }, h("img", { src: f.localUrl, alt: "Foto pendiente" }), h("button", { class: "x", "aria-label": "Quitar foto", onclick: () => { S.pendFotos = S.pendFotos.filter(x => x !== f); borrarAsset(f); renderPending(); } }, "×")))));
  if (S.pendAudio) kids.push(S.pendAudio.busy
    ? h("div", { class: "hint" }, S.pendAudio.busy)
    : h("div", { class: "pending-audio" }, h("audio", { controls: true, src: S.pendAudio.localUrl }), h("button", { class: "btn btn-secondary btn-sm", onclick: () => { borrarAsset(S.pendAudio); S.pendAudio = null; renderPending(); } }, "Quitar audio")));
  box.replaceChildren(...kids);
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

async function addFotos(files) {
  for (const file of [...(files || [])]) {
    const item = { busy: "Subiendo…" };
    S.pendFotos.push(item); renderPending();
    try { const { blob, type, ext } = await comprimir(file); Object.assign(item, await subir(blob, type, ext)); delete item.busy; }
    catch (e) { S.pendFotos = S.pendFotos.filter(x => x !== item); toast(errSubida(e, "la foto"), true); }
    renderPending();
  }
}

const AUDIO_MIMES = ["audio/mp4;codecs=mp4a.40.2", "audio/mp4", "audio/webm;codecs=opus", "audio/webm"];
function formatoDe(mime) { return /mp4/.test(mime) ? (/opus/.test(mime) ? "mp4-opus" : "mp4") : "webm"; }

async function prepararAudio(file, onProg) {
  const n = (file.name || "").toLowerCase(), t = file.type || "";
  // MP4/M4A (AAC) se reproduce en todos los móviles: se guarda tal cual.
  if (/\.(m4a|mp4)$/.test(n) || /^(audio|video)\/(mp4|x-m4a|m4a|aac)/.test(t)) return { blob: file, type: "audio/mp4", formato: /opus/.test(t) ? "mp4-opus" : "mp4", ext: "m4a" };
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

async function addAudio(file, yaListo) {
  if (!file) return;
  if (S.pendAudio?.path) borrarAsset(S.pendAudio);
  const item = { busy: "Preparando audio…", nombre: file.name || "Audio" };
  S.pendAudio = item; renderPending();
  try {
    const p = yaListo || await prepararAudio(file, (t, tot) => { item.busy = `Convirtiendo audio ${mmss(t)} / ${mmss(tot)}`; renderPending(); });
    item.busy = "Subiendo audio…"; renderPending();
    Object.assign(item, await subir(p.blob, p.type, p.ext), { formato: p.formato }); delete item.busy;
  } catch (e) { if (S.pendAudio === item) S.pendAudio = null; toast(errSubida(e, "el audio"), true); }
  renderPending();
}

/* Grabación directa con el micrófono (sin salir de la aplicación). */
function puedeGrabar() { return !!(navigator.mediaDevices?.getUserMedia && window.MediaRecorder); }
async function toggleGrabacion() {
  const btn = document.getElementById("btnGrabar");
  if (S.rec) { pararGrabacion(false); return; }
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
  catch { toast("Sin permiso de micrófono. Actívalo en los ajustes del navegador.", true); return; }
  const mime = AUDIO_MIMES.find(m => MediaRecorder.isTypeSupported(m)) || "";
  const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  const chunks = []; const t0 = Date.now();
  S.rec = { rec, stream, cancel: false };
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  rec.onstop = () => {
    stream.getTracks().forEach(t => t.stop());
    clearInterval(S.rec?.iv);
    const cancel = S.rec?.cancel; S.rec = null;
    const b = document.getElementById("btnGrabar"); if (b) { b.classList.remove("recording"); b.textContent = "Grabar audio"; }
    if (cancel || !chunks.length) return;
    const type = (rec.mimeType || mime || "audio/webm").split(";")[0];
    const blob = new Blob(chunks, { type });
    const ext = /mp4/.test(type) ? "m4a" : "webm";
    addAudio(new File([blob], `grabacion_${new Date().toTimeString().slice(0, 5).replace(":", "")}.${ext}`, { type }),
      { blob, type, formato: formatoDe(rec.mimeType || mime), ext });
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
  if (f.localUrl) { const r = await fetch(f.localUrl); return r.blob(); }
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
          ta.dispatchEvent(new Event("input")); ta.scrollTop = ta.scrollHeight;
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
    let ta = existing.get(fase);
    if (!ta) {
      ta = h("textarea", { dataset: { acta: fase, field: "acta:" + fase }, disabled: S.readOnly, placeholder: list.map(a => "· " + (a.nota || "(foto/audio)")).join("\n") });
      ta.addEventListener("input", () => { const cur = { ...(curVisita()?.redaccion || {}), ...(S.visitaQueue.redaccion || {}) }; cur[fase] = ta.value; queueVisita({ redaccion: cur }); });
    }
    if (focused !== fase && !("redaccion" in S.visitaQueue)) ta.value = red[fase] || "";
    const nf = list.reduce((s, a) => s + (a.fotos || []).length, 0);
    return h("div", { class: "fase-acta" },
      h("div", { class: "fh" }, `${i + 1}. ${fase}`, h("small", null, `${list.length} apunte${list.length === 1 ? "" : "s"}${nf ? ` · ${nf} foto${nf === 1 ? "" : "s"}` : ""}`), S.readOnly ? null : h("span", { style: "margin-left:auto" }, micBtn("acta:" + fase))),
      h("div", { class: "live", dataset: { live: "acta:" + fase } }), ta);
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
    for (const [fase] of grupos) if (typeof res[fase] === "string" && res[fase].trim()) { cur[fase] = res[fase].trim(); n++; }
    queueVisita({ redaccion: cur }); flushVisita();
    document.querySelectorAll("textarea[data-acta]").forEach(t => { if (cur[t.dataset.acta] != null) t.value = cur[t.dataset.acta]; });
    toast(n ? "Acta redactada. Revísala antes de descargarla." : "No se pudo redactar ningún apartado.", !n);
  } catch (e) {
    toast(e?.code === "not_granted" ? "Tu usuario no puede usar la redacción con IA." : e?.code === "rate_limited" ? "Demasiadas peticiones. Espera un momento." : e?.code === "sin_clave" ? "La redacción con IA no está configurada todavía." : "No se pudo redactar el acta. Inténtalo de nuevo.", true);
  }
  btn.disabled = false; btn.textContent = "Redactar con IA";
}

function textoFase(fase, list, red) {
  if (red[fase]?.trim()) return red[fase].trim();
  return list.filter(a => a.nota).map((a, i) => `${i + 1}. ${a.nota}`).join("\n");
}

function textoActa() {
  const o = curObra(), v = curVisita();
  const red = { ...(v.redaccion || {}), ...(S.visitaQueue.redaccion || {}) };
  const L = ["ACTA DE VISITA DE OBRA", "nos arquitectura", ""];
  OBRA_FIELDS.forEach(([k, l]) => { if (o[k]) L.push(`${l}: ${o[k]}`); });
  L.push("", `Fecha: ${fmtFecha(v.fecha)}${v.horario ? "   Horario: " + v.horario : ""}`);
  if (v.asistentes) L.push("", "ASISTENTES", v.asistentes);
  if (v.estado) L.push("", "ESTADO GENERAL DE LA OBRA", v.estado);
  L.push("", "ASUNTOS TRATADOS EN OBRA");
  apuntesPorFase().forEach(([fase, list], i) => { L.push("", `${i + 1}. ${fase.toUpperCase()}`, textoFase(fase, list, red)); });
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

/* Tipografía en PDF y Word (Figtree, licencia OFL) */
let PDFFONT = "helvetica";
let fuentesP;
function fuentes() {
  fuentesP ||= Promise.all(["400", "700"].map(w => fetch(`fonts/figtree-${w}.ttf`).then(r => r.ok ? r.arrayBuffer() : null))).then(([n, b]) => (n && b) ? { normal: new Uint8Array(n), bold: new Uint8Array(b) } : null).catch(() => null);
  return fuentesP;
}
function bytesBase64(u8) { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000)); return btoa(s); }

/* PDF */
function loadJsPDF() { return loadScript("vendor/jspdf.umd.min.js", () => window.jspdf); }
async function imgData(f) {
  let url;
  try { url = URL.createObjectURL(await traerArchivo(f)); } catch { return null; }
  return new Promise((res) => {
    const im = new Image();
    im.onload = () => {
      const sc = Math.min(1, 1200 / Math.max(im.naturalWidth, im.naturalHeight));
      const c = document.createElement("canvas"); c.width = Math.round(im.naturalWidth * sc); c.height = Math.round(im.naturalHeight * sc);
      c.getContext("2d").drawImage(im, 0, 0, c.width, c.height);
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
  if (fu) {
    try {
      doc.addFileToVFS("Figtree-Regular.ttf", bytesBase64(fu.normal)); doc.addFont("Figtree-Regular.ttf", "Figtree", "normal");
      doc.addFileToVFS("Figtree-Bold.ttf", bytesBase64(fu.bold)); doc.addFont("Figtree-Bold.ttf", "Figtree", "bold");
      PDFFONT = "Figtree";
    } catch { PDFFONT = "helvetica"; }
  }
  const W = 210, H = 297, M = 18, CW = W - 2 * M, BOTTOM = H - 18;
  let y = M;
  const ensure = (hh) => { if (y + hh > BOTTOM) { doc.addPage(); y = M; } };
  const write = (str, size = 10, style = "normal", gapAfter = 1.5, indent = 0) => {
    doc.setFont(PDFFONT, style); doc.setFontSize(size);
    const lh = size * 0.3528 * 1.4;
    for (const ln of doc.splitTextToSize(String(str || ""), CW - indent)) { ensure(lh); doc.text(ln, M + indent, y + lh * 0.75); y += lh; }
    y += gapAfter;
  };
  const rule = () => { ensure(4); doc.setDrawColor(200); doc.setLineWidth(0.2); doc.line(M, y, W - M, y); y += 4; };
  const heading = (t) => { y += 2; ensure(12); write(t.toUpperCase(), 8.5, "bold", 1); doc.setDrawColor(200); doc.setLineWidth(0.2); doc.line(M, y, W - M, y); y += 3; };

  const logo = await logoDoc();
  if (logo) { const lw = 30, lh = lw * 270 / 600; doc.addImage(logo, "PNG", (W - lw) / 2, y, lw, lh); y += lh + 4; }
  else {
    doc.setFont(PDFFONT, "bold"); doc.setFontSize(16); doc.text("nos", W / 2, y + 5, { align: "center" });
    doc.setFont(PDFFONT, "normal"); doc.setFontSize(6.5); doc.setTextColor(120); doc.text("A R Q U I T E C T U R A", W / 2, y + 9, { align: "center" }); doc.setTextColor(0);
    y += 14;
  }
  rule();
  write("ACTA DE VISITA DE OBRA", 13, "bold", 2);
  write(`${fmtFechaLarga(v.fecha)}${v.horario ? "  ·  " + v.horario : ""}`, 10, "normal", 3);

  heading("Datos de la obra");
  const kv = (l, val) => {
    if (!val) return;
    doc.setFontSize(9);
    const lines = doc.splitTextToSize(val, CW - 58); const lh = 9 * 0.3528 * 1.4;
    ensure(lh * lines.length);
    doc.setFont(PDFFONT, "bold"); doc.setTextColor(110); doc.text(l, M, y + lh * 0.75);
    doc.setFont(PDFFONT, "normal"); doc.setTextColor(0); lines.forEach((ln, i) => doc.text(ln, M + 58, y + lh * 0.75 + i * lh));
    y += lh * lines.length + 0.8;
  };
  OBRA_FIELDS.slice(0, 7).forEach(([k, l]) => kv(l, o[k]));
  if (OBRA_FIELDS.slice(7).some(([k]) => o[k])) { heading("Dirección facultativa"); OBRA_FIELDS.slice(7).forEach(([k, l]) => kv(l, o[k])); }
  if (v.asistentes) { heading("Asistentes"); write(v.asistentes, 10); }
  if (v.estado) { heading("Estado general de la obra"); write(v.estado, 10); }

  heading("Asuntos tratados en obra");
  const grupos = apuntesPorFase(o, lista);
  for (let i = 0; i < grupos.length; i++) {
    const [fase, list] = grupos[i];
    y += 1; write(`${i + 1}. ${fase}`, 11, "bold", 1);
    const t = textoFase(fase, list, red);
    if (t) write(t, 10, "normal", 2, 4);
    const fotos = list.flatMap(a => a.fotos || []);
    const colW = (CW - 4 - 6) / 2; let col = 0, rowH = 0;
    for (const f of fotos) {
      const im = await imgData(f);
      if (!im) continue;
      let w = colW, hh = colW * im.h / im.w; if (hh > 75) { hh = 75; w = hh * im.w / im.h; }
      if (col === 0) { ensure(hh + 4); rowH = 0; }
      else if (y + hh > BOTTOM) { y += rowH + 4; col = 0; ensure(hh + 4); rowH = 0; }
      doc.addImage(im.data, "JPEG", M + 4 + col * (colW + 6), y, w, hh);
      rowH = Math.max(rowH, hh);
      col++; if (col === 2) { y += rowH + 4; col = 0; }
    }
    if (col) y += rowH + 4;
  }

  y += 8; ensure(36);
  const firmas = [["El director de la obra", o.director_obra], ["El director de la ejecución", o.director_ejecucion], ["El constructor", o.constructor_obra]];
  const fw = (CW - 12) / 3;
  firmas.forEach(([l, n], i) => {
    const x = M + i * (fw + 6);
    doc.setFont(PDFFONT, "bold"); doc.setFontSize(8); doc.setTextColor(110); doc.text(doc.splitTextToSize(l.toUpperCase(), fw), x, y + 3);
    doc.setDrawColor(160); doc.line(x, y + 24, x + fw, y + 24);
    doc.setFont(PDFFONT, "normal"); doc.setTextColor(0); if (n) doc.text(doc.splitTextToSize(n, fw), x, y + 28);
  });

  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p); doc.setFont(PDFFONT, "normal"); doc.setFontSize(7.5); doc.setTextColor(130);
    doc.text(`${o.nombre || ""} · Acta de visita ${fmtFecha(v.fecha)}`, M, H - 10);
    doc.text(`${p} / ${pages}`, W - M, H - 10, { align: "right" });
  }
  return doc.output("blob");
}

/* Word (.docx) editable, con la misma estructura que el PDF */
function loadDocx() { return loadScript("vendor/docx.min.js", () => window.docx); }

async function construirDocx(o = curObra(), v = curVisita(), lista = apuntesOrden()) {
  await loadDocx();
  const D = window.docx;
  const { Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, WidthType, AlignmentType, ImageRun, BorderStyle, Footer, PageNumber, HeadingLevel } = D;
  const red = { ...(v.redaccion || {}), ...(v.id === S.route.visitaId ? (S.visitaQueue.redaccion || {}) : {}) };
  const FONT = "Figtree";
  const GRIS = "6E6E6E";
  const sinBorde = { top: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" }, bottom: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" }, left: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" }, right: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" }, insideHorizontal: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" }, insideVertical: { style: BorderStyle.NONE, size: 0, color: "FFFFFF" } };
  const t = (text, opts = {}) => new TextRun({ text: String(text ?? ""), font: FONT, size: opts.size || 20, bold: !!opts.bold, color: opts.color, characterSpacing: opts.spacing });
  // Un párrafo por línea, para que en Word se pueda editar cómodamente
  const parrafos = (texto, opts = {}) => String(texto || "").split(/\r?\n/).map(l => new Paragraph({ children: [t(l, opts)], spacing: { after: 60 }, indent: opts.indent ? { left: opts.indent } : undefined }));
  const titulo = (txt) => new Paragraph({ children: [t(txt.toUpperCase(), { size: 17, bold: true, color: GRIS, spacing: 20 })], spacing: { before: 280, after: 100 }, border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: "C8C8C8", space: 4 } } });
  const tablaKV = (pares) => new Table({
    width: { size: 100, type: WidthType.PERCENTAGE }, borders: sinBorde,
    rows: pares.map(([l, val]) => new TableRow({ children: [
      new TableCell({ width: { size: 32, type: WidthType.PERCENTAGE }, children: [new Paragraph({ children: [t(l, { size: 18, bold: true, color: GRIS })] })] }),
      new TableCell({ width: { size: 68, type: WidthType.PERCENTAGE }, children: parrafos(val, { size: 18 }) })
    ] }))
  });

  const logo = await logoDoc();
  const cabecera = logo
    ? [new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 240 }, border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: "C8C8C8", space: 8 } }, children: [new ImageRun({ type: "png", data: Uint8Array.from(atob(logo.split(",")[1]), c => c.charCodeAt(0)), transformation: { width: 120, height: 54 } })] })]
    : [new Paragraph({ alignment: AlignmentType.CENTER, children: [t("nos", { size: 32, bold: true })] }),
       new Paragraph({ alignment: AlignmentType.CENTER, spacing: { after: 240 }, border: { bottom: { style: BorderStyle.SINGLE, size: 4, color: "C8C8C8", space: 8 } }, children: [t("A R Q U I T E C T U R A", { size: 13, color: "787878" })] })];
  const hijos = [
    ...cabecera,
    new Paragraph({ heading: HeadingLevel.TITLE, spacing: { after: 60 }, children: [t("ACTA DE VISITA DE OBRA", { size: 26, bold: true })] }),
    new Paragraph({ spacing: { after: 120 }, children: [t(`${fmtFechaLarga(v.fecha)}${v.horario ? "  ·  " + v.horario : ""}`)] })
  ];

  hijos.push(titulo("Datos de la obra"));
  const datos = OBRA_FIELDS.slice(0, 7).filter(([k]) => o[k]).map(([k, l]) => [l, o[k]]);
  if (datos.length) hijos.push(tablaKV(datos));
  const df = OBRA_FIELDS.slice(7).filter(([k]) => o[k]).map(([k, l]) => [l, o[k]]);
  if (df.length) { hijos.push(titulo("Dirección facultativa")); hijos.push(tablaKV(df)); }
  hijos.push(titulo("Asistentes"));
  hijos.push(...parrafos(v.asistentes || " "));
  hijos.push(titulo("Estado general de la obra"));
  hijos.push(...parrafos(v.estado || " "));

  hijos.push(titulo("Asuntos tratados en obra"));
  const grupos = apuntesPorFase(o, lista);
  for (let i = 0; i < grupos.length; i++) {
    const [fase, list] = grupos[i];
    hijos.push(new Paragraph({ spacing: { before: 200, after: 80 }, children: [t(`${i + 1}. ${fase}`, { size: 22, bold: true })] }));
    hijos.push(...parrafos(textoFase(fase, list, red) || " ", { indent: 280 }));
    // Fotos en una tabla de 2 columnas
    const imgs = [];
    for (const f of list.flatMap(a => a.fotos || [])) {
      const im = await imgData(f);
      if (!im) continue;
      const bin = Uint8Array.from(atob(im.data.split(",")[1]), c => c.charCodeAt(0));
      let w = 300, hh = Math.round(300 * im.h / im.w); if (hh > 280) { hh = 280; w = Math.round(280 * im.w / im.h); }
      imgs.push(new ImageRun({ type: "jpg", data: bin, transformation: { width: w, height: hh } }));
    }
    if (imgs.length) {
      const filas = [];
      for (let k = 0; k < imgs.length; k += 2) filas.push(new TableRow({ children: [0, 1].map(j => new TableCell({ width: { size: 50, type: WidthType.PERCENTAGE }, children: [new Paragraph({ alignment: AlignmentType.CENTER, spacing: { before: 80, after: 80 }, children: imgs[k + j] ? [imgs[k + j]] : [] })] })) }));
      hijos.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, borders: sinBorde, rows: filas }));
    }
  }

  hijos.push(new Paragraph({ spacing: { before: 480 }, children: [] }));
  const firmas = [["El director de la obra", o.director_obra], ["El director de la ejecución", o.director_ejecucion], ["El constructor", o.constructor_obra]];
  hijos.push(new Table({
    width: { size: 100, type: WidthType.PERCENTAGE }, borders: sinBorde,
    rows: [new TableRow({ children: firmas.map(([l, n]) => new TableCell({ width: { size: 33, type: WidthType.PERCENTAGE }, children: [
      new Paragraph({ spacing: { after: 900 }, children: [t(l.toUpperCase(), { size: 16, bold: true, color: GRIS })] }),
      new Paragraph({ border: { top: { style: BorderStyle.SINGLE, size: 4, color: "A0A0A0", space: 4 } }, children: [t(n || "", { size: 18 })] })
    ] })) })]
  }));

  const fu = await fuentes();
  const doc = new Document({
    fonts: fu ? [{ name: "Figtree", data: fu.normal, characterSet: D.CharacterSet.ANSI }] : undefined,
    creator: "nos arquitectura", title: `Acta de visita ${o.nombre || ""} ${fmtFecha(v.fecha)}`,
    styles: { default: { document: { run: { font: FONT, size: 20 } } } },
    sections: [{
      properties: { page: { margin: { top: 1020, bottom: 1020, left: 1020, right: 1020 } } },
      footers: { default: new Footer({ children: [new Paragraph({ children: [t(`${o.nombre || ""} · Acta de visita ${fmtFecha(v.fecha)}    `, { size: 15, color: "828282" }), new TextRun({ children: [PageNumber.CURRENT, " / ", PageNumber.TOTAL_PAGES], font: FONT, size: 15, color: "828282" })] })] }) },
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
  const rows = [["Obra", "Fecha", "Hora", "Fase", "Nota", "Fotos", "Audio"]];
  apuntesOrden().forEach(a => rows.push([o.nombre || "", fmtFecha(v.fecha), fmtHora(a.ts), a.fase, (a.nota || "").replace(/\n/g, " "), String((a.fotos || []).length), a.audio ? "si" : "no"]));
  const csv = "﻿" + rows.map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(",")).join("\n");
  guardarArchivo(nombreArchivo("csv"), new Blob([csv], { type: "text/csv" }), "CSV");
}

/* ---------- finalizar y archivar obra ---------- */
function finalizarCard(o) {
  const estado = h("div", { class: "hint", role: "status" });
  const ya = S.archivadas[o.id] || o.archivada_en;
  const zipBtn = h("button", { class: "btn btn-secondary btn-block", style: "margin-top:10px" }, "1. Descargar carpeta de la obra (ZIP)");
  const delBtn = h("button", { class: "btn btn-danger btn-block", style: "margin-top:10px", disabled: !ya || S.readOnly }, "2. Borrar la obra de la aplicación");
  zipBtn.addEventListener("click", async () => {
    const r = await archivarObra(o, zipBtn, estado);
    zipBtn.disabled = false;
    if (r?.ok) {
      S.archivadas[o.id] = true;
      S.sb.from("obras").update({ archivada_en: new Date().toISOString() }).eq("id", o.id).then(() => {});
      estado.textContent = r.fallos ? `Carpeta descargada, pero ${r.fallos} archivo${r.fallos === 1 ? "" : "s"} no se pudo incluir. Revísala antes de borrar.` : "Carpeta descargada. Comprueba que se abre bien antes de borrar la obra.";
      delBtn.disabled = S.readOnly;
    }
  });
  armButton(delBtn, "2. Borrar la obra de la aplicación", "Pulsa otra vez: se borra todo de la aplicación (visitas, fotos y audios)", () => borrarObra(o.id, delBtn));
  return h("div", { class: "card", style: "margin-top:24px" },
    h("span", { class: "lbl", style: "margin-top:0" }, "Finalizar obra"),
    h("p", { class: "hint", style: "margin-top:0" }, "Cuando la obra termine, descarga una carpeta comprimida con todas las actas en PDF, las fotos y audios de cada visita y los datos completos. Después puedes borrarla de la aplicación para liberar espacio."),
    o.archivada_en ? h("p", { class: "hint" }, "Carpeta descargada el " + new Date(o.archivada_en).toLocaleDateString("es-ES") + ".") : null,
    zipBtn, estado, S.readOnly ? null : delBtn);
}

function loadZip() { return loadScript("vendor/jszip.min.js", () => window.JSZip); }

async function archivarObra(o, btn, estado) {
  btn.disabled = true;
  const set = (t) => { estado.textContent = t; };
  try {
    set("Preparando…");
    await loadZip();
    const zip = new window.JSZip();
    const raiz = zip.folder(limpio(o.nombre));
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
        const aj = { ...a, fotos: [], audio: null };
        for (const f of a.fotos || []) {
          nf++; const nombre = `fotos/${String(nf).padStart(2, "0")}_${limpio(a.fase)}.jpg`;
          try { carpeta.file(nombre, await traerArchivo(f)); aj.fotos.push(nombre); } catch { fallos++; }
        }
        if (a.audio) {
          na++;
          try { const b = await traerArchivo(a.audio); const nombre = `audios/${String(na).padStart(2, "0")}_${limpio(a.fase)}.${a.audio.formato === "webm" || /webm/.test(b.type) ? "webm" : "m4a"}`; carpeta.file(nombre, b); aj.audio = nombre; } catch { fallos++; }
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
    const blob = await zip.generateAsync({ type: "blob" }, (m) => set(`Comprimiendo… ${Math.round(m.percent)} %`));
    set("Guardando el archivo…");
    await guardarArchivo(`obra_${limpio(o.nombre)}_${isoHoy()}.zip`, blob, "ZIP");
    return { ok: true, fallos };
  } catch {
    set("No se pudo preparar la carpeta. Comprueba la conexión y vuelve a intentarlo.");
    return null;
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
    const datosF = Object.values(zip.files).find(f => !f.dir && /(^|\/)datos_obra\.json$/.test(f.name));
    if (!datosF) { set("Este ZIP no contiene datos_obra.json. Usa el ZIP de “Descargar carpeta de la obra”."); btn.disabled = false; return; }
    const base = datosF.name.replace(/datos_obra\.json$/, "");
    const d = JSON.parse(await datosF.async("string"));
    const obraId = uuid();
    const obra = { id: obraId, fases: Array.isArray(d.fases) && d.fases.length ? d.fases : [...DEFAULT_FASES] };
    OBRA_FIELDS.forEach(([k]) => { const legacy = Object.keys(LEGACY_KEYS).find(x => LEGACY_KEYS[x] === k); const val = d[k] ?? (legacy ? d[legacy] : ""); obra[k] = typeof val === "string" ? val : ""; });
    if (!obra.nombre) obra.nombre = "Obra importada";
    if (d.archivadaEn || d.archivada_en) obra.archivada_en = null;
    await q(S.sb.from("obras").insert(obra));
    const visitas = d.visitas || [];
    for (let i = 0; i < visitas.length; i++) {
      const v = visitas[i];
      const visitaId = uuid();
      await q(S.sb.from("visitas").insert({
        id: visitaId, obra_id: obraId, fecha: /^\d{4}-\d{2}-\d{2}/.test(v.fecha || "") ? v.fecha.slice(0, 10) : isoHoy(),
        horario: v.horario || "", asistentes: v.asistentes || "", estado: v.estado || "",
        fase_activa: v.faseActiva || v.fase_activa || obra.fases[0], redaccion: v.redaccion && typeof v.redaccion === "object" ? v.redaccion : {}
      }));
      const aps = v.apuntes || [];
      for (let j = 0; j < aps.length; j++) {
        const a = aps[j];
        set(`Visita ${i + 1} de ${visitas.length} · apunte ${j + 1} de ${aps.length}…`);
        const fotos = [];
        for (const nombre of a.fotos || []) {
          const zf = typeof nombre === "string" && zip.file(`${base}${v.carpeta}/${nombre}`);
          if (!zf) { fallos++; continue; }
          try { const r = await subir(await zf.async("blob"), "image/jpeg", "jpg", obraId, visitaId); URL.revokeObjectURL(r.localUrl); fotos.push({ path: r.path }); } catch { fallos++; }
        }
        let audio = null;
        if (typeof a.audio === "string") {
          const zf = zip.file(`${base}${v.carpeta}/${a.audio}`);
          if (!zf) fallos++;
          else try {
            const webm = /\.webm$/i.test(a.audio);
            const r = await subir(await zf.async("blob"), webm ? "audio/webm" : "audio/mp4", webm ? "webm" : "m4a", obraId, visitaId);
            URL.revokeObjectURL(r.localUrl);
            audio = { path: r.path, nombre: a.audio.split("/").pop(), formato: webm ? "webm" : "mp4" };
          } catch { fallos++; }
        }
        const ts = typeof a.ts === "number" ? new Date(a.ts).toISOString() : (a.ts || new Date().toISOString());
        await q(S.sb.from("apuntes").insert({ visita_id: visitaId, obra_id: obraId, ts, fase: a.fase || "Otros", nota: a.nota || "", fotos, audio }));
      }
    }
    await cargarObras();
    set(fallos ? `Obra importada, pero ${fallos} foto${fallos === 1 ? "" : "s"} o audio${fallos === 1 ? "" : "s"} no se pudo subir.` : "Obra importada.");
    toast("Obra importada", !!fallos);
    setTimeout(() => go("obra-" + obraId), 1200);
  } catch {
    set("Se interrumpió la importación. Lo ya importado se ha guardado; revisa la obra antes de repetir para no duplicar.");
    btn.disabled = false;
  }
}

/* ---------- visor ---------- */
function lightbox(url) {
  const lb = document.getElementById("lightbox");
  lb.replaceChildren(h("div", { class: "imgw", onclick: closeLightbox }, h("img", { src: url, alt: "Foto ampliada" })), h("div", { class: "bar" }, h("button", { class: "btn", onclick: closeLightbox }, "Cerrar")));
  lb.hidden = false;
}
function closeLightbox() { const lb = document.getElementById("lightbox"); lb.hidden = true; lb.replaceChildren(); }
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeLightbox(); });

/* ---------- app instalable ---------- */
if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});

init();
})();
