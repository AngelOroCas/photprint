// Lee la metadata de la biblioteca de Fotos de macOS (Photos.sqlite) en SOLO LECTURA.
// No toca los originales ni sale de tu máquina: solo fecha, coordenadas y puntajes.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';

const bplist = createRequire(import.meta.url)('bplist-parser');

const APPLE_EPOCH = 978307200; // 2001-01-01 en segundos unix
const DAY = 86400;

export function defaultLibrary() {
  return path.join(os.homedir(), 'Pictures', 'Photos Library.photoslibrary');
}

// period: { startDay, endDay } en "días locales" (número de día desde epoch, inclusivo).
export function extractPhotos(library, period) {
  const dbPath = path.join(library, 'database', 'Photos.sqlite');
  if (!fs.existsSync(dbPath)) {
    throw new Error(`No encontré la base de datos de Fotos en ${dbPath}`);
  }
  let db;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
  } catch (e) {
    throw new Error(
      `No pude abrir ${dbPath} (${e.message}). Si es un tema de permisos: ` +
        'Ajustes del Sistema → Privacidad y seguridad → Acceso total al disco → activa tu terminal.'
    );
  }
  const sysTz = -new Date().getTimezoneOffset() * 60;
  // margen de ±1 día: el filtro fino se hace con la hora local de cada foto
  const t0 = (period.startDay - 1) * DAY - APPLE_EPOCH;
  const t1 = (period.endDay + 2) * DAY - APPLE_EPOCH;
  const rows = db
    .prepare(
      `SELECT a.ZUUID uuid, a.ZDATECREATED ts, a.ZLATITUDE lat, a.ZLONGITUDE lon,
              a.ZKIND kind, a.ZFAVORITE fav, a.ZOVERALLAESTHETICSCORE aes,
              a.ZCURATIONSCORE cur, a.ZISDETECTEDSCREENSHOT shot,
              aa.ZTIMEZONEOFFSET tz, m.ZTITLE moment
         FROM ZASSET a
         LEFT JOIN ZADDITIONALASSETATTRIBUTES aa ON aa.Z_PK = a.ZADDITIONALATTRIBUTES
         LEFT JOIN ZMOMENT m ON m.Z_PK = a.ZMOMENT
        WHERE a.ZTRASHEDSTATE = 0 AND a.ZHIDDEN = 0 AND a.ZVISIBILITYSTATE = 0
          AND a.ZDATECREATED >= ? AND a.ZDATECREATED < ?
        ORDER BY a.ZDATECREATED`
    )
    .all(t0, t1);
  db.close();

  const photos = [];
  for (const r of rows) {
    const tz = r.tz ?? sysTz;
    const localMs = (r.ts + APPLE_EPOCH + tz) * 1000; // "hora de pared" codificada como UTC
    const day = Math.floor(localMs / 864e5);
    if (day < period.startDay || day > period.endDay) continue;
    const geo =
      r.lat != null && r.lon != null &&
      Math.abs(r.lat) <= 90 && Math.abs(r.lon) <= 180 &&
      !(r.lat === 0 && r.lon === 0);
    photos.push({
      uuid: r.uuid,
      localMs,
      utcMs: (r.ts + APPLE_EPOCH) * 1000, // instante real: para calcular la posición del sol
      day,
      geo,
      lat: geo ? r.lat : null,
      lon: geo ? r.lon : null,
      video: r.kind === 1,
      fav: !!r.fav,
      shot: !!r.shot,
      score: (r.fav ? 1 : 0) + (r.aes ?? 0) + 0.5 * (r.cur ?? 0),
      // Fotos puntúa casi en cero los documentos, códigos y fotos fallidas: esas no van al video
      dull: !r.fav && r.aes != null && r.aes < 0.2,
      moment: r.moment || null,
    });
  }
  return photos;
}

// "Casa": la celda (~50 km) con más días distintos de fotos en los 12 meses previos al fin del periodo.
// Así un periodo corto (una semana de viaje) sigue sabiendo dónde vives.
export function findHome(library, endDay) {
  const db = new DatabaseSync(path.join(library, 'database', 'Photos.sqlite'), { readOnly: true });
  const t1 = (endDay + 1) * DAY - APPLE_EPOCH;
  const row = db
    .prepare(
      `SELECT AVG(ZLATITUDE) lat, AVG(ZLONGITUDE) lon,
              COUNT(DISTINCT CAST(ZDATECREATED / 86400 AS INTEGER)) days
         FROM ZASSET
        WHERE ZTRASHEDSTATE = 0 AND ZLATITUDE BETWEEN -90 AND 90 AND ZLONGITUDE BETWEEN -180 AND 180
          AND NOT (ZLATITUDE = 0 AND ZLONGITUDE = 0)
          AND ZDATECREATED >= ? AND ZDATECREATED < ?
        GROUP BY ROUND(ZLATITUDE * 2), ROUND(ZLONGITUDE * 2)
        ORDER BY days DESC LIMIT 1`
    )
    .get(t1 - 365 * DAY, t1);
  db.close();
  return row ? { lat: row.lat, lon: row.lon } : null;
}

// Jerarquía de lugares que Fotos ya calculó para cada foto (POI → parque → barrio → ciudad…),
// guardada como plist binario. Devuelve Map uuid → [{ name, area(m²) }]. Todo offline.
const infoCache = new Map();
export function loadPlaceInfos(library, uuids) {
  const out = new Map();
  const missing = uuids.filter((u) => !infoCache.has(u));
  if (missing.length) {
    const db = new DatabaseSync(path.join(library, 'database', 'Photos.sqlite'), { readOnly: true });
    for (let i = 0; i < missing.length; i += 200) {
      const chunk = missing.slice(i, i + 200);
      const rows = db
        .prepare(
          `SELECT a.ZUUID uuid, aa.ZREVERSELOCATIONDATA d
             FROM ZASSET a JOIN ZADDITIONALASSETATTRIBUTES aa ON aa.Z_PK = a.ZADDITIONALATTRIBUTES
            WHERE a.ZUUID IN (${chunk.map(() => '?').join(',')})`
        )
        .all(...chunk);
      for (const r of rows) infoCache.set(r.uuid, r.d ? decodePlaceInfos(r.d) : null);
    }
    db.close();
    for (const u of missing) if (!infoCache.has(u)) infoCache.set(u, null);
  }
  for (const u of uuids) if (infoCache.get(u)) out.set(u, infoCache.get(u));
  return out;
}

function decodePlaceInfos(buf) {
  try {
    const [root] = bplist.parseBuffer(Buffer.from(buf));
    const O = root.$objects;
    const d = (v) => (v && typeof v === 'object' && 'UID' in v ? O[v.UID] : v);
    const mapItem = d(d(root.$top.root).mapItem);
    const arr = d(mapItem?.sortedPlaceInfos);
    return (arr?.['NS.objects'] || [])
      .map(d)
      .map((i) => ({ name: d(i.name), type: Number(d(i.placeType)), area: Number(i.area) || 0 }))
      // fuera códigos postales (14) y direcciones exactas (17): ni útiles ni algo que publicar;
      // sin área solo valen los puntos de interés (8)
      .filter((i) => typeof i.name === 'string' && i.name && i.type !== 14 && i.type !== 17 && !/^\d/.test(i.name) && (i.area > 0 || i.type === 8));
  } catch {
    return null;
  }
}

// Caras: marca en cada foto si hay personas en primer plano y si entre ellas está "yo".
// Usa el reconocimiento de personas que Fotos ya hizo (álbum Personas). `meName` es el
// nombre con el que el usuario se etiquetó ahí. Una cara cuenta como "en primer plano"
// si ocupa al menos ~5% de la imagen: así la gente de fondo en una calle no cuenta.
const MIN_FACE = 0.05;
export function tagFaces(library, photos, meName) {
  const db = new DatabaseSync(path.join(library, 'database', 'Photos.sqlite'), { readOnly: true });
  const norm = (x) => (x || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
  const named = db.prepare("SELECT Z_PK pk, ZFULLNAME fname, ZDISPLAYNAME disp FROM ZPERSON WHERE COALESCE(ZFULLNAME, '') <> '' OR COALESCE(ZDISPLAYNAME, '') <> ''").all();
  const want = norm(meName);
  let mine = named.filter((r) => norm(r.fname) === want || norm(r.disp) === want);
  if (!mine.length) mine = named.filter((r) => norm(r.fname).includes(want) || norm(r.disp).includes(want));
  if (!mine.length) {
    db.close();
    const names = [...new Set(named.map((r) => r.disp || r.fname))].sort().join(', ');
    throw new Error(`No hay ninguna persona llamada "${meName}" en tu biblioteca de Fotos. Nombres disponibles: ${names || '(ninguno: nombra a alguien en Fotos → Personas)'}`);
  }
  const mePks = new Set(mine.map((r) => r.pk));
  const byUuid = new Map(photos.map((p) => [p.uuid, p]));
  const uuids = [...byUuid.keys()];
  for (let i = 0; i < uuids.length; i += 400) {
    const chunk = uuids.slice(i, i + 400);
    const rows = db
      .prepare(
        `SELECT a.ZUUID uuid, f.ZPERSONFORFACE person, f.ZSIZE size, f.ZBODYHEIGHT body, a.ZDERIVEDCAMERACAPTUREDEVICE cam
           FROM ZDETECTEDFACE f JOIN ZASSET a ON a.Z_PK = f.ZASSETFORFACE
          WHERE f.ZSIZE > 0 AND COALESCE(f.ZHIDDEN, 0) = 0 AND a.ZUUID IN (${chunk.map(() => '?').join(',')})`
      )
      .all(...chunk);
    for (const r of rows) {
      const p = byUuid.get(r.uuid);
      if (mePks.has(r.person)) {
        p.me = true;
        // retrato de cuerpo entero o casi: cámara trasera y un cuerpo que ocupa buena parte del cuadro
        // y mide varias veces lo que la cara (en una selfie el cuerpo sale cortado)
        const whole = r.body > 0 ? r.body >= 0.3 && r.body / r.size >= 4.5 : r.size >= 0.03 && r.size <= 0.09;
        if (r.cam !== 1 && whole) p.full = true;
      }
      if (r.size >= MIN_FACE) p.people = true;
      if (r.size >= 0.03) p.faces = (p.faces || 0) + 1; // para distinguir parejas de grupos
    }
  }
  db.close();
  let blocked = 0, withMe = 0;
  for (const p of photos) {
    if (p.me) withMe++;
    // con gente en primer plano pero sin "yo": no se usa como foto del video
    if (p.people && !p.me) { p.skipCard = true; blocked++; }
  }
  return { name: mine[0].disp || mine[0].fname, withMe, blocked };
}

// Ajustes de cámara de unas fotos concretas: uuid → { f35, ap, sh, iso }. Mapa vacío si no hay base.
export function loadExif(library, uuids) {
  const out = new Map();
  if (!uuids.length) return out;
  let db;
  try {
    db = new DatabaseSync(path.join(library, 'database', 'Photos.sqlite'), { readOnly: true });
    for (let i = 0; i < uuids.length; i += 400) {
      const chunk = uuids.slice(i, i + 400);
      const rows = db
        .prepare(
          `SELECT a.ZUUID uuid, e.ZFOCALLENGTHIN35MM f35, e.ZAPERTURE ap, e.ZSHUTTERSPEED sh, e.ZISO iso
             FROM ZEXTENDEDATTRIBUTES e JOIN ZASSET a ON a.Z_PK = e.ZASSET
            WHERE a.ZUUID IN (${chunk.map(() => '?').join(',')})`
        )
        .all(...chunk);
      for (const r of rows) out.set(r.uuid, r);
    }
  } catch {}
  db?.close();
  return out;
}

// Miniatura JPEG que Fotos ya generó (evita decodificar HEIC / bajar originales de iCloud).
const dirCache = new Map();
function listDir(dir) {
  if (!dirCache.has(dir)) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch {}
    dirCache.set(dir, names);
  }
  return dirCache.get(dir);
}

export function findDerivative(library, uuid) {
  const bucket = uuid[0];
  const dirs = [
    path.join(library, 'resources', 'derivatives', bucket),
    path.join(library, 'resources', 'derivatives', 'masters', bucket),
  ];
  const prefer = ['_1_105_c', '_1_102_o', '_1_201_a', '_4_5005_c'];
  for (const dir of dirs) {
    const hits = listDir(dir).filter((n) => n.startsWith(uuid) && /\.jpe?g$/i.test(n));
    if (!hits.length) continue;
    hits.sort((a, b) => {
      const ra = prefer.findIndex((p) => a.includes(p));
      const rb = prefer.findIndex((p) => b.includes(p));
      return (ra < 0 ? 99 : ra) - (rb < 0 ? 99 : rb);
    });
    return path.join(dir, hits[0]);
  }
  return null;
}
