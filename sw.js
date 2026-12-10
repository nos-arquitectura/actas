// Guarda la "carcasa" de la app para que abra rápido. Los datos siempre se piden a Supabase.
const CACHE = "nos-actas-v25";
const SHELL = ["./", "index.html", "app.css", "app.js", "config.js", "manifest.webmanifest", "icons/icon-192.png", "logo.png", "fonts/figtree-400.woff2", "fonts/figtree-500.woff2", "fonts/figtree-700.woff2", "logo-doc.png", "vendor/supabase.min.js", "vendor/jspdf.umd.min.js", "vendor/jszip.min.js",
  // para hacer el acta (PDF y Word) sin conexión
  "fonts/figtree-300.ttf", "fonts/figtree-400.ttf", "vendor/docx.min.js"];
self.addEventListener("install", (e) => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener("activate", (e) => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE && !k.startsWith("nos-fuentes")).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  // Red primero (para recibir siempre la última versión); si no hay conexión, la copia guardada.
  e.respondWith(fetch(e.request, { cache: "no-cache" }).then(r => { const copy = r.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); return r; })
    .catch(() => caches.match(e.request).then(r => r || caches.match("index.html"))));
});
