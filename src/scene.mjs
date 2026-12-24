// La escena: una función pura draw(t) que pinta el cuadro del segundo t.
// Determinista: mismo input → mismo video.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { geoOrthographic, geoPath, geoGraticule, geoInterpolate, geoEquirectangular } from 'd3-geo';
import { feature, mesh } from 'topojson-client';
import { createCanvas, loadImage, GlobalFonts } from '@napi-rs/canvas';
import { findDerivative, loadExif } from './extract.mjs';
import { GITHUB_MARK, CLAUDE_MARK } from './logos.mjs';
import { Path2D } from '@napi-rs/canvas';
import {
  R_EARTH, rad, deg, haversine, centroid, clamp, lerp, easeInOut, easeOut, mulberry32, fmtCoord,
} from './geo.mjs';
import { fmtRange, fmtDay, monthInitial } from './period.mjs';

const require = createRequire(import.meta.url);
const DAYMS = 864e5;

// lienzo lógico 9:16 y zonas seguras de Instagram (arriba ~220 px, abajo ~340 px libres de info clave)
const W = 1080, H = 1920, M = 60;
const CX = 540, CY = 720, VIEW = 400, R_GLOBE = 400;
const R_FLAT = 60000; // a partir de aquí la esfera ya es "plana": se evita dibujar círculos gigantes

const T = {
  es: {
    stop: 'PARADA', sun: 'SOL', gps: 'CON GPS', radius: 'RADIO DE PARADA', chapter: 'VIAJE', back: 'DE VUELTA', photos: 'FOTOS', days: 'DÍAS', day: 'DÍA', transit: 'EN TRÁNSITO',
    footprint: 'HUELLA', coords: 'COORDENADAS', stops: 'PARADAS', spot: 'LOCALIDAD',
    km: 'KM RECORRIDOS', laps: 'VUELTAS AL MUNDO', countries: 'PAÍSES', country: 'PAÍS', places: 'LUGARES', place: 'LUGAR',
    away: 'DÍAS DE VIAJE', far: 'MÁS LEJOS DE CASA', busiest: 'DÍA MÁS FOTOGRAFIADO',
    route: 'El recorrido', withPhotos: 'DÍAS CON FOTOS', videos: 'VIDEOS', laps1: 'VUELTAS AL MUNDO', longest: 'TRAMO MÁS LARGO',
    sig: 'PHOTPRINT · DIBUJADO CON LA METADATA DE MIS FOTOS',
  },
  en: {
    stop: 'STOP', sun: 'SUN', gps: 'GEOTAGGED', radius: 'STOP RADIUS', chapter: 'TRIP', back: 'BACK AGAIN', photos: 'PHOTOS', days: 'DAYS', day: 'DAY', transit: 'IN TRANSIT',
    footprint: 'FOOTPRINT', coords: 'COORDINATES', stops: 'STOPS', spot: 'SPOT',
    km: 'KM TRAVELED', laps: 'TIMES AROUND EARTH', countries: 'COUNTRIES', country: 'COUNTRY', places: 'PLACES', place: 'PLACE',
    away: 'DAYS AWAY', far: 'FARTHEST FROM HOME', busiest: 'MOST PHOTOGRAPHED DAY',
    route: 'The route', withPhotos: 'DAYS WITH PHOTOS', videos: 'VIDEOS', laps1: 'TIMES AROUND EARTH', longest: 'LONGEST LEG',
    sig: 'PHOTPRINT · DRAWN FROM MY PHOTO METADATA',
  },
};

function registerFonts() {
  const f = (pkg, file) => require.resolve(`@fontsource/${pkg}/files/${file}`);
  GlobalFonts.registerFromPath(f('instrument-serif', 'instrument-serif-latin-400-normal.woff2'), 'PPSerif');
  GlobalFonts.registerFromPath(f('instrument-serif', 'instrument-serif-latin-400-italic.woff2'), 'PPSerif');
  for (const w of [300, 500]) {
    GlobalFonts.registerFromPath(f('space-grotesk', `space-grotesk-latin-${w}-normal.woff2`), 'PPGrotesk');
  }
  for (const w of [400, 500, 700]) {
    GlobalFonts.registerFromPath(f('jetbrains-mono', `jetbrains-mono-latin-${w}-normal.woff2`), 'PPMono');
  }
}
const MONO = (px, weight = 400) => `${weight} ${px}px PPMono, Menlo, monospace`;

// Casquete que envuelve a una línea o anillo: centro (vector unitario) y radio angular.
function capOf(coords) {
  let x = 0, y = 0, z = 0;
  const pts = coords.map(([lon, lat]) => {
    const l = rad(lon), p = rad(lat), c = Math.cos(p);
    const v = [c * Math.cos(l), c * Math.sin(l), Math.sin(p)];
    x += v[0]; y += v[1]; z += v[2];
    return v;
  });
  const n = Math.hypot(x, y, z) || 1;
  const c = [x / n, y / n, z / n];
  let min = 1;
  for (const v of pts) min = Math.min(min, v[0] * c[0] + v[1] * c[1] + v[2] * c[2]);
  return { c, r: Math.acos(clamp(min, -1, 1)) };
}

// De cerca solo se ve un trozo del mundo: proyectar el resto cuesta lo mismo y no pinta nada.
// Devuelve una función que, para una cámara, da la geometría que puede tocar el encuadre.
function culler(geom) {
  const multi = geom.type === 'MultiPolygon' ? geom.coordinates
    : geom.type === 'Polygon' ? [geom.coordinates]
    : geom.type === 'MultiLineString' ? geom.coordinates : null;
  if (!multi) return () => geom;
  const type = geom.type === 'MultiLineString' ? 'MultiLineString' : 'MultiPolygon';
  const caps = multi.map((part) => capOf(type === 'MultiPolygon' ? part[0] : part));
  let key = '', last = geom;
  return (lon, lat, viewRad) => {
    // margen amplio y clave redondeada: mientras la cámara se mueve poco se reutiliza el mismo recorte.
    // El recorte se calcula desde el centro de la celda, no desde la cámara exacta: así depende solo de
    // la clave y un cuadro sale igual sin importar qué cuadros se dibujaron antes (render en paralelo).
    const view = Math.ceil(deg(viewRad));
    const q = Math.max(0.25, view / 2);
    const qLon = Math.round(lon / q), qLat = Math.round(lat / q);
    const k = `${qLon},${qLat},${view}`;
    if (k === key) return last;
    const l = rad(qLon * q), p = rad(clamp(qLat * q, -90, 90)), cp = Math.cos(p);
    const v = [cp * Math.cos(l), cp * Math.sin(l), Math.sin(p)];
    const reach = rad(view) + rad(q) + 0.01;
    const coordinates = multi.filter((_, i) => {
      const { c, r } = caps[i];
      return Math.acos(clamp(v[0] * c[0] + v[1] * c[1] + v[2] * c[2], -1, 1)) <= reach + r;
    });
    key = k; last = { type, coordinates };
    return last;
  };
}

// Recorta un anillo (lon, lat) a una caja [x0, y0, x1, y1], lado por lado (Sutherland-Hodgman).
// Conserva el sentido de giro, que es lo que d3-geo usa para saber qué lado es tierra.
function clipRing(ring, [x0, y0, x1, y1]) {
  let pts = ring.slice(0, -1);
  const sides = [
    [(p) => p[0] >= x0, (a, b) => [x0, a[1] + ((b[1] - a[1]) * (x0 - a[0])) / (b[0] - a[0])]],
    [(p) => p[0] <= x1, (a, b) => [x1, a[1] + ((b[1] - a[1]) * (x1 - a[0])) / (b[0] - a[0])]],
    [(p) => p[1] >= y0, (a, b) => [a[0] + ((b[0] - a[0]) * (y0 - a[1])) / (b[1] - a[1]), y0]],
    [(p) => p[1] <= y1, (a, b) => [a[0] + ((b[0] - a[0]) * (y1 - a[1])) / (b[1] - a[1]), y1]],
  ];
  for (const [inside, cut] of sides) {
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      const ia = inside(a), ib = inside(b);
      if (ia) out.push(a);
      if (ia !== ib) out.push(cut(a, b));
    }
    pts = out;
    if (!pts.length) return [];
  }
  pts.push(pts[0]);
  return pts;
}

function loadWorld(stops = []) {
  const read = (n) => JSON.parse(fs.readFileSync(require.resolve(`world-atlas/${n}`), 'utf8'));
  const pack = (t) => ({
    land: feature(t, t.objects.land),
    borders: mesh(t, t.objects.countries, (a, b) => a !== b),
  });
  const hi = pack(read('countries-50m.json'));
  // 10m solo para vistas de ciudad: se carga perezosamente porque pesa
  let ultra = null;
  return {
    lo: pack(read('countries-110m.json')), hi,
    get ultra() {
      if (!ultra) {
        // conserva solo los polígonos cercanos a alguna parada (±4°): 10× menos geometría por cuadro
        const t = read('land-10m.json');
        const land = feature(t, t.objects.land);
        const geoms = land.features ? land.features.map((f) => f.geometry) : [land.geometry || land];
        const polys = geoms.flatMap((g) => (g.type === 'MultiPolygon' ? g.coordinates : [g.coordinates]));
        const boxes = polys.map((poly) => {
          let x0 = 180, x1 = -180, y0 = 90, y1 = -90;
          for (const [x, y] of poly[0]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
          return [x0, y0, x1, y1];
        });
        const touches = (b, x0, y0, x1, y1) => b[2] > x0 && b[0] < x1 && b[3] > y0 && b[1] < y1;
        const keep = polys.filter((_, i) => stops.some((s) => touches(boxes[i], s.lon - 4, s.lat - 4, s.lon + 4, s.lat + 4)));
        // Un continente entero a 10m son cientos de miles de puntos por cuadro para pintar una ciudad.
        // Por cada grupo de paradas vecinas se guarda la tierra recortada a una caja holgada alrededor;
        // la vista de ciudad abarca unos 7° de radio, así que el borde del recorte nunca entra al encuadre.
        const zones = [];
        for (const s of stops) {
          const z = zones.find((q) => s.lon > q.x0 - 6 && s.lon < q.x1 + 6 && s.lat > q.y0 - 6 && s.lat < q.y1 + 6);
          if (z) { z.x0 = Math.min(z.x0, s.lon); z.x1 = Math.max(z.x1, s.lon); z.y0 = Math.min(z.y0, s.lat); z.y1 = Math.max(z.y1, s.lat); }
          else zones.push({ x0: s.lon, x1: s.lon, y0: s.lat, y1: s.lat });
        }
        for (const z of zones) {
          const lat = Math.max(Math.abs(z.y0), Math.abs(z.y1));
          const mx = 11 / Math.cos(rad(lat)), my = 11;
          const box = [z.x0 - mx, z.y0 - my, z.x1 + mx, z.y1 + my];
          // cerca de los polos o del antimeridiano una caja en grados deja de ser una caja: ahí no se recorta
          if (lat > 65 || box[0] < -179 || box[2] > 179) continue;
          z.land = {
            type: 'MultiPolygon',
            coordinates: polys.flatMap((poly, i) => {
              if (!touches(boxes[i], ...box)) return [];
              const rings = poly.map((ring) => clipRing(ring, box));
              if (rings[0].length < 4) return [];
              return [rings.filter((r) => r.length >= 4)];
            }),
          };
        }
        const full = { type: 'MultiPolygon', coordinates: keep };
        ultra = {
          land: full, borders: hi.borders,
          // la tierra recortada del grupo que contiene a la cámara; si no está dentro de ninguno, la completa
          landAt(lon, lat) {
            const z = zones.find((q) => q.land && lon > q.x0 - 2.5 && lon < q.x1 + 2.5 && lat > q.y0 - 2.5 && lat < q.y1 + 2.5);
            return z ? z.land : full;
          },
        };
      }
      return ultra;
    },
  };
}

// Textura de puntos: espiral de Fibonacci sobre la esfera, conservando solo los que caen en tierra.
function landDots(land, n = 30000) {
  const w = 1440, h = 720;
  const cv = createCanvas(w, h);
  const cx = cv.getContext('2d');
  cx.fillStyle = '#000'; cx.fillRect(0, 0, w, h);
  cx.fillStyle = '#fff';
  const path = geoPath(geoEquirectangular().scale(w / (2 * Math.PI)).translate([w / 2, h / 2]), cx);
  cx.beginPath(); path(land); cx.fill();
  const px = cx.getImageData(0, 0, w, h).data;
  const dots = [];
  for (let i = 0; i < n; i++) {
    const lat = (Math.asin(1 - (2 * (i + 0.5)) / n) * 180) / Math.PI;
    const lon = ((i * 137.50776405) % 360) - 180;
    const x = Math.min(w - 1, Math.floor(((lon + 180) / 360) * w));
    const y = Math.min(h - 1, Math.floor(((90 - lat) / 180) * h));
    if (px[(y * w + x) * 4] > 127) {
      const p = rad(lat), l = rad(lon);
      dots.push([Math.cos(p), Math.sin(p), l]);
    }
  }
  return dots;
}

// retrato: sales tú de cuerpo entero o casi; paisaje: no hay caras. Lo demás (selfies, primeros planos) solo entra si no hay otra cosa.
const kindOf = (p) => (p.full ? 'port' : !p.faces && !p.people ? 'land' : 'other');
// Reparte las fotos elegidas mitad paisajes, mitad retratos. Solo aplica si se sabe quién eres (--me).
function mixer(on) {
  const n = { land: 0, port: 0 };
  return {
    want: () => (on ? (n.land <= n.port ? 'land' : 'port') : null),
    took: (k) => { if (k in n) n[k]++; },
  };
}
// una foto casi negra no se lee en una pantalla de teléfono
function tooDark(cv) {
  const t = createCanvas(16, 16), x = t.getContext('2d');
  x.drawImage(cv, 0, 0, 16, 16);
  const d = x.getImageData(0, 0, 16, 16).data;
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
  return sum / 256 < 26;
}

// El color dominante de un grupo de fotos (el tono saturado que más pesa), llevado a un
// valor que se lea como acento sobre el fondo del tema. null si las fotos no tienen color claro.
function tintOf(imgs, bg, minContrast = 5) {
  const bins = Array.from({ length: 12 }, () => ({ w: 0, r: 0, g: 0, b: 0 }));
  const t = createCanvas(24, 24), x = t.getContext('2d');
  for (const img of imgs) {
    if (!img) continue;
    x.drawImage(img, 0, 0, 24, 24);
    const d = x.getImageData(0, 0, 24, 24).data;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], g = d[i + 1], b = d[i + 2];
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      if (mx < 64 || (mx - mn) / mx < 0.28) continue;
      let h = mx === r ? ((g - b) / (mx - mn)) % 6 : mx === g ? (b - r) / (mx - mn) + 2 : (r - g) / (mx - mn) + 4;
      if (h < 0) h += 6;
      const w = ((mx - mn) / mx) * (mx / 255), bin = bins[Math.min(11, Math.floor(h * 2))];
      bin.w += w; bin.r += r * w; bin.g += g * w; bin.b += b * w;
    }
  }
  const best = bins.reduce((a, c) => (c.w > a.w ? c : a));
  if (best.w < 4) return null;
  let c = [best.r / best.w, best.g / best.w, best.b / best.w];
  const toward = luminance(bg) < 0.3 ? 255 : 0;
  for (let i = 0; i < 20 && contrast(c, bg) < minContrast; i++) c = c.map((v) => v + (toward - v) * 0.08);
  return c.map(Math.round);
}

// "Orografía" de una parada: curvas de nivel de la densidad de fotos, como un mapa topográfico
// donde las cumbres son los sitios en los que más fotografiaste. Devuelve, por nivel, segmentos en km.
function reliefOf(pts, half) {
  const N = 44, ext = half * 1.25, cell = (2 * ext) / (N - 1), sig = Math.max(half * 0.11, cell * 1.2);
  const g = new Float32Array(N * N);
  const reach = Math.ceil((3 * sig) / cell);
  for (const q of pts) {
    const ci = Math.round((q.x + ext) / cell), cj = Math.round((q.y + ext) / cell);
    for (let j = Math.max(0, cj - reach); j <= Math.min(N - 1, cj + reach); j++) {
      for (let i = Math.max(0, ci - reach); i <= Math.min(N - 1, ci + reach); i++) {
        const dx = i * cell - ext - q.x, dy = j * cell - ext - q.y;
        g[j * N + i] += Math.exp(-(dx * dx + dy * dy) / (2 * sig * sig));
      }
    }
  }
  let mx = 0;
  for (const v of g) if (v > mx) mx = v;
  if (!(mx > 0)) return [];
  const X = (i) => i * cell - ext, levels = [0.06, 0.16, 0.3, 0.48, 0.68, 0.86];
  return levels.map((lv) => {
    const th = lv * mx, segs = [];
    for (let j = 0; j < N - 1; j++) {
      for (let i = 0; i < N - 1; i++) {
        const a = g[j * N + i], b = g[j * N + i + 1], c = g[(j + 1) * N + i + 1], d = g[(j + 1) * N + i];
        const code = (a > th ? 1 : 0) | (b > th ? 2 : 0) | (c > th ? 4 : 0) | (d > th ? 8 : 0);
        if (code === 0 || code === 15) continue;
        // cruces en los cuatro lados de la celda
        const T = [X(i) + ((th - a) / (b - a)) * cell, X(j)], R = [X(i + 1), X(j) + ((th - b) / (c - b)) * cell];
        const B = [X(i) + ((th - d) / (c - d)) * cell, X(j + 1)], Lf = [X(i), X(j) + ((th - a) / (d - a)) * cell];
        const add = (p, q) => segs.push(p[0], p[1], q[0], q[1]);
        if (code === 1 || code === 14) add(Lf, T);
        else if (code === 2 || code === 13) add(T, R);
        else if (code === 4 || code === 11) add(R, B);
        else if (code === 8 || code === 7) add(B, Lf);
        else if (code === 3 || code === 12) add(Lf, R);
        else if (code === 6 || code === 9) add(T, B);
        else { add(Lf, T); add(R, B); }
      }
    }
    return { lv, segs };
  });
}

// Orografía: elevación mundial a 0.1° (data/relief.png, de ETOPO). Devuelve { w, h, ppd, el (metros, 0 en el mar) }
// o null si falta el archivo.
async function loadRelief() {
  try {
    const img = await loadImage(new URL('../data/relief.png', import.meta.url).pathname.replace(/%20/g, ' '));
    const w = img.width, h = img.height;
    const cv = createCanvas(w, h), cx = cv.getContext('2d');
    cx.drawImage(img, 0, 0);
    const d = cx.getImageData(0, 0, w, h).data;
    const el = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) { const v = d[i * 4] / 255; el[i] = v * v * 9000; }
    return { w, h, ppd: w / 360, el };
  } catch { return null; }
}

// Altura del sol sobre el horizonte (grados) en un instante y lugar. Fórmulas de baja precisión del
// Astronomical Almanac: sobra para saber si era mediodía, hora dorada o de noche.
function sunElevation(utcMs, lat, lon) {
  const d = (utcMs / 1000 - 946728000) / 86400;
  const g = rad(357.528 + 0.9856003 * d), L = 280.46 + 0.9856474 * d;
  const lam = rad(L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)), eps = rad(23.439 - 4e-7 * d);
  const dec = Math.asin(Math.sin(eps) * Math.sin(lam)), ra = Math.atan2(Math.cos(eps) * Math.sin(lam), Math.cos(lam));
  const H = rad((18.697374558 + 24.06570982441908 * d) * 15 + lon) - ra;
  return deg(Math.asin(Math.sin(rad(lat)) * Math.sin(dec) + Math.cos(rad(lat)) * Math.cos(dec) * Math.cos(H)));
}

// Lo que se puede medir en la propia imagen: histograma de luz (32 tramos, 0..1) y sus cinco colores dominantes.
function analyze(cv) {
  const N = 64, t = createCanvas(N, N), x = t.getContext('2d');
  x.drawImage(cv, 0, 0, N, N);
  const d = x.getImageData(0, 0, N, N).data;
  const hist = new Array(32).fill(0), cube = new Map();
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    hist[Math.min(31, Math.floor((0.2126 * r + 0.7152 * g + 0.0722 * b) / 8))]++;
    const k = (r >> 6) * 16 + (g >> 6) * 4 + (b >> 6);
    const c = cube.get(k) || cube.set(k, [0, 0, 0, 0]).get(k);
    c[0] += r; c[1] += g; c[2] += b; c[3]++;
  }
  // el pico se recorta un poco para que un cielo liso no aplaste el resto de la curva
  const top = [...hist].sort((a, b) => b - a)[2] || 1;
  const palette = [...cube.values()].sort((a, b) => b[3] - a[3]).slice(0, 5)
    .map((c) => [c[0] / c[3], c[1] / c[3], c[2] / c[3]].map(Math.round))
    .sort((a, b) => luminance(a) - luminance(b));
  return { hist: hist.map((v) => Math.min(1, v / top)), palette };
}

// El color de cada barra del histograma: el tono dominante de la mejor foto de ese día (o semana).
async function binColors(stops, library, period, binDays, n, bg, text) {
  const best = new Array(n).fill(null);
  for (const s of stops) for (const p of s.photos) {
    if (p.video || p.shot || p.dull) continue;
    const b = Math.floor((p.day - period.startDay) / binDays);
    if (b >= 0 && b < n && (!best[b] || p.score > best[b].score)) best[b] = p;
  }
  const gray = text.map((v, i) => Math.round(v * 0.45 + bg[i] * 0.55));
  const out = [];
  const t = createCanvas(48, 48), x = t.getContext('2d');
  for (const p of best) {
    let c = null;
    const file = p && findDerivative(library, p.uuid);
    if (file) {
      try { x.drawImage(await loadImage(file), 0, 0, 48, 48); c = tintOf([t], bg, 2.6); } catch {}
    }
    out.push(c || gray);
  }
  return out;
}

// La mejor foto (según los puntajes de Fotos) de un grupo.
async function bestCard(photos, library, used, apartMs = 0, minSide = 640, mix = null) {
  // apartMs: separación mínima respecto a fotos ya elegidas, para no repetir la misma escena
  const far = (p) => !apartMs || [...used.values()].every((t) => Math.abs(t - p.localMs) > apartMs);
  const pool = photos.filter((p) => !p.video && !p.shot && !p.dull && !p.skipCard && !used.has(p.uuid) && far(p)).sort((a, b) => b.score + (b.cardBoost || 0) - (a.score + (a.cardBoost || 0)));
  const want = mix?.want();
  const ranked = want
    ? [...pool.filter((p) => kindOf(p) === want).slice(0, 8), ...pool.filter((p) => kindOf(p) !== want && kindOf(p) !== 'other').slice(0, 8), ...pool.filter((p) => kindOf(p) === 'other').slice(0, 8)]
    : pool.slice(0, 8);
  let dark = null;
  for (const p of ranked) {
    const file = findDerivative(library, p.uuid);
    if (!file) continue;
    try {
      const img = await loadImage(file);
      // se reduce una vez para no reescalar un JPEG grande en cada cuadro
      const sc = Math.min(1, minSide / Math.min(img.width, img.height));
      const cv = createCanvas(Math.round(img.width * sc), Math.round(img.height * sc));
      const cx = cv.getContext('2d');
      cx.imageSmoothingQuality = 'high';
      cx.drawImage(img, 0, 0, cv.width, cv.height);
      if (tooDark(cv)) { dark ||= { p, cv }; continue; }
      used.set(p.uuid, p.localMs);
      mix?.took(kindOf(p));
      cv.geo = { lon: p.lon, lat: p.lat }; cv.uuid = p.uuid; cv.localMs = p.localMs; cv.utcMs = p.utcMs;
      return cv;
    } catch {}
  }
  // si todo lo que hay es oscuro, mejor eso que nada
  if (dark) { used.set(dark.p.uuid, dark.p.localMs); mix?.took(kindOf(dark.p)); dark.cv.geo = { lon: dark.p.lon, lat: dark.p.lat }; dark.cv.uuid = dark.p.uuid; dark.cv.localMs = dark.p.localMs; dark.cv.utcMs = dark.p.utcMs; return dark.cv; }
  return null;
}

async function pickCards(stops, library, exclude = new Set(), swap = {}) {
  const mix = mixer(stops.some((s) => s.photos.some((p) => p.me)));
  for (const s of stops) {
    const used = new Map();
    s.cards = [];
    if (s.spots.length) {
      // con zoom por localidades: una foto por localidad
      for (const sp of s.spots) s.cards.push(await bestCard(sp.photos, library, used, 0, 640, mix));
    } else if (s.cardsByPreference) {
      // parada con regla de preferencia: las mejores según la regla, de momentos distintos
      for (let j = 0; j < 3; j++) {
        const c = (await bestCard(s.photos.filter((p) => p.cardBoost), library, used, 10 * 60e3)) || (await bestCard(s.photos, library, used, 10 * 60e3));
        if (c) s.cards.push(c);
      }
    } else {
      // sin él: principio, mitad y final de la visita
      const k = Math.min(3, s.photos.length);
      for (let j = 0; j < k; j++) {
        const slice = s.photos.slice(Math.floor((j * s.photos.length) / k), Math.floor(((j + 1) * s.photos.length) / k));
        const c = await bestCard(slice, library, used, 0, 640, mix);
        if (c) s.cards.push(c);
      }
    }
  }
  // Cambios puntuales pedidos en la configuración: solo se toca esa foto, el resto queda como estaba.
  // swap: esta foto por esta otra. exclude: esta foto fuera; entra otra del mismo tipo, de la misma parada y de otro momento.
  const SCENE = 3 * 3600e3;
  const all = new Map(stops.flatMap((s) => s.photos).map((p) => [p.uuid, p]));
  for (const s of stops) {
    for (let i = 0; i < s.cards.length; i++) {
      const cur = s.cards[i];
      if (!cur) continue;
      const used = new Map(s.cards.filter(Boolean).map((c) => [c.uuid, c.localMs]));
      if (swap[cur.uuid] && all.has(swap[cur.uuid])) {
        const c = await bestCard([{ ...all.get(swap[cur.uuid]), skipCard: false, dull: false }], library, new Map());
        if (c) s.cards[i] = c;
      } else if (exclude.has(cur.uuid)) {
        const kind = kindOf(all.get(cur.uuid)), same = { want: () => kind, took() {} };
        const pool = (s.spots.length ? s.spots[i]?.photos || s.photos : s.photos).filter((p) => !exclude.has(p.uuid) && Math.abs(p.localMs - cur.localMs) > SCENE);
        const c = await bestCard(pool, library, used, SCENE, 640, same);
        if (c) s.cards[i] = c;
      }
    }
  }
}

// Fotos del arranque: el mosaico de portada y las de cada dato.
// Pueden repetirse con las de las paradas: la portada adelanta lo que viene.
async function pickHeroes({ stops, places, stats }, scenes, library, exclude = new Set()) {
  const HERO = 900, APART = 10 * 60e3;
  // el mosaico alterna paisaje y retrato: con tres columnas queda en damero
  const mix = mixer(stops.some((s) => s.photos.some((p) => p.me)));
  // una foto vetada se lleva consigo las de esa misma escena (tres horas alrededor): se busca otra cosa, no su gemela
  const SCENE = 3 * 3600e3;
  const vetoed = stops.flatMap((s) => s.photos).filter((p) => exclude.has(p.uuid)).map((p) => p.localMs);
  const allowed = (p) => vetoed.every((t) => Math.abs(t - p.localMs) > SCENE);
  const cover = [];
  const used = new Map();
  for (let round = 0; round < 4 && cover.length < 12; round++) {
    let got = 0;
    for (const s of stops) {
      if (cover.length >= 12) break;
      const c = await bestCard(s.photos, library, used, APART, HERO, mix);
      if (c) { c.stop = s; cover.push(c); got++; }
    }
    if (!got) break;
  }
  // fotos vetadas: solo se cambia esa casilla, por otra del mismo tipo (paisaje o retrato) y, si se puede, del mismo lugar
  const kinds = new Map(stops.flatMap((s) => s.photos).map((p) => [p.uuid, kindOf(p)]));
  for (let i = 0; i < cover.length; i++) {
    if (!exclude.has(cover[i].uuid)) continue;
    const same = { want: () => kinds.get(cover[i].uuid), took() {} };
    const c = (await bestCard(cover[i].stop.photos.filter(allowed), library, used, SCENE, HERO, same))
      || (await bestCard(stops.flatMap((s) => s.photos).filter(allowed), library, used, SCENE, HERO, same));
    if (c) cover[i] = c;
  }
  const seen = new Map();
  const take = async (photos, n) => {
    const out = [];
    for (let i = 0; i < n; i++) {
      const c = await bestCard(photos, library, seen, APART, HERO, mix);
      if (c) out.push(c);
    }
    return out;
  };
  const ofPlace = (id) => stops.filter((s) => s.place.id === id).flatMap((s) => s.photos);
  for (const sc of scenes) {
    if (sc.key === 'photos') sc.cards = cover.slice(0, 3).map((img) => ({ img }));
    else if (sc.key === 'km') sc.cards = (await take(sc.hop ? sc.hop.photos : [], 1)).map((img) => ({ img }));
    else if (sc.key === 'far') sc.cards = (await take(ofPlace(stats.farthestPlaceId), 1)).map((img) => ({ img }));
    else if (sc.key === 'busiest') sc.cards = (await take(stops.flatMap((s) => s.photos).filter((p) => p.day === stats.busiestDay), 3)).map((img) => ({ img }));
    else if (sc.key === 'places') {
      sc.cards = [];
      for (const pl of sc.top) {
        const [img] = await take(ofPlace(pl.id), 1);
        if (img) sc.cards.push({ img, title: pl.name || '', sub: pl.photos });
      }
    }
  }
  return cover;
}

// contraste WCAG entre dos colores RGB opacos
function luminance(c) {
  const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(a, b) {
  const x = luminance(a), y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
// la opacidad mínima con la que `fg` sobre `bg` alcanza la razón pedida
function minAlphaFor(fg, bg, ratio) {
  for (let a = 0.3; a < 1; a += 0.01) {
    if (contrast(fg.map((v, i) => v * a + bg[i] * (1 - a)), bg) >= ratio) return Math.round(a * 100) / 100;
  }
  return 1;
}

export async function createScene({
  journey, period, lang = 'es', library, theme, template,
  showPhotos = true, wrapped = true, duration: targetDuration, maxDuration = 80, scale = 1, credit = '', pace = 1, flow = false, coverExclude = [], cardExclude = [], cardSwap = {},
}) {
  registerFonts();
  const L = T[lang] || T.es;
  const nf = new Intl.NumberFormat(lang === 'es' ? 'es-MX' : 'en-US');
  const { stops, places, stats, perDay } = journey;
  const TH = theme;
  const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
  const ink = (a) => rgba(TH.text, a);
  // texto secundario: nunca por debajo de 4.5:1 contra el fondo del tema (WCAG AA), sea cual sea el tema
  const softMin = minAlphaFor(TH.text, TH.bg, 4.5);
  const soft = (a) => ink(Math.max(a, softMin));
  // en un tema con `tint`, el acento y el halo toman el color de las fotos del lugar donde va el relato
  let ACC = TH.accent, ATMO = TH.atmo;
  const acc = (a) => rgba(ACC, a);
  const hot = (a) => rgba(TH.hot, a);
  const BG = (a) => rgba(TH.bg, a);
  const TITLE = (px, italic = false) => TH.title(px, italic);
  const cardsMode = showPhotos ? template.cards : 'none';

  for (const s of stops) s.spots ||= [];
  const world = loadWorld(stops);
  const dots = landDots(world.lo.land);
  const cullers = new Map();
  const cullOf = (g) => {
    const geom = g.type === 'FeatureCollection' && g.features.length === 1 ? g.features[0].geometry : g.type === 'Feature' ? g.geometry : g;
    if (!cullers.has(g)) cullers.set(g, culler(geom));
    return cullers.get(g);
  };
  const relief = TH.relief === 0 ? null : await loadRelief();
  const graticules = new Map([15, 5, 1].map((s) => [s, geoGraticule().step([s, s])()]));
  if (cardsMode !== 'none') await pickCards(stops, library, new Set(cardExclude), cardSwap);
  else for (const s of stops) s.cards = [];

  // El arranque: un dato por escena, antes del recorrido. Solo entran los que dicen algo en este periodo.
  const statScenes = [];
  if (wrapped) {
    const up = (x) => (x || '').toUpperCase();
    const int = (v) => nf.format(Math.round(v));
    statScenes.push({
      key: 'photos', label: L.photos, value: stats.photos, fmt: int,
      line: `${nf.format(stats.activeDays)} ${L.withPhotos}`,
      sub: `${nf.format(stats.geotagged)} ${L.coords}${stats.videos ? `  ·  ${nf.format(stats.videos)} ${L.videos}` : ''}`,
    });
    const hop = stops.reduce((a, s) => ((s.kmFromPrev || 0) > (a?.kmFromPrev || 0) ? s : a), null);
    if (hop && stats.totalKm >= 1) {
      statScenes.push({
        key: 'km', label: L.km, value: stats.totalKm, fmt: stats.totalKm < 100 ? (v) => v.toFixed(1) : int, hop,
        line: stats.laps >= 0.05 ? `${stats.laps.toFixed(2)} ${L.laps1}` : `${stats.stops} ${L.stops}`,
        sub: `${L.longest}  ·  ${up(stops[hop.index - 1].place.name)} → ${up(hop.place.name)}  ·  ${int(hop.kmFromPrev)} KM`,
      });
    }
    if (stats.places >= 2) {
      statScenes.push({
        key: 'places', label: L.places, value: stats.places, fmt: int,
        line: stats.countries > 1 ? `${stats.countries} ${L.countries}` : '',
        top: [...places].sort((a, b) => b.photos - a.photos).slice(0, 3),
      });
    }
    if (stats.farthestKm > 1) {
      statScenes.push({
        key: 'far', label: L.far, value: stats.farthestKm, fmt: int, unit: 'km',
        line: up(stats.farthestPlace),
        sub: stats.awayDays ? `${stats.awayDays} ${L.away}` : '',
      });
    }
    if (stats.busiestDay != null && stats.activeDays > 1) {
      const where = stops.find((s) => s.photos.some((p) => p.day === stats.busiestDay));
      statScenes.push({
        key: 'busiest', label: L.busiest, value: stats.busiestCount, fmt: int,
        line: [up(fmtDay(stats.busiestDay, lang, false)), where && up(where.place.name)].filter(Boolean).join('  ·  '),
      });
    }
    for (const sc of statScenes) sc.cards = [];
  }
  const coverTiles = wrapped && cardsMode !== 'none' ? await pickHeroes(journey, statScenes, library, new Set(coverExclude)) : [];

  // ficha técnica de cada foto: hora local y ajustes de cámara, si la biblioteca los guarda
  {
    const all = stops.flatMap((s) => s.cards).filter(Boolean);
    const exif = all.length ? loadExif(library, all.map((c) => c.uuid)) : new Map();
    for (const c of all) {
      const e = exif.get(c.uuid);
      if (!e || !e.ap) continue;
      const d = new Date(c.localMs), two = (v) => String(v).padStart(2, '0');
      // exposición de la escena a ISO 100: 15 es sol pleno, 3 una calle de noche
      const ev = e.sh && e.iso ? Math.log2((e.ap * e.ap) / e.sh) - Math.log2(e.iso / 100) : null;
      const sun = c.utcMs && c.geo ? Math.round(sunElevation(c.utcMs, c.geo.lat, c.geo.lon)) : null;
      c.exif = [
        [`${two(d.getUTCHours())}:${two(d.getUTCMinutes())}`, ev != null ? `EV ${Math.round(ev)}` : `F${e.ap.toFixed(1)}`, sun != null ? `${L.sun} ${sun > 0 ? '+' : ''}${sun}°` : null].filter(Boolean).join('  '),
      ];
      // el lente como lo nombra el teléfono: 1× es el angular principal (24 mm equivalentes)
      if (e.f35) { const z = e.f35 / 24; c.lens = `${z < 0.75 ? '0.5' : z < 1.2 ? '1' : +z.toFixed(1)}×`; }
      Object.assign(c, analyze(c));
    }
  }
  // reloj de cada parada: a qué hora del día se tomaron sus fotos
  for (const s of stops) {
    const h = new Array(24).fill(0);
    for (const p of s.photos) h[new Date(p.localMs).getUTCHours()]++;
    const mx = Math.max(...h);
    s.hours = mx ? h.map((v) => v / mx) : null;
  }

  const baseTint = (TH.tint && tintOf(coverTiles, TH.bg)) || TH.accent;
  if (TH.tint) for (const s of stops) s.tint = tintOf(s.cards, TH.bg);
  const mix3 = (a, b, f) => a.map((v, i) => v + (b[i] - v) * f);

  // Capítulos (modo viaje): cada salida de casa es un viaje con nombre propio
  const chapters = [];
  if (flow && journey.home) {
    let run = null;
    for (const s of stops) {
      if (s.place.id === journey.home.id) { run = null; continue; }
      if (!run) { run = { stops: [] }; chapters.push(run); }
      run.stops.push(s);
    }
    if (chapters.length < 2) chapters.length = 0;
    chapters.forEach((ch, i) => {
      const names = [...new Set(ch.stops.map((s) => s.place.name).filter(Boolean))];
      const byCountry = new Map();
      for (const s of ch.stops) byCountry.set(s.place.country, (byCountry.get(s.place.country) || 0) + s.n);
      const top = [...byCountry].sort((a, b) => b[1] - a[1])[0]?.[0];
      ch.index = i;
      ch.title = names.length === 1 ? names[0] : top && top !== journey.home.country ? top : names.slice(0, 2).join(' · ');
      ch.sub = fmtRange(ch.stops[0].startMs, ch.stops[ch.stops.length - 1].endMs, lang).toUpperCase();
      ch.tint = (TH.tint && tintOf(ch.stops.flatMap((s) => s.cards), TH.bg)) || null;
      ch.stops[0].chapter = ch;
    });
  }

  // por parada: huella local (km) y niveles de zoom
  for (const s of stops) {
    const c = centroid(s.photos);
    const spotOf = new Map();
    s.spots.forEach((sp, j) => sp.photos.forEach((p) => spotOf.set(p.uuid, j)));
    const step = Math.max(1, Math.ceil(s.photos.length / 1400));
    const pts = [];
    for (let i = 0; i < s.photos.length; i += step) {
      const p = s.photos[i];
      pts.push({
        x: (p.lon - c.lon) * Math.cos(rad(c.lat)) * 111.32,
        y: (p.lat - c.lat) * 110.57,
        lon: p.lon, lat: p.lat,
        f: i / Math.max(1, s.photos.length - 1),
        spot: spotOf.get(p.uuid) ?? -1,
      });
    }
    const ext = pts.map((p) => Math.max(Math.abs(p.x), Math.abs(p.y))).sort((a, b) => a - b);
    s.fp = { pts, half: Math.max(0.6, (ext[Math.floor(ext.length * 0.97)] || 0.6) * 1.15), c };
    s.fp.relief = reliefOf(pts, s.fp.half);

    const prev = stops[s.index - 1], next = stops[s.index + 1];
    const near = Math.min(prev ? haversine(prev, s) : Infinity, next ? haversine(next, s) : Infinity);
    s.viewKm = clamp(Number.isFinite(near) ? near * 0.9 : 800, Math.max(stats.radiusKm * 2.5, 6), 1500);
    s.R = VIEW / Math.sin(s.viewKm / R_EARTH);
    for (const sp of s.spots) {
      sp.viewKm = clamp(sp.extentKm * 3.2, 0.7, Math.max(0.9, s.viewKm * 0.5));
      sp.R = VIEW / Math.sin(sp.viewKm / R_EARTH);
    }
  }

  // línea de tiempo: portada → datos → intro → (salto, estancia)* → cierre
  // una estancia con localidades = vista general (ov) + un tramo (sd) por localidad
  // pace: < 1 rápido, > 1 pausado (escala todo el recorrido por igual).
  // flow (modo viaje): no acelera parejo; da a cada parada el tiempo que pesa y la cámara nunca se queda quieta
  const COVER = 3.2, STAT = flow ? 2.5 : pace < 1 ? 2.2 : pace > 1 ? 3.1 : 2.7;
  const INTRO = wrapped ? 2.6 : 3.4, OUTRO = 7.5;
  // el arranque se suma a la duración: el recorrido conserva su ritmo
  const OPENING = wrapped ? COVER + statScenes.length * STAT : 0;
  const raw = [];
  stops.forEach((s, i) => {
    if (i > 0) {
      const km = s.kmFromPrev;
      raw.push({ type: 'hop', from: stops[i - 1], to: s, km, dur: flow ? 0.8 + 0.4 * Math.log10(1 + km / 50) + (s.chapter ? 1.5 : 0) : 1.0 + 0.55 * Math.log10(1 + km / 50), interp: geoInterpolate([stops[i - 1].lon, stops[i - 1].lat], [s.lon, s.lat]) });
    }
    const n = s.spots.length;
    // en modo viaje una parada de paso dura poco y una con muchas fotos se queda más
    const ov = flow
      ? (n ? 1.5 : s.revisit ? 1.3 : s.n < 12 ? 1.5 : clamp(1.9 + 0.5 * Math.log10(s.n / 40), 1.9, 2.8))
      : (n ? 1.9 : s.revisit ? 1.9 : s.n < 12 ? 2.4 : 3.2);
    const sd = flow ? 1.5 : 1.75;
    raw.push({ type: 'dwell', stop: s, ov, sd, dur: ov + n * sd });
  });
  const natural = raw.reduce((a, s) => a + s.dur, 0);
  const k = targetDuration
    ? clamp((targetDuration - OPENING - INTRO - OUTRO) / natural, 0.4, 3)
    : Math.min(1, (maxDuration - INTRO - OUTRO) / natural) * pace;
  const segments = [];
  if (wrapped) {
    segments.push({ type: 'cover', t0: 0, t1: COVER });
    statScenes.forEach((scene, i) => segments.push({ type: 'stat', scene, index: i, t0: COVER + i * STAT, t1: COVER + (i + 1) * STAT }));
  }
  segments.push({ type: 'intro', t0: OPENING, t1: OPENING + INTRO });
  let tt = OPENING + INTRO;
  for (const s of raw) {
    const seg = { ...s, t0: tt, t1: tt + s.dur * k };
    if (s.type === 'dwell') {
      seg.ov = s.ov * k; seg.sd = s.sd * k;
      const n = s.stop.spots.length;
      seg.cardAt = s.stop.cards.map((_, i) => (n ? seg.ov + i * seg.sd + seg.sd * 0.42 : (flow || pace < 1 ? 0.15 + i * 0.2 : 0.3 + i * 0.28)));
      s.stop.seg = seg;
    }
    segments.push(seg);
    tt += s.dur * k;
  }
  segments.push({ type: 'outro', t0: tt, t1: tt + OUTRO });
  // pantalla de créditos: solo si hay marca de agua configurada
  const END = credit ? 3.2 : 0;
  const duration = tt + OUTRO + END;
  const hops = segments.filter((s) => s.type === 'hop');

  // cámara dentro de una estancia (incluye el paseo por localidades)
  function stopCam(seg, ts) {
    const s = seg.stop, sp = s.spots;
    if (!sp.length) {
      const u = clamp(ts / (seg.t1 - seg.t0));
      if (!flow || !s.lead) return { lon: s.lon, lat: s.lat, R: s.R * (1 + (flow ? 0.1 : 0.05) * u), spot: -1, v: 0 };
      // modo viaje: la cámara sigue avanzando despacio hacia el siguiente destino
      const [lon, lat] = s.lead(u);
      return { lon, lat, R: s.R * (1 + 0.1 * u), spot: -1, v: 0 };
    }
    if (ts < seg.ov) return { lon: s.lon, lat: s.lat, R: s.R * (1 + 0.05 * clamp(ts / seg.ov)), spot: -1, v: 0 };
    const j = Math.min(sp.length - 1, Math.floor((ts - seg.ov) / seg.sd));
    const v = clamp((ts - seg.ov - j * seg.sd) / seg.sd);
    const A = j === 0 ? { lon: s.lon, lat: s.lat, R: s.R * 1.05 } : { lon: sp[j - 1].lon, lat: sp[j - 1].lat, R: sp[j - 1].R * 1.04 };
    const B = sp[j];
    const e = easeInOut(clamp(v / 0.45));
    let lr = lerp(Math.log(A.R), Math.log(B.R), e);
    if (j > 0) {
      // entre dos localidades: se aleja lo justo para ver ambas
      const lh = Math.log(VIEW / Math.sin(Math.min(1.5, (haversine(A, B) * 0.9) / R_EARTH)));
      if (lh < Math.min(Math.log(A.R), Math.log(B.R))) lr = lerp(lr, lh, Math.sin(Math.PI * e) ** 0.8);
    }
    const dLon = ((B.lon - A.lon + 540) % 360) - 180;
    return { lon: A.lon + dLon * e, lat: lerp(A.lat, B.lat, e), R: Math.exp(lr) * (1 + 0.04 * clamp((v - 0.45) / 0.55)), spot: j, v };
  }
  for (const s of stops) {
    const next = stops[s.index + 1];
    const km = next ? haversine(s, next) : 0;
    if (km > 0.01) {
      const it = geoInterpolate([s.lon, s.lat], [next.lon, next.lat]), f = Math.min(0.4, (0.1 * s.viewKm) / km);
      s.lead = (u) => it(f * u);
    }
  }
  for (const seg of segments) {
    if (seg.type === 'dwell') seg.exit = stopCam(seg, seg.t1 - seg.t0);
  }
  for (const hop of hops) {
    hop.exit = hop.from.seg.exit;
    hop.camInterp = geoInterpolate([hop.exit.lon, hop.exit.lat], [hop.to.lon, hop.to.lat]);
  }

  // cámara final: mirando al centro de masa de todos los lugares
  const last = stops[stops.length - 1];
  const lastExit = last.seg.exit;
  const finalCam = centroid(places);
  let spin = ((finalCam.lon - lastExit.lon + 540) % 360) - 180;
  if (spin > -150) spin -= 360;

  // histograma de fotos por día (o por semana si el periodo es muy largo)
  const nDays = period.endDay - period.startDay + 1;
  const binDays = nDays > 400 ? 7 : 1;
  const bins = new Array(Math.ceil(nDays / binDays)).fill(0);
  for (const [day, n] of perDay) {
    const b = Math.floor((day - period.startDay) / binDays);
    if (b >= 0 && b < bins.length) bins[b] += n;
  }
  const binMax = Math.max(1, ...bins);
  // cada barra lleva el color de las fotos de ese día: el histograma es también el retrato cromático del periodo
  const binColor = cardsMode !== 'none' ? await binColors(stops, library, period, binDays, bins.length, TH.bg, TH.text) : null;

  const rng = mulberry32(1337);
  const stars = Array.from({ length: 260 }, () => ({ x: rng() * W, y: rng() * H, r: 0.4 + rng() * 1.3, a: 0.15 + rng() * 0.55, p: rng() * 6.28 }));

  const coverOrder = Array.from({ length: 12 }, (_, i) => i).sort(() => rng() - 0.5);

  const canvas = createCanvas(Math.round((W * scale) / 2) * 2, Math.round((H * scale) / 2) * 2);
  const ctx = canvas.getContext('2d');
  const projection = geoOrthographic().clipAngle(90).precision(0.3);
  const path = geoPath(projection, ctx);

  function text(str, x, y, { font, color = ink(1), align = 'left', alpha = 1, ls = 0, maxW } = {}) {
    if (alpha <= 0.003) return 0;
    ctx.save();
    ctx.globalAlpha *= alpha;
    ctx.font = font;
    ctx.letterSpacing = `${ls}px`;
    ctx.textAlign = align;
    ctx.fillStyle = color;
    let w = ctx.measureText(str).width;
    if (maxW && w > maxW) {
      const s = maxW / w;
      ctx.translate(x, y); ctx.scale(s, s); ctx.fillText(str, 0, 0);
      w = maxW;
    } else ctx.fillText(str, x, y);
    ctx.restore();
    return w;
  }
  function measure(str, font, ls = 0) {
    ctx.save(); ctx.font = font; ctx.letterSpacing = `${ls}px`;
    const w = ctx.measureText(str).width;
    ctx.restore();
    return w;
  }
  function ellipsize(str, font, ls, maxW) {
    let s = str;
    while (s.length > 4 && measure(s, font, ls) > maxW) s = s.slice(0, -2).trimEnd() + '…';
    return s;
  }

  // proyección ortográfica propia (misma convención que d3) con altura sobre la esfera
  function makeProj(cam) {
    const l0 = rad(cam.lon), p0 = rad(cam.lat), s0 = Math.sin(p0), c0 = Math.cos(p0);
    const fn = (lon, lat, h = 0) => {
      const l = rad(lon) - l0, p = rad(lat);
      const cp = Math.cos(p), sp = Math.sin(p), cl = Math.cos(l);
      const x = cp * Math.sin(l), y = c0 * sp - s0 * cp * cl, z = s0 * sp + c0 * cp * cl;
      const k = 1 + h;
      return { x: cam.cx + cam.R * x * k, y: cam.cy - cam.R * y * k, z, vis: z > 0 || (x * x + y * y) * k * k > 1 };
    };
    fn.raw = (cp, sp, l) => {
      const dl = l - l0, cl = Math.cos(dl);
      const z = s0 * sp + c0 * cp * cl;
      if (z <= 0) return null;
      return [cam.cx + cam.R * cp * Math.sin(dl), cam.cy - cam.R * (c0 * sp - s0 * cp * cl), z];
    };
    return fn;
  }

  function camera(t) {
    const seg = segments.find((s) => t < s.t1) || segments[segments.length - 1];
    const u = clamp((t - seg.t0) / (seg.t1 - seg.t0));
    const cam = { cx: CX, cy: CY, seg, u, ts: t - seg.t0, dur: seg.t1 - seg.t0, spot: -1, v: 0 };
    if (seg.type === 'cover' || seg.type === 'stat') {
      // el globo gira despacio detrás de los datos y llega quieto al inicio del recorrido
      cam.lon = stops[0].lon - 150 - 45 * (1 - t / OPENING) ** 2;
      cam.lat = 12; cam.R = R_GLOBE;
    } else if (seg.type === 'intro') {
      const s0 = stops[0], e = wrapped ? easeInOut(u) : easeOut(u), z = easeInOut(clamp((u - 0.5) / 0.5));
      cam.lon = s0.lon - 150 * (1 - e);
      cam.lat = lerp(12, s0.lat, e);
      cam.R = Math.exp(lerp(Math.log(R_GLOBE), Math.log(s0.R), z));
    } else if (seg.type === 'dwell') {
      Object.assign(cam, stopCam(seg, cam.ts));
    } else if (seg.type === 'hop') {
      // en modo viaje el salto arranca y frena con más suavidad y menos tiempo casi quieto
      const e = flow ? 0.5 - 0.5 * Math.cos(Math.PI * u) : easeInOut(u);
      const [lon, lat] = seg.camInterp(e);
      cam.lon = lon; cam.lat = lat;
      const la = Math.log(seg.exit.R), lb = Math.log(seg.to.R);
      const ang = seg.km / R_EARTH;
      const lh = Math.log(Math.max(R_GLOBE, VIEW / Math.sin(Math.min(Math.PI / 2, ang * 0.75))));
      let lr = lerp(la, lb, e);
      if (lh < Math.min(la, lb)) lr = lerp(lr, lh, Math.sin(Math.PI * u) ** 0.7);
      cam.R = Math.exp(lr);
      cam.e = e;
    } else {
      const z = easeInOut(clamp(u / 0.4));
      cam.lon = lastExit.lon + spin * easeInOut(clamp(u / 0.82));
      cam.lat = lerp(lastExit.lat, clamp(finalCam.lat, -35, 50), z);
      cam.R = Math.exp(lerp(Math.log(lastExit.R), Math.log(372), z));
      cam.cy = lerp(CY, 650, z);
    }
    return cam;
  }

  // Orografía en curvas de nivel: se lee la altura del terreno en una malla de pantalla y se trazan
  // las isolíneas con líneas nítidas, como un mapa topográfico. No busca precisión (el dato resuelve ~11 km):
  // de lejos solo las grandes cordilleras; al acercarse entran curvas más finas.
  const CELL = 9, GW = Math.ceil(W / CELL) + 1, GH = Math.ceil(H / CELL) + 1;
  const field = relief ? new Float32Array(GW * GH) : null;
  function contours(cam) {
    const { cx, cy, R } = cam, { w, h, ppd, el } = relief;
    const p0 = rad(cam.lat), s0 = Math.sin(p0), c0 = Math.cos(p0);
    const jMax = Math.min(GH, Math.ceil(Math.min(cy + R, cam.seg.type === 'dwell' || cam.seg.type === 'hop' ? 1150 : H) / CELL) + 1);
    const jMin = Math.max(0, Math.floor((cy - R) / CELL));
    let lo = Infinity, hi = 0;
    for (let j = jMin; j < jMax; j++) {
      const Y = (cy - j * CELL) / R;
      for (let i = 0; i < GW; i++) {
        const X = (i * CELL - cx) / R, q = 1 - X * X - Y * Y;
        let e = -1;
        if (q > 0) {
          const Zc = Math.sqrt(q);
          const lat = deg(Math.asin(clamp(Zc * s0 + Y * c0, -1, 1))), lon = cam.lon + deg(Math.atan2(X, Zc * c0 - Y * s0));
          const fx = (((lon + 180) % 360) + 360) % 360 * ppd - 0.5, fy = clamp((90 - lat) * ppd - 0.5, 0, h - 1.001);
          const x0 = Math.floor(fx), y0 = Math.floor(fy), tx = fx - x0, ty = fy - y0;
          const xa = (x0 + w) % w, xb = (x0 + 1 + w) % w, r0 = y0 * w, r1 = (y0 + 1) * w;
          e = (el[r0 + xa] * (1 - tx) + el[r0 + xb] * tx) * (1 - ty) + (el[r1 + xa] * (1 - tx) + el[r1 + xb] * tx) * ty;
          if (e < lo) lo = e;
          if (e > hi) hi = e;
        }
        field[j * GW + i] = e;
      }
    }
    if (!(hi > 0)) return;
    // equidistancias anidadas: cada una entra poco a poco al acercarse
    const sets = [[1000, 1], [500, clamp((R - 700) / 700)], [250, clamp((R - 2600) / 2600)], [125, clamp((R - 11000) / 11000)]];
    ctx.lineWidth = 1; ctx.lineCap = 'round';
    for (let lv = 125; lv <= hi; lv += 125) {
      if (lv < lo) continue;
      const set = sets.find(([iv]) => lv % iv === 0);
      const a = set[1] * (lv % 1000 === 0 ? 0.42 : lv % 500 === 0 ? 0.26 : 0.17);
      if (a <= 0.01) continue;
      ctx.beginPath();
      for (let j = jMin; j < jMax - 1; j++) {
        for (let i = 0; i < GW - 1; i++) {
          const A = field[j * GW + i], B = field[j * GW + i + 1], C = field[(j + 1) * GW + i + 1], D = field[(j + 1) * GW + i];
          if (A < 0 || B < 0 || C < 0 || D < 0) continue;
          const code = (A > lv ? 1 : 0) | (B > lv ? 2 : 0) | (C > lv ? 4 : 0) | (D > lv ? 8 : 0);
          if (code === 0 || code === 15) continue;
          const x = i * CELL, y = j * CELL;
          const tx = x + ((lv - A) / (B - A)) * CELL, ry = y + ((lv - B) / (C - B)) * CELL;
          const bx = x + ((lv - D) / (C - D)) * CELL, ly = y + ((lv - A) / (D - A)) * CELL;
          const seg = (x1, y1, x2, y2) => { ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); };
          if (code === 1 || code === 14) seg(x, ly, tx, y);
          else if (code === 2 || code === 13) seg(tx, y, x + CELL, ry);
          else if (code === 4 || code === 11) seg(x + CELL, ry, bx, y + CELL);
          else if (code === 8 || code === 7) seg(bx, y + CELL, x, ly);
          else if (code === 3 || code === 12) seg(x, ly, x + CELL, ry);
          else if (code === 6 || code === 9) seg(tx, y, bx, y + CELL);
          else { seg(x, ly, tx, y); seg(x + CELL, ry, bx, y + CELL); }
        }
      }
      ctx.strokeStyle = rgba(TH.text, a * (TH.relief ?? 1)); ctx.stroke();
    }
  }

  function drawGlobe(cam, proj, t) {
    const { cx, cy, R } = cam;
    if (R < 2600) {
      if (TH.stars) {
        for (const s of stars) {
          ctx.globalAlpha = s.a * (0.7 + 0.3 * Math.sin(t * 1.3 + s.p));
          ctx.fillStyle = ink(1);
          const x = (((s.x - cam.lon * 2.2) % W) + W) % W;
          ctx.fillRect(x, s.y, s.r, s.r);
        }
        ctx.globalAlpha = 1;
      }
      if (TH.atmo) {
        const g = ctx.createRadialGradient(cx, cy, R * 0.97, cx, cy, R * 1.2);
        g.addColorStop(0, rgba(ATMO, 0.34));
        g.addColorStop(0.35, rgba(ATMO, 0.1));
        g.addColorStop(1, rgba(ATMO, 0));
        ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(cx, cy, R * 1.2, 0, 7); ctx.fill();
      }
    }
    // océano
    if (R < R_FLAT) {
      const og = ctx.createRadialGradient(cx - R * 0.35, cy - R * 0.4, R * 0.05, cx, cy, R);
      og.addColorStop(0, TH.ocean[0]); og.addColorStop(1, TH.ocean[1]);
      ctx.fillStyle = og;
      ctx.beginPath(); ctx.arc(cx, cy, R, 0, 7); ctx.fill();
      if (!TH.atmo && R < 2600) { ctx.strokeStyle = TH.coast; ctx.lineWidth = 1.5; ctx.stroke(); }
    } else {
      ctx.fillStyle = TH.ocean[0]; ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 0.5; ctx.fillStyle = TH.ocean[1]; ctx.fillRect(0, 0, W, H); ctx.globalAlpha = 1;
    }

    projection.scale(R).translate([cx, cy]).rotate([-cam.lon, -cam.lat]).clipExtent([[-2, -2], [W + 2, H + 2]]);
    const detail = R > 9000 ? world.ultra : R > 1100 ? world.hi : world.lo;
    ctx.lineJoin = 'round';
    // retícula: más fina al acercarse
    ctx.beginPath(); path(graticules.get(R < 1000 ? 15 : R < 5000 ? 5 : 1));
    ctx.strokeStyle = TH.grat; ctx.lineWidth = 1; ctx.stroke();
    // tierra
    // con el encuadre cubriendo menos de ~35° de radio, se descarta la geometría que queda fuera
    const reach = Math.max(Math.hypot(cx, cy), Math.hypot(W - cx, cy), Math.hypot(cx, H - cy), Math.hypot(W - cx, H - cy)) / R;
    const near = reach < 0.57 ? (g) => cullOf(g)(cam.lon, cam.lat, Math.asin(reach)) : (g) => g;
    ctx.beginPath(); path(near(detail.landAt ? detail.landAt(cam.lon, cam.lat) : detail.land));
    ctx.fillStyle = TH.land; ctx.fill();
    if (relief) {
      // el relieve solo cae sobre la tierra: se recorta con la misma costa
      ctx.save(); ctx.clip();
      contours(cam);
      ctx.restore();
    }
    ctx.strokeStyle = TH.coast; ctx.lineWidth = 1.3; ctx.stroke();
    ctx.beginPath(); path(near(detail.borders));
    ctx.strokeStyle = TH.border; ctx.lineWidth = 1; ctx.stroke();

    // textura de puntos (solo de lejos)
    const da = clamp((2000 - R) / 1000);
    if (da > 0) {
      const sz = 2.1 * Math.sqrt(R / 400);
      ctx.fillStyle = TH.dots;
      for (const d of dots) {
        const p = proj.raw(d[0], d[1], d[2]);
        if (!p) continue;
        ctx.globalAlpha = da * (TH.dark ? 0.12 + 0.6 * p[2] : 0.06 + 0.3 * p[2]);
        ctx.fillRect(p[0] - sz / 2, p[1] - sz / 2, sz, sz);
      }
      ctx.globalAlpha = 1;
    }
    // sombreado de limbo
    if (R < 4000) {
      const lg = ctx.createRadialGradient(cx, cy, R * 0.55, cx, cy, R);
      lg.addColorStop(0, rgba(TH.limb, 0)); lg.addColorStop(1, rgba(TH.limb, TH.limb[3]));
      ctx.fillStyle = lg;
      ctx.beginPath(); ctx.arc(cx, cy, R, 0, 7); ctx.fill();
    }
  }

  // las mismas curvas sobre el mapa, cuando el encuadre está lo bastante cerca para que se distingan
  function reliefOnMap(cam, proj) {
    if (cam.seg.type !== 'dwell') return;
    const s = cam.seg.stop, f = s.fp;
    if ((f.half / R_EARTH) * cam.R < 46) return;
    const a = easeOut(clamp(cam.ts / 0.9)), k = Math.cos(rad(f.c.lat)) * 111.32;
    const P = (x, y) => proj(f.c.lon + x / k, f.c.lat + y / 110.57);
    for (const { lv, segs } of f.relief) {
      ctx.beginPath();
      for (let i = 0; i < segs.length; i += 4) {
        const p = P(segs[i], segs[i + 1]), q = P(segs[i + 2], segs[i + 3]);
        if (p.z <= 0 || q.z <= 0) continue;
        ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y);
      }
      ctx.strokeStyle = acc((0.12 + 0.3 * lv) * a); ctx.lineWidth = 1.1; ctx.stroke();
    }
  }

  // Torres: sobre el globo, cada lugar visitado levanta una aguja proporcional a sus fotos
  const placeMax = Math.max(1, ...places.map((p) => p.photos || 0));
  function towers(cam, proj) {
    const a = clamp((1500 - cam.R) / 500);
    const seg = cam.seg;
    if (a <= 0 || seg.type === 'cover' || seg.type === 'stat' || seg.type === 'intro') return;
    const curStop = seg.type === 'dwell' ? seg.stop.index : seg.type === 'hop' ? seg.from.index : stops.length - 1;
    const seen = new Map();
    for (const s of stops) { if (s.index > curStop) break; seen.set(s.place.id, { s, n: (seen.get(s.place.id)?.n || 0) + s.n }); }
    const grow = seg.type === 'outro' ? easeOut(clamp(cam.ts / 1.6)) : 1;
    ctx.save(); ctx.lineCap = 'round';
    for (const { s, n } of seen.values()) {
      const h = (0.03 + 0.24 * Math.sqrt(n / placeMax)) * grow;
      const p0 = proj(s.lon, s.lat), p1 = proj(s.lon, s.lat, h);
      if (p0.z <= 0.05) continue;
      ctx.beginPath(); ctx.moveTo(p0.x, p0.y); ctx.lineTo(p1.x, p1.y);
      ctx.strokeStyle = acc(0.18 * a); ctx.lineWidth = 8; ctx.stroke();
      ctx.strokeStyle = acc(0.95 * a); ctx.lineWidth = 2.2; ctx.stroke();
      ctx.fillStyle = TH.dark ? `rgba(255,255,255,${0.95 * a})` : ink(a);
      ctx.beginPath(); ctx.arc(p1.x, p1.y, 3, 0, 7); ctx.fill();
    }
    ctx.restore();
  }

  // Instrumentos de mapa durante una parada: grados en los bordes y barra de escala
  function mapMarks(cam) {
    if (cam.seg.type !== 'dwell') return;
    const a = clamp((cam.ts - 0.25) / 0.5) * clamp((cam.dur - cam.ts) / 0.3);
    if (a <= 0) return;
    const step = cam.R < 1000 ? 15 : cam.R < 5000 ? 5 : 1;
    const lbl = (v, pos, neg) => `${Math.abs(Math.round(v))}°${v >= 0 ? pos : neg}`;
    let prev = null, n = 0;
    for (let y = 420; y <= 850 && n < 4; y += 5) {
      const ll = projection.invert([M + 2, y]);
      if (!ll || !Number.isFinite(ll[1])) { prev = null; continue; }
      const cell = Math.floor(ll[1] / step);
      if (prev != null && cell !== prev) {
        const v = Math.max(cell, prev) * step;
        ctx.fillStyle = ink(0.5 * a); ctx.fillRect(M, y - 1, 10, 1.5);
        text(lbl(v, 'N', 'S'), M + 16, y + 5, { font: MONO(17), color: soft(0.45), alpha: a });
        n++;
      }
      prev = cell;
    }
    prev = null; n = 0;
    for (let x = M + 150; x <= W - M - 280 && n < 4; x += 5) {
      const ll = projection.invert([x, 884]);
      if (!ll || !Number.isFinite(ll[0])) { prev = null; continue; }
      const cell = Math.floor(ll[0] / step);
      if (prev != null && cell !== prev && Math.abs(cell - prev) === 1) {
        const v = Math.max(cell, prev) * step;
        ctx.fillStyle = ink(0.5 * a); ctx.fillRect(x - 1, 874, 1.5, 10);
        text(lbl(v, 'E', 'W'), x + 6, 884, { font: MONO(17), color: soft(0.45), alpha: a });
        n++;
      }
      prev = cell;
    }
    // barra de escala
    const pxKm = cam.R / R_EARTH;
    const km = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000].find((k) => k * pxKm >= 90) || 5000;
    const w = km * pxKm, x1 = W - M, yb = 880;
    if (w <= 240) {
      ctx.fillStyle = ink(0.7 * a);
      ctx.fillRect(x1 - w, yb, w, 1.5); ctx.fillRect(x1 - w, yb - 6, 1.5, 7); ctx.fillRect(x1 - 1.5, yb - 6, 1.5, 7);
      text(km < 1 ? `${km * 1000} M` : `${km} KM`, x1, yb - 12, { font: MONO(17), color: soft(0.55), align: 'right', alpha: a });
    }
  }

  // anillos de distancia alrededor del centro: la referencia de escala cuando ya no hay costa que ver
  function rangeRings(cam) {
    const a = clamp((cam.R - 30000) / 40000);
    if (a <= 0 || cam.seg.type !== 'dwell') return;
    const pxKm = cam.R / R_EARTH;
    const stepKm = [0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50].find((s) => s * pxKm >= 120) || 100;
    ctx.save();
    ctx.setLineDash([3, 7]);
    for (let i = 1; i <= 4; i++) {
      const r = i * stepKm * pxKm;
      ctx.beginPath(); ctx.arc(cam.cx, cam.cy, r, 0, 7);
      ctx.strokeStyle = ink(0.16 * a); ctx.lineWidth = 1; ctx.stroke();
      const lbl = stepKm * i < 1 ? `${Math.round(stepKm * i * 1000)} m` : `${+(stepKm * i).toFixed(1)} km`;
      text(lbl, cam.cx + r * 0.7071 + 6, cam.cy - r * 0.7071 - 4, { font: MONO(17), color: soft(0.45), alpha: a });
    }
    ctx.restore();
  }

  // arco de círculo máximo elevado sobre la esfera; frac = cuánto se ha recorrido
  function drawArc(hop, proj, frac, alpha) {
    const ang = hop.km / R_EARTH;
    const hmax = Math.min(0.22, ang * 0.09);
    const n = clamp(Math.ceil(ang * 70), 10, 110);
    const m = Math.max(1, Math.ceil(n * frac));
    ctx.beginPath();
    let pen = false, head = null;
    for (let i = 0; i <= m; i++) {
      const u = Math.min(frac, i / n);
      const [lon, lat] = hop.interp(u);
      const p = proj(lon, lat, hmax * Math.sin(Math.PI * u));
      if (p.vis) { pen ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y); pen = true; } else pen = false;
      head = p;
    }
    ctx.lineCap = 'round';
    ctx.strokeStyle = acc(alpha * 0.16); ctx.lineWidth = 9; ctx.stroke();
    ctx.strokeStyle = acc(alpha); ctx.lineWidth = 2.6; ctx.stroke();
    return head;
  }

  function drawJourney(cam, proj, t) {
    const seg = cam.seg;
    const curStop = seg.type === 'dwell' ? seg.stop.index : seg.type === 'hop' ? seg.from.index : seg.type === 'outro' ? stops.length - 1 : -1;
    let head = null;
    for (const hop of hops) {
      if (hop.to.index <= curStop) drawArc(hop, proj, 1, seg.type === 'outro' ? 0.85 : 0.6);
      else if (hop === seg) head = drawArc(hop, proj, cam.e, 0.95);
    }
    // constelación de fotos sobre el mapa (solo de cerca tiene sentido)
    if (cam.R > 900) {
      const big = clamp((cam.R - 60000) / 300000); // de muy cerca los puntos crecen un poco
      const sz = 2.8 + 2.2 * big;
      for (const s of stops) {
        if (s.index > curStop) break;
        const live = s.index === curStop && seg.type === 'dwell';
        const reveal = live ? easeOut(clamp(cam.ts / (0.75 * (s.spots.length ? seg.ov : cam.dur)))) : 1;
        for (const q of s.fp.pts) {
          if (q.f > reveal) break;
          const p = proj(q.lon, q.lat);
          if (!(p.z > 0 && p.x > -4 && p.x < W + 4 && p.y > -4 && p.y < H + 4)) continue;
          const on = live && cam.spot >= 0 && q.spot === cam.spot;
          ctx.globalAlpha = on ? 0.9 : live && cam.spot >= 0 ? 0.3 : 0.5;
          ctx.fillStyle = on ? hot(1) : acc(1);
          ctx.fillRect(p.x - sz / 2, p.y - sz / 2, sz, sz);
        }
      }
      ctx.globalAlpha = 1;
    }
    // marcadores de lugares visitados
    const seen = new Set();
    for (const s of stops) {
      if (s.index > curStop || seen.has(s.place.id)) continue;
      seen.add(s.place.id);
      const p = proj(s.lon, s.lat);
      if (p.z <= 0) continue;
      ctx.beginPath(); ctx.arc(p.x, p.y, 9, 0, 7);
      ctx.strokeStyle = acc(0.75); ctx.lineWidth = 1.6; ctx.stroke();
      ctx.beginPath(); ctx.arc(p.x, p.y, 3.6, 0, 7);
      ctx.fillStyle = ink(1); ctx.fill();
    }
    if (seg.type === 'dwell') {
      const tgt = cam.spot >= 0 ? seg.stop.spots[cam.spot] : seg.stop;
      const p = proj(tgt.lon, tgt.lat);
      for (let i = 0; i < 2; i++) {
        const ph = (t * 0.7 + i * 0.5) % 1;
        ctx.beginPath(); ctx.arc(p.x, p.y, 10 + 70 * ph, 0, 7);
        ctx.strokeStyle = hot(0.7 * (1 - ph)); ctx.lineWidth = 2; ctx.stroke();
      }
    }
    if (head && head.vis) {
      const g = ctx.createRadialGradient(head.x, head.y, 0, head.x, head.y, 34);
      g.addColorStop(0, acc(0.9)); g.addColorStop(0.25, acc(0.45)); g.addColorStop(1, acc(0));
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(head.x, head.y, 34, 0, 7); ctx.fill();
      ctx.fillStyle = TH.dark ? '#fff' : ink(1);
      ctx.beginPath(); ctx.arc(head.x, head.y, 4.5, 0, 7); ctx.fill();
    }
  }

  // rótulo de la localidad sobre el mapa, anclado al punto
  function spotLabel(cam, proj) {
    if (cam.seg.type !== 'dwell' || cam.spot < 0) return;
    const sp = cam.seg.stop.spots[cam.spot];
    const a = Math.min(clamp((cam.v - 0.3) / 0.18), cam.spot === cam.seg.stop.spots.length - 1 ? 1 : clamp((1 - cam.v) / 0.08));
    if (a <= 0) return;
    const p = proj(sp.lon, sp.lat);
    const name = sp.name || fmtCoord(sp, 3);
    const sub = `${fmtRange(sp.startMs, sp.endMs, lang).toUpperCase()}  ·  ${nf.format(sp.n)} ${L.photos}`;
    const fName = TITLE(58), fSub = MONO(18, 500);
    const maxW = 560;
    const wName = Math.min(maxW, measure(name, fName)), wSub = Math.min(maxW, measure(sub, fSub, 1.5));
    const bw = Math.max(wName, wSub) + 44, bh = 112;
    // a la derecha del punto si cabe; si no, a la izquierda
    let bx = p.x + 46;
    if (bx + bw > W - 24) bx = p.x - 46 - bw;
    bx = clamp(bx, 24, W - 24 - bw);
    const by = clamp(p.y - 150, 440, 900);
    ctx.save();
    ctx.globalAlpha = a;
    ctx.translate(0, (1 - easeOut(a)) * 12);
    ctx.strokeStyle = hot(0.9); ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(bx < p.x - bw / 2 ? bx + bw : bx, by + bh); ctx.stroke();
    ctx.fillStyle = BG(0.86); ctx.fillRect(bx, by, bw, bh);
    ctx.fillStyle = hot(1); ctx.fillRect(bx, by, 4, bh);
    text(name, bx + 24, by + 60, { font: fName, maxW });
    text(sub, bx + 24, by + 92, { font: fSub, color: ink(0.7), ls: 1.5, maxW });
    ctx.restore();
  }

  function scrims(cam) {
    const z = clamp((cam.R - 430) / 500);
    const edge = cam.seg.type === 'intro' || cam.seg.type === 'outro';
    if (!edge) {
      const zb = Math.max(z, 0.72), y0 = lerp(1030, 900, z);
      const gb = ctx.createLinearGradient(0, y0, 0, y0 + 230);
      gb.addColorStop(0, BG(0)); gb.addColorStop(1, BG(0.97 * zb));
      ctx.fillStyle = gb; ctx.fillRect(0, y0, W, 230);
      ctx.fillStyle = BG(0.97 * zb); ctx.fillRect(0, y0 + 230, W, H - y0 - 230);
    }
    if (z <= 0) return;
    let g = ctx.createLinearGradient(0, 0, 0, 440);
    g.addColorStop(0, BG(0.97 * z)); g.addColorStop(0.55, BG(0.75 * z)); g.addColorStop(1, BG(0));
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, 440);
    if (edge) {
      g = ctx.createLinearGradient(0, 900, 0, 1130);
      g.addColorStop(0, BG(0)); g.addColorStop(1, BG(0.97 * z));
      ctx.fillStyle = g; ctx.fillRect(0, 900, W, 230);
      ctx.fillStyle = BG(0.97 * z); ctx.fillRect(0, 1130, W, H - 1130);
    }
  }

  // cabecera: título, fecha corriendo e histograma de fotos por día
  function header(alpha, curMs) {
    if (alpha <= 0) return;
    ctx.save(); ctx.globalAlpha = alpha;
    const y = 250;
    text(period.title, M, y, { font: TITLE(58, true), maxW: 520 });
    const day = clamp(Math.floor(curMs / DAYMS), period.startDay, period.endDay);
    text(fmtDay(day, lang).toUpperCase(), W - M, y - 4, { font: MONO(26, 500), align: 'right', color: acc(1), ls: 2 });

    const x0 = M, w = W - 2 * M, base = y + 96, hMax = 62;
    const bw = w / bins.length, gap = bw > 6 ? 2 : bw > 3 ? 0.8 : 0.5;
    const cur = (clamp(curMs / DAYMS, period.startDay, period.endDay + 1) - period.startDay) / binDays;
    for (let i = 0; i < bins.length; i++) {
      const hh = bins[i] ? Math.max(binColor ? 5 : 2, Math.sqrt(bins[i] / binMax) * hMax) : 0;
      if (!hh) continue;
      ctx.fillStyle = i <= cur ? (binColor ? rgba(binColor[i], 1) : acc(1)) : ink(0.2);
      ctx.fillRect(x0 + i * bw, base - hh, Math.max(1, bw - gap), hh);
    }
    ctx.fillStyle = ink(0.25); ctx.fillRect(x0, base + 1, w, 1);
    const xc = x0 + clamp(cur / bins.length) * w;
    ctx.fillStyle = hot(1); ctx.fillRect(xc - 1, base - hMax - 8, 2, hMax + 14);
    // marcas: meses si el periodo es largo, días si es corto
    const labelStep = nDays <= 10 ? 1 : nDays <= 45 ? 7 : 0;
    for (let d = period.startDay; d <= period.endDay; d++) {
      const dt = new Date(d * DAYMS);
      const x = x0 + ((d - period.startDay) / binDays) * bw;
      if (labelStep === 0 && dt.getUTCDate() === 1) {
        ctx.fillStyle = ink(0.3); ctx.fillRect(x, base + 1, 1, 6);
        if (nDays < 800) text(monthInitial(dt.getUTCMonth(), lang), x + 5, base + 24, { font: MONO(17), color: soft(0.45) });
      } else if (labelStep && (d - period.startDay) % labelStep === 0) {
        ctx.fillStyle = ink(0.3); ctx.fillRect(x, base + 1, 1, 6);
        text(String(dt.getUTCDate()), x + 4, base + 24, { font: MONO(17), color: soft(0.45) });
      }
    }
    ctx.restore();
  }

  function footprint(s, x, y, w, h, reveal, spot) {
    ctx.save();
    ctx.fillStyle = ink(0.04); ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = ink(0.22); ctx.lineWidth = 1; ctx.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    ctx.beginPath(); ctx.rect(x, y, w, h); ctx.clip();
    const sc = (Math.min(w, h) / 2 - 20) / s.fp.half;
    const ox = x + w / 2, oy = y + h / 2;
    // cuadrícula en km
    const niceKm = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200, 500].find((k) => k * sc > 36) || 1000;
    const g = niceKm * sc;
    ctx.strokeStyle = ink(0.07);
    ctx.beginPath();
    for (let gx = ox - Math.ceil((ox - x) / g) * g; gx < x + w; gx += g) { ctx.moveTo(gx, y); ctx.lineTo(gx, y + h); }
    for (let gy = oy - Math.ceil((oy - y) / g) * g; gy < y + h; gy += g) { ctx.moveTo(x, gy); ctx.lineTo(x + w, gy); }
    ctx.stroke();
    // curvas de nivel de la densidad de fotos
    for (const { lv, segs } of s.fp.relief) {
      ctx.beginPath();
      for (let i = 0; i < segs.length; i += 4) { ctx.moveTo(ox + segs[i] * sc, oy - segs[i + 1] * sc); ctx.lineTo(ox + segs[i + 2] * sc, oy - segs[i + 3] * sc); }
      ctx.strokeStyle = acc((0.16 + 0.34 * lv) * reveal); ctx.lineWidth = 1; ctx.stroke();
    }
    // recorrido cronológico + puntos
    const pts = s.fp.pts;
    let lastP = null;
    ctx.beginPath();
    for (const q of pts) { if (q.f > reveal) break; const px = ox + q.x * sc, py = oy - q.y * sc; lastP ? ctx.lineTo(px, py) : ctx.moveTo(px, py); lastP = [px, py]; }
    ctx.strokeStyle = acc(0.22); ctx.lineWidth = 1; ctx.stroke();
    for (const q of pts) {
      if (q.f > reveal) break;
      const on = spot >= 0 && q.spot === spot;
      ctx.fillStyle = on ? hot(1) : acc(spot >= 0 ? 0.4 : 0.8);
      const z = on ? 3.6 : 2.6;
      ctx.fillRect(ox + q.x * sc - z / 2, oy - q.y * sc - z / 2, z, z);
    }
    if (lastP && reveal < 1) { ctx.fillStyle = hot(1); ctx.beginPath(); ctx.arc(lastP[0], lastP[1], 4, 0, 7); ctx.fill(); }
    // rótulo y escala
    text(L.footprint, x + 12, y + 24, { font: MONO(17, 500), color: soft(0.55), ls: 2 });
    ctx.fillStyle = ink(0.6); ctx.fillRect(x + 12, y + h - 16, g, 2);
    text(`${niceKm} km`, x + 12, y + h - 24, { font: MONO(17), color: soft(0.55) });
    ctx.restore();
  }

  // recorte al aspecto del marco, un poco hacia arriba (donde suelen estar las caras)
  function cropTo(img, x, y, w, h, zoom = 1) {
    const ar = w / h, sar = img.width / img.height;
    const sw = (sar > ar ? img.height * ar : img.width) / zoom, sh = (sar > ar ? img.height : img.width / ar) / zoom;
    ctx.drawImage(img, (img.width - sw) / 2, (img.height - sh) * 0.4, sw, sh, x, y, w, h);
  }

  // caption: pie tipo polaroid dentro del marco, { title, sub }
  function card(img, cx, cy, w, h, rot, a, { zoom = 1, caption, from } = {}) {
    if (a <= 0 || !img) return;
    // entra fundiéndose y asentándose, sin rebote
    let e = easeOut(clamp(a)), s = 0.9 + 0.1 * e;
    if (from && a < 1) {
      // nace del punto del mapa donde se tomó y viaja hasta su sitio
      e = easeInOut(clamp(a)); s = 0.07 + 0.93 * e;
      ctx.save();
      ctx.globalAlpha *= (1 - e) * 0.9;
      ctx.beginPath(); ctx.arc(from.x, from.y, 6 + 34 * clamp(a * 1.6), 0, 7); ctx.strokeStyle = acc(1); ctx.lineWidth = 2; ctx.stroke();
      ctx.beginPath(); ctx.moveTo(from.x, from.y); ctx.lineTo(lerp(from.x, cx, e), lerp(from.y, cy, e)); ctx.strokeStyle = acc(0.5); ctx.lineWidth = 1.2; ctx.stroke();
      ctx.restore();
      cx = lerp(from.x, cx, e); cy = lerp(from.y, cy, e) - (1 - e) * 22;
    }
    const b = w > 320 ? 10 : 6, foot = caption ? 74 : 0;
    ctx.save();
    ctx.globalAlpha *= clamp(a / 0.6);
    ctx.translate(cx, cy + (1 - e) * 22); ctx.rotate(rot * e); ctx.scale(s, s);
    ctx.fillStyle = TH.dark ? 'rgba(0,0,0,0.45)' : 'rgba(40,30,10,0.22)'; ctx.fillRect(-w / 2 + 6, -h / 2 + 10, w, h);
    ctx.fillStyle = TH.cardFrame; ctx.fillRect(-w / 2, -h / 2, w, h);
    cropTo(img, -w / 2 + b, -h / 2 + b, w - 2 * b, h - 2 * b - foot, zoom);
    if (caption) {
      // el marco es claro en casi todos los temas: el pie va en el tono oscuro del tema
      const dark = TH.dark ? BG(1) : ink(1);
      const f = MONO(21, 700);
      text(ellipsize(caption.title, f, 1, w - 2 * b - 16), -w / 2 + b + 8, h / 2 - foot + 26, { font: f, color: dark, ls: 1 });
      text(caption.sub, -w / 2 + b + 8, h / 2 - foot + 56, { font: MONO(17, 500), color: dark, ls: 1, alpha: 0.75 });
    }
    ctx.restore();
  }

  function coverPanel(ts, dur) {
    const n = coverTiles.length;
    const out = clamp((dur - ts) / 0.45);
    if (n) {
      const [cols, rows] = n >= 12 ? [3, 4] : n >= 6 ? [2, 3] : n >= 2 ? [1, 2] : [1, 1];
      const tw = W / cols, th = H / rows;
      ctx.save();
      ctx.globalAlpha = out;
      ctx.fillStyle = BG(1); ctx.fillRect(0, 0, W, H);
      for (let i = 0; i < cols * rows; i++) {
        const a = clamp((ts - coverOrder[i] * 0.07) / 0.4);
        if (a <= 0) continue;
        const x = (i % cols) * tw, y = Math.floor(i / cols) * th;
        ctx.save();
        ctx.globalAlpha = out * a;
        ctx.beginPath(); ctx.rect(x, y, tw, th); ctx.clip();
        // cada foto entra asentándose y sigue acercándose despacio mientras dura la portada
        cropTo(coverTiles[i], x, y, tw, th, 1.12 - 0.08 * easeOut(a) + 0.05 * (ts / dur));
        ctx.restore();
      }
      // velo: el título se tiene que leer encima de cualquier foto
      // solo en la franja del título, para no apagar la mitad del mosaico
      const g = ctx.createLinearGradient(0, 860, 0, 1760);
      // un fondo claro necesita un velo más denso: una foto oscura debajo le quita contraste al subtítulo
      const veil = TH.dark ? 0.84 : 0.92;
      g.addColorStop(0, BG(0)); g.addColorStop(0.3, BG(veil)); g.addColorStop(0.72, BG(veil)); g.addColorStop(1, BG(0.3));
      ctx.fillStyle = g; ctx.fillRect(0, 860, W, 900);
      ctx.fillStyle = BG(0.3); ctx.fillRect(0, 1760, W, H - 1760);
      ctx.restore();
    }
    ctx.save(); ctx.globalAlpha = Math.min(clamp((ts - 0.25) / 0.5), out);
    ctx.translate(0, (1 - easeOut(clamp((ts - 0.25) / 0.8))) * 30);
    text(period.title, M - 8, 1390, { font: TITLE(period.title.length <= 5 ? 300 : 190, true), maxW: W - 2 * M });
    text(period.subtitle, M, 1458, { font: MONO(27, 700), color: acc(1), ls: 5, maxW: W - 2 * M });
    ctx.restore();
  }

  // dónde van las fotos de una escena de datos según cuántas haya: [x, y, ancho, alto, giro]
  const STAT_CARDS = {
    1: [[540, 668, 600, 760, -0.02]],
    2: [[322, 640, 420, 540, -0.035], [758, 712, 420, 540, 0.03]],
    3: [[262, 716, 380, 490, -0.05], [818, 716, 380, 490, 0.05], [540, 610, 400, 520, 0.012]],
  };
  const STAT_CAPTIONED = [[206, 640, 312, 470, -0.03], [540, 690, 312, 470, 0.02], [874, 640, 312, 470, -0.015]];

  function statPanel(seg, ts, dur) {
    const sc = seg.scene;
    const a = Math.min(clamp(ts / 0.3), clamp((dur - ts) / 0.25));
    if (a <= 0) return;
    const slots = sc.key === 'places' ? STAT_CAPTIONED : STAT_CARDS[sc.cards.length] || [];
    sc.cards.forEach((c, i) => {
      const [x, y, w, h, rot] = slots[i];
      const pop = clamp((ts - 0.1 - i * 0.13) / 0.55);
      ctx.save(); ctx.globalAlpha = clamp((dur - ts) / 0.25);
      card(c.img, x, y, w, h, rot, pop, {
        zoom: 1 + 0.07 * (ts / dur),
        caption: c.title != null ? { title: c.title.toUpperCase(), sub: `${nf.format(c.sub)} ${L.photos}` } : null,
      });
      ctx.restore();
    });
    ctx.save(); ctx.globalAlpha = a;
    ctx.translate(0, (1 - easeOut(clamp(ts / 0.4))) * 18);
    text(sc.label, M, 1128, { font: MONO(23, 700), color: acc(1), ls: 3 });
    const pad = (v) => String(v).padStart(2, '0');
    text(`${pad(seg.index + 1)}/${pad(statScenes.length)}`, W - M, 1128, { font: MONO(22), color: soft(0.55), align: 'right', ls: 1 });
    const num = sc.fmt(sc.value * easeOut(clamp(ts / 1.1)));
    const w = text(num, M - 8, 1356, { font: TITLE(250), maxW: W - 2 * M - (sc.unit ? 170 : 0) });
    if (sc.unit) text(sc.unit, M + w + 12, 1356, { font: TITLE(110, true), color: ink(0.7) });
    const la = clamp((ts - 0.45) / 0.4);
    if (sc.line) text(sc.line, M, 1424, { font: MONO(27, 500), color: ink(0.85), ls: 2, alpha: la, maxW: W - 2 * M });
    if (sc.sub) text(sc.sub, M, 1468, { font: MONO(22), color: soft(0.55), ls: 1.5, alpha: clamp((ts - 0.7) / 0.4), maxW: W - 2 * M });
    ctx.restore();
  }

  // dónde cae en pantalla el lugar de una foto (si está a la vista, sobre el mapa)
  function originOf(img, proj, done) {
    if (done || !proj || !img?.geo) return null;
    const o = proj(img.geo.lon, img.geo.lat);
    if (o.z <= 0 || o.x < 30 || o.x > W - 30 || o.y < 240 || o.y > 1040) return null;
    return o;
  }

  function dwellPanel(s, alpha, ts, done, spot = -1, proj = null) {
    if (alpha <= 0) return;
    const seg = s.seg;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(0, (1 - easeOut(clamp(alpha))) * 18);
    const span = s.spots.length ? seg.ov : seg.t1 - seg.t0;
    const reveal = done ? 1 : easeOut(clamp(ts / Math.max(0.6, 0.75 * span)));
    const tag = `${L.stop} ${String(s.index + 1).padStart(2, '0')}/${String(stops.length).padStart(2, '0')}${s.revisit ? ` · ${L.back}` : ''}`;
    text(tag, M, 1128, { font: MONO(23, 700), color: acc(1), ls: 3 });
    const at = spot >= 0 ? s.spots[spot] : s;
    text(fmtCoord(at, 4), W - M, 1128, { font: MONO(22), color: soft(0.55), align: 'right', ls: 1 });
    text(s.place.name || fmtCoord(s, 2), M - 4, 1236, { font: TITLE(116), maxW: W - 2 * M });
    const ctxName = s.place.city && s.place.city !== s.place.name ? s.place.city : s.place.country;
    const line = [ctxName, fmtRange(s.startMs, s.endMs, lang)].filter(Boolean).join('  ·  ').toUpperCase();
    const side = s.hours ? 96 : 0;
    text(line, M, 1288, { font: MONO(25, 500), color: ink(0.8), ls: 2, maxW: W - 2 * M - side });
    if (s.hours) {
      // 24 horas en círculo, medianoche arriba
      const cx = W - M - 38, cy = 1296, r0 = 13;
      ctx.beginPath(); ctx.arc(cx, cy, r0 - 3, 0, 7); ctx.strokeStyle = ink(0.28); ctx.lineWidth = 1; ctx.stroke();
      ctx.lineWidth = 3; ctx.strokeStyle = acc(1);
      for (let h = 0; h < 24; h++) {
        const v = s.hours[h] * reveal;
        if (v <= 0) continue;
        const ang = -Math.PI / 2 + (h / 24) * 2 * Math.PI, r1 = r0 + 2 + 20 * v;
        ctx.beginPath(); ctx.moveTo(cx + Math.cos(ang) * r0, cy + Math.sin(ang) * r0); ctx.lineTo(cx + Math.cos(ang) * r1, cy + Math.sin(ang) * r1); ctx.stroke();
      }
      ctx.fillStyle = ink(0.7); ctx.fillRect(cx - 0.5, cy - r0 - 26, 1, 5);
    }
    if (spot >= 0 && !done) {
      const sp = s.spots[spot];
      const meta = `${L.spot} ${spot + 1}/${s.spots.length}  ·  ${(sp.name || '').toUpperCase()}  ·  ${nf.format(sp.n)} ${L.photos}`;
      text(ellipsize(meta, MONO(22, 700), 1.5, W - 2 * M - side), M, 1326, { font: MONO(22, 700), color: hot(1), ls: 1.5 });
    } else {
      const shown = Math.round(s.n * reveal);
      let meta = `${nf.format(shown)} ${L.photos}  ·  ${s.days} ${s.days === 1 ? L.day : L.days}`;
      const extra = s.spots.length ? s.spots.map((x) => x.name).filter(Boolean) : s.moments;
      text(ellipsize(meta, MONO(22), 1.5, W - 2 * M - side), M, 1326, { font: MONO(22), color: soft(0.5), ls: 1.5 });
    }

    const by = 1352, bh = 230;
    const cards = cardsMode === 'none' ? [] : s.cards || [];
    const large = cardsMode === 'large' && cards.length > 0;
    const showFp = template.footprint !== 'none' || !cards.length;
    const wide = template.footprint === 'wide' || !cards.length;
    if (showFp && !large) footprint(s, M, by, wide ? W - 2 * M : 230, bh, reveal, done ? -1 : spot);
    if (wide && !large) { ctx.restore(); return; }
    // cartas: máximo 3 a la vista; con más localidades, las nuevas reemplazan a las viejas
    const ficha = !large && cards.some((c) => c?.exif);
    const cw = large ? 296 : 204, ch = large ? 300 : ficha ? 172 : bh, gap = large ? 36 : 24;
    const x1 = large ? M : M + 230 + 36;
    let lastShown = -1;
    cards.forEach((_, i) => { if (done || ts >= seg.cardAt[i]) lastShown = i; });
    cards.forEach((img, i) => {
      if (i > lastShown || i <= lastShown - 3) return;
      const a = done ? 1 : clamp((ts - seg.cardAt[i]) / 0.4);
      const slot = i % 3;
      const rot = [-0.035, 0.02, -0.015][slot];
      card(img, x1 + cw / 2 + slot * (cw + gap), by + ch / 2 + [4, -6, 2][slot], cw, ch, rot, a, { from: originOf(img, proj, done) });
      if (ficha && img?.exif) {
        const fa = clamp((a - 0.75) / 0.25), fx = x1 + slot * (cw + gap) + 2;
        // franja de análisis: histograma de luz, paleta y lente
        const sy = by + ch + 12, sh = 22;
        ctx.save(); ctx.globalAlpha *= fa;
        ctx.fillStyle = ink(0.55);
        img.hist.forEach((v, k) => { const hh = Math.max(1, v * sh); ctx.fillRect(fx + k * 2.8, sy + sh - hh, 2, hh); });
        ctx.fillStyle = ink(0.3); ctx.fillRect(fx, sy + sh + 1, 32 * 2.8 - 0.8, 1);
        img.palette.forEach((c, k) => { ctx.fillStyle = rgba(c, 1); ctx.fillRect(fx + 96 + k * 11, sy, 9, sh); });
        ctx.restore();
        if (img.lens) text(img.lens, fx + cw - 4, sy + sh - 3, { font: MONO(17, 500), color: soft(0.7), align: 'right', alpha: fa });
        img.exif.forEach((ln, j) => text(ln, fx, sy + sh + 24 + j * 24, { font: MONO(17), color: soft(0.6), alpha: fa, maxW: cw + gap - 8 }));
      }
    });
    ctx.restore();
  }

  function hopPanel(seg, alpha, u) {
    if (alpha <= 0) return;
    ctx.save(); ctx.globalAlpha = alpha;
    text(L.transit, M, 1128, { font: MONO(23, 700), color: acc(1), ls: 3 });
    const [lon, lat] = seg.interp(easeInOut(u));
    text(fmtCoord({ lat, lon }, 4), W - M, 1128, { font: MONO(22), color: soft(0.55), align: 'right', ls: 1 });
    const km = seg.km * easeInOut(u);
    const w = text(seg.km < 20 ? km.toFixed(1) : nf.format(Math.round(km)), M - 4, 1236, { font: TITLE(116) });
    text('km', M + w + 14, 1236, { font: TITLE(64, true), color: ink(0.7) });
    const route = `${seg.from.place.name || '·'}  →  ${seg.to.place.name || '·'}`.toUpperCase();
    text(route, M, 1288, { font: MONO(25, 500), color: ink(0.8), ls: 2, maxW: W - 2 * M });
    ctx.restore();
  }

  function chapterPanel(ch, ts, dur) {
    const a = Math.min(clamp((ts - 0.1) / 0.6), clamp((dur - 0.3 - ts) / 0.5));
    if (a <= 0) return;
    ctx.save();
    ctx.fillStyle = BG(0.62 * a); ctx.fillRect(0, 0, W, H);
    ctx.globalAlpha = a;
    const rise = (1 - easeOut(clamp((ts - 0.1) / 1.1))) * 26;
    const pad = (v) => String(v).padStart(2, '0');
    text(`${L.chapter} ${pad(ch.index + 1)} / ${pad(chapters.length)}`, W / 2, 712 + rise, { font: MONO(23, 700), color: acc(1), align: 'center', ls: 8 });
    text(ch.title, W / 2, 876 + rise, { font: TITLE(ch.title.length <= 10 ? 190 : 124, true), align: 'center', maxW: W - 2 * M });
    const lw = 120 * easeOut(clamp((ts - 0.4) / 0.9));
    ctx.fillStyle = acc(0.8); ctx.fillRect(W / 2 - lw, 930 + rise, 2 * lw, 1.5);
    text(ch.sub, W / 2, 990 + rise, { font: MONO(23, 500), color: ink(0.82), align: 'center', ls: 3, alpha: clamp((ts - 0.5) / 0.6), maxW: W - 2 * M });
    ctx.restore();
  }

  // Créditos a pantalla completa: la marca del proyecto, el repositorio, y dónde vive y con qué se hizo
  const ghPath = new Path2D(GITHUB_MARK), clPath = new Path2D(CLAUDE_MARK);
  function mark(p, cx, cy, size, color) {
    ctx.save(); ctx.translate(cx - size / 2, cy - size / 2); ctx.scale(size / 24, size / 24);
    ctx.fillStyle = color; ctx.fill(p); ctx.restore();
  }
  function endCard(ts) {
    const a = clamp(ts / 0.7);
    ctx.save();
    ctx.fillStyle = BG(a); ctx.fillRect(0, 0, W, H);
    const [name, link] = credit.includes('/') ? [credit.split('/').pop().toUpperCase(), credit] : [credit.toUpperCase(), ''];
    // el logo: el disco a medias, como un planeta en cuarto creciente
    const la = clamp((ts - 0.3) / 0.7), r = 74, ly = 700 + (1 - easeOut(la)) * 20;
    ctx.globalAlpha = la;
    ctx.beginPath(); ctx.arc(W / 2, ly, r, Math.PI / 2, -Math.PI / 2); ctx.fillStyle = acc(1); ctx.fill();
    ctx.beginPath(); ctx.arc(W / 2, ly, r, 0, 7); ctx.strokeStyle = acc(1); ctx.lineWidth = 5; ctx.stroke();
    text(name, W / 2 + 11, ly + 190, { font: MONO(64, 700), align: 'center', ls: 22 });
    if (link) text(link, W / 2, ly + 262, { font: MONO(28), color: acc(1), align: 'center', ls: 1, alpha: clamp((ts - 0.7) / 0.6) });
    // dónde vive el código y con qué se hizo
    const ma = clamp((ts - 1.1) / 0.7), my = 1290;
    ctx.globalAlpha = ma;
    mark(ghPath, W / 2 - 150, my, 92, ink(1));
    mark(clPath, W / 2 + 150, my, 92, ink(1));
    text('+', W / 2, my + 14, { font: MONO(40), color: soft(0.6), align: 'center' });
    text('GITHUB', W / 2 - 150, my + 96, { font: MONO(21, 500), color: soft(0.6), align: 'center', ls: 4 });
    text('CLAUDE', W / 2 + 150, my + 96, { font: MONO(21, 500), color: soft(0.6), align: 'center', ls: 4 });
    ctx.restore();
  }

  // grano y viñeta: quitan el aire de gráfico de computadora
  const grains = TH.grain ? Array.from({ length: 4 }, () => {
    const g = createCanvas(360, 640), gx = g.getContext('2d'), im = gx.createImageData(360, 640);
    for (let i = 0; i < im.data.length; i += 4) { const v = 128 + (rng() - 0.5) * 150; im.data[i] = im.data[i + 1] = im.data[i + 2] = v; im.data[i + 3] = 255; }
    gx.putImageData(im, 0, 0);
    return g;
  }) : [];
  function finish(t) {
    if (TH.vignette) {
      ctx.save(); ctx.translate(W / 2, H * 0.47); ctx.scale(1, H / W);
      const g = ctx.createRadialGradient(0, 0, 330, 0, 0, 780);
      g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, `rgba(0,0,0,${TH.vignette})`);
      ctx.fillStyle = g; ctx.fillRect(-W, -W, 2 * W, 2 * W);
      ctx.restore();
    }
    if (grains.length) {
      ctx.save(); ctx.globalCompositeOperation = 'overlay'; ctx.globalAlpha = TH.grain;
      ctx.drawImage(grains[Math.floor(t * 12) % 4], 0, 0, W, H);
      ctx.restore();
    }
  }

  function introPanel(t) {
    const a = Math.min(clamp(t / 0.6), 1 - clamp((t - (INTRO - 0.8)) / 0.6));
    if (a <= 0) return;
    ctx.save(); ctx.globalAlpha = a;
    ctx.translate(0, (1 - easeOut(clamp(t / 0.9))) * 30);
    if (wrapped) {
      // el título y los datos ya salieron en el arranque: aquí solo se anuncia el recorrido
      text(L.route, M - 6, 1390, { font: TITLE(190, true), maxW: W - 2 * M });
      const line = `${stats.stops} ${L.stops}  ·  ${fmtDay(period.startDay, lang, false)} – ${fmtDay(period.endDay, lang, false)}`.toUpperCase();
      text(line, M, 1458, { font: MONO(27, 700), color: acc(1), ls: 4, maxW: W - 2 * M });
      const rk = stats.radiusKm < 10 ? stats.radiusKm.toFixed(1) : Math.round(stats.radiusKm);
      text(`N = ${nf.format(stats.photos)} ${L.photos}  ·  ${nf.format(stats.geotagged)} ${L.gps}  ·  ${L.radius} ${rk} KM`, M, 1506, { font: MONO(22), color: soft(0.55), ls: 1.5, alpha: clamp((t - 0.5) / 0.6), maxW: W - 2 * M });
      ctx.restore();
      return;
    }
    text(period.title, M - 8, 1390, { font: TITLE(period.title.length <= 5 ? 300 : 190, true), maxW: W - 2 * M });
    text(period.subtitle, M, 1458, { font: MONO(27, 700), color: acc(1), ls: 5, maxW: W - 2 * M });
    const line = `${nf.format(stats.photos)} ${L.photos}  ·  ${nf.format(stats.geotagged)} ${L.coords}  ·  ${stats.stops} ${L.stops}`;
    text(line, M, 1506, { font: MONO(22), color: soft(0.55), ls: 1.5, alpha: clamp((t - 0.5) / 0.6), maxW: W - 2 * M });
    ctx.restore();
  }

  function outroPanel(ts) {
    const a = clamp((ts - 1.4) / 0.7);
    if (a <= 0) return;
    ctx.save(); ctx.globalAlpha = a; ctx.translate(0, 62);
    text(period.title, M - 6, 1118, { font: TITLE(150, true), maxW: 600 });
    text(period.subtitle, W - M, 1118, { font: MONO(19, 700), color: acc(1), ls: 3, align: 'right', maxW: 330 });
    const BAR = binColor ? 112 : 0;
    if (binColor) {
      // el periodo entero como código de barras: una franja por día (o semana) con fotos
      const bw = (W - 2 * M) / bins.length, shown = bins.length * easeOut(clamp((ts - 1.4) / 1.6));
      for (let i = 0; i < shown; i++) {
        if (!bins[i]) continue;
        // cada franja crece al aparecer
        const hh = BAR * easeOut(clamp(shown - i, 0, 12) / 12);
        ctx.fillStyle = rgba(binColor[i], 1); ctx.fillRect(M + i * bw, 1150 + BAR - hh, Math.max(1, bw - 0.4), hh);
      }
    } else { ctx.fillStyle = ink(0.25); ctx.fillRect(M, 1150, W - 2 * M, 1); }
    const cells = [
      [stats.totalKm, (v) => (stats.totalKm < 100 ? v.toFixed(1) : nf.format(Math.round(v))), L.km],
      stats.laps >= 0.05
        ? [stats.laps, (v) => `${v.toFixed(2)}×`, L.laps]
        : [stats.activeDays, (v) => String(Math.round(v)), L.days],
      [stats.countries, (v) => String(Math.round(v)), stats.countries === 1 ? L.country : L.countries],
      [stats.places, (v) => String(Math.round(v)), stats.places === 1 ? L.place : L.places],
      [stats.photos, (v) => nf.format(Math.round(v)), L.photos],
      [stats.awayDays, (v) => String(Math.round(v)), L.away],
    ];
    cells.forEach(([val, fmt, label], i) => {
      const col = i % 3, row = Math.floor(i / 3);
      const ca = clamp((ts - 1.8 - i * 0.16) / 0.5);
      const x = M + col * 325, y = (BAR ? 1356 : 1248) + row * (BAR ? 132 : 150);
      text(fmt(val * easeOut(clamp((ts - 1.8 - i * 0.16) / 1.3))), x - 2, y, { font: TITLE(84), alpha: ca, maxW: 300 });
      text(label, x, y + 36, { font: MONO(19, 500), color: soft(0.55), ls: 2, alpha: ca });
    });
    ctx.restore();
  }

  // marca de agua del cierre: proyecto y autor, arriba y dentro de la zona segura
  function creditMark(ts) {
    if (!credit) return;
    const a = clamp((ts - 4.4) / 0.8);
    if (a <= 0) return;
    const [l1, l2] = credit.includes('/') ? [credit.split('/').pop().toUpperCase(), credit] : [credit.toUpperCase(), ''];
    ctx.save(); ctx.globalAlpha = a;
    ctx.translate(0, (1 - easeOut(a)) * -10);
    const w1 = measure(l1, MONO(24, 700), 8);
    ctx.beginPath(); ctx.arc(W / 2 - w1 / 2 - 22, 196, 8, Math.PI / 2, -Math.PI / 2); ctx.fillStyle = acc(1); ctx.fill();
    ctx.beginPath(); ctx.arc(W / 2 - w1 / 2 - 22, 196, 8, 0, 7); ctx.strokeStyle = acc(1); ctx.lineWidth = 2; ctx.stroke();
    text(l1, W / 2 + 8, 205, { font: MONO(24, 700), color: acc(1), align: 'center', ls: 8 });
    if (l2) text(l2, W / 2, 242, { font: MONO(20), color: ink(0.75), align: 'center', ls: 1 });
    ctx.restore();
  }

  function draw(time) {
    const tAll = clamp(time, 0, duration - 1e-4);
    // durante los créditos el fondo es el último cuadro del cierre
    const t = Math.min(tAll, duration - END - 1e-4), tEnd = tAll - (duration - END);
    const cam = camera(t);
    const { seg, u, ts, dur } = cam;
    const proj = makeProj(cam);
    if (TH.tint) {
      const of = (st) => st.tint || baseTint;
      ACC = seg.type === 'dwell' ? of(seg.stop) : seg.type === 'hop' ? (seg.to.chapter?.tint && ts < dur - 0.5 ? seg.to.chapter.tint : mix3(of(seg.from), of(seg.to), cam.e)) : baseTint;
      if (TH.atmo) ATMO = mix3(TH.atmo, ACC, 0.6);
    }
    ctx.setTransform(canvas.width / W, 0, 0, canvas.height / H, 0, 0);
    ctx.globalAlpha = 1;
    // estado del lienzo fijado en cada cuadro: nada de lo que dejó el cuadro anterior puede cambiar este.
    // Sin esto, los extremos redondeados del primer arco se quedaban puestos para el resto del video.
    ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.setLineDash([]); ctx.letterSpacing = '0px';
    ctx.fillStyle = BG(1); ctx.fillRect(0, 0, W, H);

    drawGlobe(cam, proj, t);
    if (seg.type === 'stat') {
      // el globo queda de fondo: lo que se mira es la foto y el número
      ctx.fillStyle = BG(0.4); ctx.fillRect(0, 0, W, H);
    }
    rangeRings(cam);
    reliefOnMap(cam, proj);
    drawJourney(cam, proj, t);
    towers(cam, proj);
    spotLabel(cam, proj);
    scrims(cam);
    mapMarks(cam);

    // fecha "actual" del relato
    let curMs = period.startDay * DAYMS, hAlpha = 1;
    if (seg.type === 'cover' || seg.type === 'stat') hAlpha = 0;
    else if (seg.type === 'intro') { hAlpha = clamp((ts - (INTRO - 0.7)) / 0.6); curMs = stops[0].startMs; }
    else if (seg.type === 'dwell') {
      const s = seg.stop;
      if (!s.spots.length) curMs = lerp(s.startMs, s.endMs, easeOut(clamp(u / 0.75)));
      else if (cam.spot < 0) curMs = s.startMs;
      else {
        const sp = s.spots[cam.spot], isLast = cam.spot === s.spots.length - 1;
        curMs = isLast ? lerp(sp.midMs, s.endMs, clamp((cam.v - 0.6) / 0.4)) : sp.midMs;
      }
    } else if (seg.type === 'hop') curMs = lerp(seg.from.endMs, seg.to.startMs, cam.e);
    else { curMs = (period.endDay + 1) * DAYMS; hAlpha = 1 - clamp(ts / 0.8); }
    header(hAlpha, curMs);

    if (seg.type === 'cover') coverPanel(ts, dur);
    else if (seg.type === 'stat') statPanel(seg, ts, dur);
    else if (seg.type === 'intro') introPanel(ts);
    else if (seg.type === 'dwell') dwellPanel(seg.stop, clamp(ts / 0.35), ts, false, cam.spot, proj);
    else if (seg.type === 'hop') {
      dwellPanel(seg.from, 1 - clamp(ts / 0.25), 0, true);
      if (seg.to.chapter) chapterPanel(seg.to.chapter, ts, dur);
      hopPanel(seg, Math.min(clamp((ts - 0.22) / 0.3), clamp((dur - ts) / 0.22)), u);
    } else {
      dwellPanel(last, 1 - clamp(ts / 0.4), 0, true);
      outroPanel(ts);
      creditMark(ts);
    }
    // en la portada caería encima de las fotos, donde no se lee
    if (END && tEnd > 0) endCard(tEnd);
    finish(tAll);
    if (seg.type === 'outro' && !(tEnd > 0.4)) text(L.sig, W / 2, 1846, { font: MONO(17), color: soft(0.28), align: 'center', ls: 3 });
  }

  // cover: identificadores de las fotos del mosaico, en orden de lectura (para poder vetar alguna)
  // posterTime: el cuadro que sirve de imagen fija (el cierre con los datos, no los créditos)
  return { canvas, draw, duration, posterTime: duration - END - 0.05, segments, W: canvas.width, H: canvas.height, cover: coverTiles.map((c) => c.uuid),
    cards: stops.flatMap((s) => s.cards.map((c, i) => ({ parada: s.index + 1, lugar: s.place.name, foto: i + 1, uuid: c?.uuid || null }))) };
}
