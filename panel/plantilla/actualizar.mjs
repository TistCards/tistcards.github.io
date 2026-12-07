// Trae Instagram y YouTube (Windsor.ai) y los guarda en redes.json.
// Lo corre GitHub Actions dos veces por día. Si una fuente falla, se conserva lo que había.
import { readFileSync, writeFileSync } from "node:fs";

const WK = process.env.WINDSOR_API_KEY;
let prev = {};
try { prev = JSON.parse(readFileSync("redes.json", "utf8")); } catch {}
const out = { ...prev, errores: [] };

async function windsor(connector, fields, preset) {
  const q = new URLSearchParams({ api_key: WK, fields: fields.join(",") });
  if (preset) q.set("date_preset", preset);
  const r = await fetch(`https://connectors.windsor.ai/${connector}?${q}`);
  if (!r.ok) throw new Error(`${connector}: HTTP ${r.status}`);
  const j = await r.json();
  return Array.isArray(j) ? j : (j.data || []);
}
const sortByDate = a => a.filter(x => x.date).sort((x, y) => x.date.localeCompare(y.date));
const cut = (s, n = 140) => { s = String(s || "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1) + "…" : s; };

async function paso(nombre, fn) { try { await fn(); } catch (e) { out.errores.push(`${nombre}: ${e.message}`); } }

if (WK) {
  await paso("Instagram", async () => {
    const rows = sortByDate(await windsor("instagram", ["date", "reach", "views", "total_interactions"], "last_30d"))
      .map(x => ({ date: x.date, reach: +x.reach || 0, views: +x.views || 0, inter: +x.total_interactions || 0 }));
    const info = await windsor("instagram", ["followers_count", "media_count"], "last_3d");
    out.ig = { followers: +(info[0]?.followers_count ?? prev.ig?.followers ?? 0), rows: rows.length ? rows : prev.ig?.rows || [] };
  });
  await paso("Publicaciones de Instagram", async () => {
    const media = await windsor("instagram", ["timestamp", "media_caption", "media_permalink", "media_type", "media_views"], "last_30d");
    const ig = media.filter(m => m.timestamp).map(m => ({ fecha: m.timestamp, red: "instagram", texto: cut(m.media_caption), url: m.media_permalink, tipo: m.media_type, views: +m.media_views || 0, estado: "publicado" }));
    const viejos = (prev.posts || []).filter(p => p.red === "instagram" && p.estado === "publicado" && !ig.some(n => n.url === p.url));
    out.posts = [...(prev.posts || []).filter(p => !(p.red === "instagram" && p.estado === "publicado")), ...viejos, ...ig];
  });
  await paso("YouTube", async () => {
    const rows = sortByDate(await windsor("youtube", ["date", "views", "subscribers_gained", "subscribers_lost", "estimated_minutes_watched", "likes"], "last_30d"))
      .map(x => ({ date: x.date, views: +x.views || 0, subs: (+x.subscribers_gained || 0) - (+x.subscribers_lost || 0), min: +x.estimated_minutes_watched || 0, likes: +x.likes || 0 }));
    const info = await windsor("youtube", ["subscriber_count", "video_count", "view_count"], "last_3d");
    out.yt = { subs: +(info[0]?.subscriber_count ?? prev.yt?.subs ?? 0), videos: +(info[0]?.video_count ?? 0), totalViews: +(info[0]?.view_count ?? 0), rows: rows.length ? rows : prev.yt?.rows || [] };
  });
} else out.errores.push("Falta el secreto WINDSOR_API_KEY: Instagram y YouTube no se actualizan.");

out.actualizado = new Date().toISOString();
writeFileSync("redes.json", JSON.stringify(out, null, 1));
console.log("Listo.", out.errores.length ? "Avisos: " + out.errores.join(" | ") : "Sin errores.");
