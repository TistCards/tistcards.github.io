// Panel TistCards · puente con el Publicador del celular.
// No modifica el Publicador: lee su calendario por la API local (127.0.0.1:3000)
// y lo copia a tu repo privado tistcards-datos (publicador.json) cada 5 minutos.
// Los cambios que pidas desde el panel (cambiar fecha/texto, borrar una programada)
// llegan en publicador-cambios.json y se aplican acá con la misma API del Publicador.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';

const DIR = path.dirname(new URL(import.meta.url).pathname);
const PUB = process.env.PUBLICADOR_DIR || path.join(os.homedir(), 'publicador');
const TOKEN = fs.readFileSync(path.join(DIR, 'token'), 'utf8').trim();
const ESTADO = path.join(DIR, 'estado.json');
const CADA = 5 * 60e3;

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
  redes: Object.fromEntries(Object.entries(p.targets || {}).map(([n, t]) => [n, { estado: t.status, url: t.url || null, error: t.error || null }])),
});

async function aplicarCambios(s) {
  const { data } = await leerArchivo('publicador-cambios.json');
  const lista = Array.isArray(data) ? data : [];
  const hechos = new Set(s.hechos.map(h => h.cid));
  for (const c of lista) {
    if (!c?.cid || hechos.has(c.cid)) continue;
    let ok = true, error = null;
    try {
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

async function loop() {
  try { await vuelta(); } catch (e) { log('error:', e.message); }
  setTimeout(loop, CADA);
}
if (process.argv.includes('--una')) vuelta().then(() => log('listo')).catch(e => { log('error:', e.message); process.exit(1); });
else loop();
