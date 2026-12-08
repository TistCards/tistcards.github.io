// Panel TistCards · puente con el Publicador del celular.
// No modifica el Publicador: lee su calendario por la API local (127.0.0.1:3000)
// y lo copia a tu repo privado tistcards-datos (publicador.json) cada 5 minutos.
// Los cambios que pidas desde el panel (cambiar fecha/texto, borrar una programada)
// llegan en publicador-cambios.json y se aplican acá con la misma API del Publicador.
// Además, cada 3 horas guarda las estadísticas de Instagram y YouTube en redes.json
// usando las cuentas que ya conectaste en el Publicador (solo lectura) y acumula el
// historial día por día, sin límite de tiempo.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';

const DIR = path.dirname(new URL(import.meta.url).pathname);
const PUB = process.env.PUBLICADOR_DIR || path.join(os.homedir(), 'publicador');
const TOKEN = fs.readFileSync(path.join(DIR, 'token'), 'utf8').trim();
const ESTADO = path.join(DIR, 'estado.json');
const CADA = 5 * 60e3;
const CADA_REDES = 3 * 3600e3;
process.env.TZ = process.env.TZ || 'America/Argentina/Buenos_Aires';

function env() {
  const o = {};
  try {
    for (const l of fs.readFileSync(path.join(PUB, '.env'), 'utf8').split(/\r?\n/)) {
      const m = l.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/); if (m) o[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch {}
  return o;
}
const E = env();
const LOCAL = `http://127.0.0.1:${E.PORT || 3000}`;
const PW = (E.APP_PASSWORD || '').trim();
const CLAVE = PW ? crypto.createHmac('sha256', PW).update('publicador-clave-claude').digest('hex').slice(0, 40) : '';

const log = (...a) => console.log(new Date().toISOString(), ...a);
const leer = () => { try { return JSON.parse(fs.readFileSync(ESTADO, 'utf8')); } catch { return { hechos: [] }; } };
const guardar = (s) => fs.writeFileSync(ESTADO, JSON.stringify(s));

async function local(p, opts = {}) {
  const r = await fetch(LOCAL + p, { ...opts, headers: { ...(opts.headers || {}), ...(CLAVE ? { Authorization: 'Bearer ' + CLAVE } : {}), 'Content-Type': 'application/json' } });
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(b.error || ('Publicador ' + r.status));
  return b;
}
async function gh(p, opts = {}) {
  const r = await fetch((process.env.GH_API || 'https://api.github.com') + p, { ...opts, headers: { Authorization: 'token ' + TOKEN, Accept: 'application/vnd.github+json', 'User-Agent': 'panel-tistcards', ...(opts.headers || {}) } });
  if (r.status === 404) return null;
  const b = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error('GitHub ' + r.status + ' ' + (b.message || ''));
  return b;
}
let REPO = null;
async function repo() { if (!REPO) { const u = await gh('/user'); REPO = `${u.login}/tistcards-datos`; } return REPO; }
async function leerArchivo(nombre) {
  const f = await gh(`/repos/${await repo()}/contents/${nombre}`);
  if (!f) return { sha: null, data: null };
  return { sha: f.sha, data: JSON.parse(Buffer.from(f.content, 'base64').toString('utf8')) };
}
async function escribir(nombre, data, msg) {
  const { sha } = await leerArchivo(nombre);
  await gh(`/repos/${await repo()}/contents/${nombre}`, { method: 'PUT', body: JSON.stringify({ message: msg, content: Buffer.from(JSON.stringify(data)).toString('base64'), ...(sha ? { sha } : {}) }) });
}

const resumen = (p) => ({
  id: p.id,
  fecha: p.scheduledAt || null,
  estado: p.status,
  texto: String(p.caption || '').slice(0, 600),
  titulo: p.youtubeTitle || '',
  tipo: /^image\//.test(p.media?.mime || '') ? 'imagen' : 'video',
  redes: Object.fromEntries(Object.entries(p.targets || {}).map(([n, t]) => [n, { estado: t.status, url: t.url || null, error: t.error || null, publicada: t.publishedAt || null, ...(t.metrics ? { metricas: t.metrics, metricasAt: t.metricsAt || null } : {}) }])),
});

async function aplicarCambios(s) {
  const { data } = await leerArchivo('publicador-cambios.json');
  const lista = Array.isArray(data) ? data : [];
  const hechos = new Set(s.hechos.map(h => h.cid));
  for (const c of lista) {
    if (!c?.cid || hechos.has(c.cid)) continue;
    let ok = true, error = null;
    try {
      if (c.accion === 'redes') { s.pedirRedes = true; try { await local('/api/metrics/refresh', { method: 'POST' }); } catch (e) { log('métricas:', e.message); } s.hechos.push({ cid: c.cid, ok: true, error: null, cuando: new Date().toISOString() }); continue; }
      const actual = (await local('/api/posts')).find(p => p.id === c.id);
      if (!actual) throw new Error('Ya no existe en el Publicador');
      if (!['programada', 'pendiente'].includes(actual.status)) throw new Error('Ya salió o se está publicando: no se toca');
      if (c.accion === 'borrar') await local('/api/posts/' + c.id, { method: 'DELETE' });
      else {
        const body = {};
        if (c.fecha) {
          if (new Date(c.fecha) <= new Date(Date.now() + 2 * 60e3)) throw new Error('La fecha nueva ya pasó');
          body.scheduledAt = new Date(c.fecha).toISOString();
        }
        if (typeof c.texto === 'string') body.caption = c.texto;
        if (!Object.keys(body).length) throw new Error('Cambio vacío');
        await local('/api/posts/' + c.id, { method: 'PATCH', body: JSON.stringify(body) });
      }
    } catch (e) { ok = false; error = e.message; }
    s.hechos.push({ cid: c.cid, id: c.id, ok, error, cuando: new Date().toISOString() });
    log('cambio', c.cid, c.accion, ok ? 'ok' : error);
  }
  s.hechos = s.hechos.slice(-200);
}

async function vuelta() {
  const s = leer();
  try { await aplicarCambios(s); } catch (e) { log('cambios:', e.message); }
  guardar(s);
  const posts = (await local('/api/posts')).map(resumen);
  const firma = crypto.createHash('sha1').update(JSON.stringify([posts, s.hechos])).digest('hex');
  if (firma === s.firma && Date.now() - (s.subido || 0) < 30 * 60e3) return;
  await escribir('publicador.json', { actualizado: new Date().toISOString(), posts, hechos: s.hechos }, 'Publicador: calendario');
  s.firma = firma; s.subido = Date.now(); guardar(s);
  log('subido', posts.length, 'publicaciones');
}
async function vueltaCompleta(forzarRedes) {
  await vuelta();
  const s = leer();
  if (forzarRedes || s.pedirRedes || Date.now() - (s.redesAt || 0) > CADA_REDES) {
    s.pedirRedes = false; s.redesAt = Date.now(); guardar(s);
    await redes();
  }
}

// ---------------- Estadísticas de Instagram y YouTube ----------------
// Usa las cuentas conectadas en el Publicador (data/db.json), sin modificarlo.
const cuentas = () => { try { return JSON.parse(fs.readFileSync(path.join(PUB, 'data', 'db.json'), 'utf8')).accounts || {}; } catch { return {}; } };
async function api(url, opts) {
  const r = await fetch(url, opts); const t = await r.text(); let b = {}; try { b = JSON.parse(t); } catch {}
  if (!r.ok) throw new Error(String(b?.error?.message || b?.error_description || b?.error || r.status));
  return b;
}
const dia = (d) => d.toLocaleDateString('sv');
const corto = (x, n = 140) => { x = String(x || '').replace(/\s+/g, ' ').trim(); return x.length > n ? x.slice(0, n - 1) + '…' : x; };
const IG_DIAS_ATRAS = 730, IG_LLAMADAS = 60, IG_MEDIA_INSIGHTS = 80;

async function instagram(prev, st) {
  const a = cuentas().instagram; if (!a) throw new Error('Instagram no está conectado en el Publicador');
  const G = a.host || (String(a.accessToken).startsWith('IG') ? 'https://graph.instagram.com/v23.0' : 'https://graph.facebook.com/v23.0');
  const q = (o) => new URLSearchParams({ ...o, access_token: a.accessToken });
  const me = await api(`${G}/${a.userId}?${q({ fields: 'followers_count,media_count' })}`);
  const rows = new Map((prev.ig?.rows || []).map(r => [r.date, { ...r }]));
  // Totales por día: los 3 últimos siempre (se van completando) y los que falten hacia atrás
  const pend = [];
  const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
  for (let i = 0; i <= IG_DIAS_ATRAS && pend.length < IG_LLAMADAS; i++) {
    const d = new Date(hoy); d.setDate(d.getDate() - i); const k = dia(d);
    if (st.igLimite && k < st.igLimite) break;
    if (i <= 2 || !rows.has(k) || rows.get(k).src !== 'pub') pend.push(d);
  }
  for (const d of pend) {
    const k = dia(d), since = Math.floor(d / 1000), until = since + 86400;
    try {
      const b = await api(`${G}/${a.userId}/insights?${q({ metric: 'reach,views,total_interactions', metric_type: 'total_value', period: 'day', since, until })}`);
      const v = Object.fromEntries((b.data || []).map(x => [x.name, x.total_value?.value ?? 0]));
      rows.set(k, { ...(rows.get(k) || {}), date: k, reach: +v.reach || 0, views: +v.views || 0, inter: +v.total_interactions || 0, src: 'pub' });
    } catch (e) {
      if (k < dia(new Date(Date.now() - 20 * 864e5))) { st.igLimite = k; log('Instagram no da datos antes de', k); break; }
      throw e;
    }
  }
  const t = rows.get(dia(new Date())) || { date: dia(new Date()), reach: 0, views: 0, inter: 0 };
  t.fol = me.followers_count; rows.set(t.date, t);
  // Todas las publicaciones de la cuenta (desde siempre)
  const media = []; let url = `${G}/${a.userId}/media?${q({ fields: 'id,caption,media_type,media_product_type,permalink,timestamp,like_count,comments_count', limit: 100 })}`;
  while (url && media.length < 5000) { const b = await api(url); media.push(...(b.data || [])); url = b.paging?.next || null; }
  const antes = new Map((prev.posts || []).filter(p => p.red === 'instagram').map(p => [p.url, p]));
  let llamadas = 0;
  const posts = [];
  for (const m of media) {
    const viejo = antes.get(m.permalink), reciente = Date.now() - new Date(m.timestamp) < 60 * 864e5;
    let views = viejo?.views ?? null, reach = viejo?.reach ?? null;
    if ((reciente || viejo?.views == null || viejo?.src !== 'pub') && llamadas < IG_MEDIA_INSIGHTS) {
      llamadas++;
      try { const b = await api(`${G}/${m.id}/insights?${q({ metric: 'views,reach' })}`); const v = Object.fromEntries((b.data || []).map(x => [x.name, x.values?.[0]?.value ?? x.total_value?.value ?? 0])); views = +v.views || 0; reach = +v.reach || 0; }
      catch {}
    }
    posts.push({ fecha: m.timestamp, red: 'instagram', texto: corto(m.caption), url: m.permalink, tipo: m.media_product_type === 'REELS' ? 'reel' : String(m.media_type || '').toLowerCase(), views, reach, likes: m.like_count ?? null, comentarios: m.comments_count ?? null, estado: 'publicado', src: 'pub' });
  }
  return { ig: { followers: me.followers_count, media: me.media_count, rows: [...rows.values()].sort((x, y) => x.date.localeCompare(y.date)) }, posts };
}

async function youtube(prev, st) {
  const a = cuentas().youtube; if (!a) throw new Error('YouTube no está conectado en el Publicador');
  let tok = a.accessToken;
  if (!(a.expiresAt - Date.now() > 120e3)) {
    if (!E.YT_CLIENT_ID || !E.YT_CLIENT_SECRET) throw new Error('Faltan las claves de YouTube en el .env del Publicador');
    tok = (await api('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({ client_id: E.YT_CLIENT_ID, client_secret: E.YT_CLIENT_SECRET, grant_type: 'refresh_token', refresh_token: a.refreshToken }) })).access_token;
  }
  const H = { headers: { Authorization: 'Bearer ' + tok } }, Y = 'https://www.googleapis.com/youtube/v3';
  const ch = (await api(`${Y}/channels?part=statistics,contentDetails&mine=true`, H)).items?.[0];
  if (!ch) throw new Error('No encontré el canal de YouTube');
  const ids = []; let page = '';
  do { const b = await api(`${Y}/playlistItems?part=contentDetails&maxResults=50&playlistId=${ch.contentDetails.relatedPlaylists.uploads}${page ? '&pageToken=' + page : ''}`, H); ids.push(...b.items.map(i => i.contentDetails.videoId)); page = b.nextPageToken; } while (page && ids.length < 5000);
  const vids = [];
  for (let i = 0; i < ids.length; i += 50) vids.push(...(await api(`${Y}/videos?part=snippet,statistics,contentDetails&id=${ids.slice(i, i + 50).join(',')}`, H)).items);
  const seg = (d) => { const m = String(d).match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/) || []; return (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0); };
  const posts = vids.map(v => ({ fecha: v.snippet.publishedAt, red: 'youtube', texto: corto(v.snippet.title), url: seg(v.contentDetails.duration) <= 180 ? `https://youtube.com/shorts/${v.id}` : `https://www.youtube.com/watch?v=${v.id}`, tipo: seg(v.contentDetails.duration) <= 180 ? 'short' : 'video', views: +v.statistics.viewCount || 0, likes: +v.statistics.likeCount || 0, comentarios: +v.statistics.commentCount || 0, estado: 'publicado', src: 'pub' }));
  // Foto del canal de cada día (totales). La diferencia entre un día y el anterior da lo que pasó ese día.
  const s = ch.statistics, likes = posts.reduce((t, p) => t + p.likes, 0);
  const snap = new Map((prev.yt?.snap || []).map(x => [x.date, x]));
  snap.set(dia(new Date()), { date: dia(new Date()), views: +s.viewCount || 0, subs: +s.subscriberCount || 0, likes });
  const snaps = [...snap.values()].sort((x, y) => x.date.localeCompare(y.date));
  const rows = new Map((prev.yt?.rows || []).map(r => [r.date, r]));
  for (let i = 1; i < snaps.length; i++) {
    const p = snaps[i - 1], c = snaps[i], d0 = new Date(c.date + 'T12:00'); d0.setDate(d0.getDate() - 1);
    if (dia(d0) !== p.date) continue; // falta el día anterior: no se puede calcular
    rows.set(c.date, { date: c.date, views: Math.max(0, c.views - p.views), subs: c.subs - p.subs, min: rows.get(c.date)?.min || 0, likes: Math.max(0, c.likes - p.likes), src: 'pub' });
  }
  return { yt: { subs: +s.subscriberCount || 0, videos: +s.videoCount || 0, totalViews: +s.viewCount || 0, rows: [...rows.values()].sort((x, y) => x.date.localeCompare(y.date)), snap: snaps }, posts };
}

async function redes() {
  const st = leer();
  const { data: prev0 } = await leerArchivo('redes.json');
  const prev = prev0 || {};
  const out = { ...prev, errores: [], fuente: 'publicador' };
  const nuevos = [];
  try { const r = await instagram(prev, st); out.ig = r.ig; nuevos.push(...r.posts); } catch (e) { out.errores.push('Instagram: ' + e.message); log('Instagram:', e.message); }
  try { const r = await youtube(prev, st); out.yt = r.yt; nuevos.push(...r.posts); } catch (e) { out.errores.push('YouTube: ' + e.message); log('YouTube:', e.message); }
  // Publicaciones: las nuevas reemplazan a las viejas con el mismo enlace; las viejas que ya no vienen se conservan
  const porUrl = new Map((prev.posts || []).map(p => [p.url, p]));
  for (const p of nuevos) porUrl.set(p.url, p);
  out.posts = [...porUrl.values()].sort((x, y) => String(x.fecha).localeCompare(String(y.fecha)));
  out.actualizado = new Date().toISOString();
  const s2 = leer(); s2.igLimite = st.igLimite; guardar(s2);
  await escribir('redes.json', out, 'Publicador: estadísticas de redes');
  log('redes: IG', out.ig?.rows?.length || 0, 'días · YT', out.yt?.rows?.length || 0, 'días ·', out.posts.length, 'publicaciones', out.errores.length ? '· ' + out.errores.join(' | ') : '');
}

async function loop() {
  try { await vueltaCompleta(); } catch (e) { log('error:', e.message); }
  setTimeout(loop, CADA);
}
if (process.argv.includes('--una')) vueltaCompleta(true).then(() => log('listo')).catch(e => { log('error:', e.message); process.exit(1); });
else loop();
