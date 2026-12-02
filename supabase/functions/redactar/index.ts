// Edge Function "redactar": convierte los apuntes de una visita en texto de acta con la API de Claude.
// Solo la pueden usar miembros del equipo. Requiere el secreto ANTHROPIC_API_KEY en el proyecto de Supabase.
import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const MODEL = Deno.env.get("ANTHROPIC_MODEL") ?? "claude-sonnet-5-5";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "method" }, 405);

  const auth = req.headers.get("Authorization") ?? "";
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY")!, {
    global: { headers: { Authorization: auth } },
  });
  const { data: esMiembro, error: e1 } = await sb.rpc("puede_editar");
  if (e1 || !esMiembro) return json({ error: "not_granted" }, 403);

  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) return json({ error: "sin_clave" }, 500);

  let body: { obra?: string; fecha?: string; estado?: string; material?: { fase: string; apuntes: string[] }[] };
  try { body = await req.json(); } catch { return json({ error: "invalid_json" }, 400); }
  const material = (body.material ?? []).slice(0, 40);
  if (!material.length) return json({ error: "vacio" }, 400);

  const prompt = `Eres arquitecto de la dirección facultativa en España y redactas el apartado "Asuntos tratados en obra" de un acta de visita de obra.
Obra: ${body.obra ?? ""}. Fecha: ${body.fecha ?? ""}.
Estado general anotado: ${body.estado || "(no indicado)"}

Para cada fase, convierte los apuntes de campo en texto de acta:
- Puntos numerados (1., 2., …), uno por asunto, en frases completas, tono técnico y objetivo, en español de España.
- Indica con claridad lo que hay que corregir y quién, solo si aparece en los apuntes.
- No inventes datos, medidas, nombres ni plazos. Si un apunte no tiene texto, omítelo.
Devuelve SOLO un objeto JSON cuyas claves son exactamente los nombres de fase dados y cuyos valores son el texto redactado.

${JSON.stringify(material)}`;

  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model: MODEL, max_tokens: 4000, messages: [{ role: "user", content: prompt }] }),
  });
  if (r.status === 429) return json({ error: "rate_limited" }, 429);
  if (!r.ok) return json({ error: "upstream", status: r.status }, 502);
  const out = await r.json();
  const text: string = (out.content ?? []).filter((c: { type: string }) => c.type === "text").map((c: { text: string }) => c.text).join("");
  const m = text.match(/\{[\s\S]*\}/);
  if (!m) return json({ error: "invalid_json" }, 502);
  try { return json({ redaccion: JSON.parse(m[0]) }); } catch { return json({ error: "invalid_json" }, 502); }
});
