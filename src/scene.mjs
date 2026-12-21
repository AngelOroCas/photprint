// La escena: una función pura draw(t) que pinta el cuadro del segundo t.
// Determinista: mismo input → mismo video.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import { geoOrthographic, geoPath, geoGraticule, geoInterpolate, geoEquirectangular } from 'd3-geo';
import { feature, mesh } from 'topojson-client';
import { createCanvas, loadImage, GlobalFonts } from '@napi-rs/canvas';
import { findDerivative } from './extract.mjs';
import {
  R_EARTH, rad, haversine, centroid, clamp, lerp, easeInOut, easeOut, easeOutBack, mulberry32, fmtCoord,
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
    stop: 'PARADA', back: 'DE VUELTA', photos: 'FOTOS', days: 'DÍAS', day: 'DÍA', transit: 'EN TRÁNSITO',
    footprint: 'HUELLA', coords: 'COORDENADAS', stops: 'PARADAS', spot: 'LOCALIDAD',
    km: 'KM RECORRIDOS', laps: 'VUELTAS AL MUNDO', countries: 'PAÍSES', country: 'PAÍS', places: 'LUGARES', place: 'LUGAR',
    away: 'DÍAS DE VIAJE', far: 'MÁS LEJOS DE CASA', busiest: 'DÍA MÁS FOTOGRAFIADO', sig: 'PHOTPRINT · DIBUJADO CON LA METADATA DE MIS FOTOS',
  },
  en: {
    stop: 'STOP', back: 'BACK AGAIN', photos: 'PHOTOS', days: 'DAYS', day: 'DAY', transit: 'IN TRANSIT',
    footprint: 'FOOTPRINT', coords: 'COORDINATES', stops: 'STOPS', spot: 'SPOT',
    km: 'KM TRAVELED', laps: 'TIMES AROUND EARTH', countries: 'COUNTRIES', country: 'COUNTRY', places: 'PLACES', place: 'PLACE',
    away: 'DAYS AWAY', far: 'FARTHEST FROM HOME', busiest: 'MOST PHOTOGRAPHED DAY', sig: 'PHOTPRINT · DRAWN FROM MY PHOTO METADATA',
  },
};

function registerFonts() {
  const f = (pkg, file) => require.resolve(`@fontsource/${pkg}/files/${file}`);
  GlobalFonts.registerFromPath(f('instrument-serif', 'instrument-serif-latin-400-normal.woff2'), 'PPSerif');
  GlobalFonts.registerFromPath(f('instrument-serif', 'instrument-serif-latin-400-italic.woff2'), 'PPSerif');
  for (const w of [400, 500, 700]) {
    GlobalFonts.registerFromPath(f('jetbrains-mono', `jetbrains-mono-latin-${w}-normal.woff2`), 'PPMono');
  }
}
const MONO = (px, weight = 400) => `${weight} ${px}px PPMono, Menlo, monospace`;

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
        const keep = polys.filter((poly) => {
          let x0 = 180, x1 = -180, y0 = 90, y1 = -90;
          for (const [x, y] of poly[0]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
          return stops.some((s) => s.lon > x0 - 4 && s.lon < x1 + 4 && s.lat > y0 - 4 && s.lat < y1 + 4);
        });
        ultra = { land: { type: 'MultiPolygon', coordinates: keep }, borders: hi.borders };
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

// La mejor foto (según los puntajes de Fotos) de un grupo.
async function bestCard(photos, library, used, apartMs = 0) {
  // apartMs: separación mínima respecto a fotos ya elegidas, para no repetir la misma escena
  const far = (p) => !apartMs || [...used.values()].every((t) => Math.abs(t - p.localMs) > apartMs);
  const ranked = photos.filter((p) => !p.video && !p.shot && !p.skipCard && !used.has(p.uuid) && far(p)).sort((a, b) => b.score + (b.cardBoost || 0) - (a.score + (a.cardBoost || 0))).slice(0, 8);
  for (const p of ranked) {
    const file = findDerivative(library, p.uuid);
    if (!file) continue;
    try {
      const img = await loadImage(file);
      // se reduce una vez para no reescalar un JPEG grande en cada cuadro
      const sc = Math.min(1, 640 / Math.min(img.width, img.height));
      const cv = createCanvas(Math.round(img.width * sc), Math.round(img.height * sc));
      cv.getContext('2d').drawImage(img, 0, 0, cv.width, cv.height);
      used.set(p.uuid, p.localMs);
      return cv;
    } catch {}
  }
  return null;
}

async function pickCards(stops, library) {
  for (const s of stops) {
    const used = new Map();
    s.cards = [];
    if (s.spots.length) {
      // con zoom por localidades: una foto por localidad
      for (const sp of s.spots) s.cards.push(await bestCard(sp.photos, library, used));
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
        const c = await bestCard(slice, library, used);
        if (c) s.cards.push(c);
      }
    }
  }
}

export async function createScene({
  journey, period, lang = 'es', library, theme, template,
  showPhotos = true, duration: targetDuration, maxDuration = 80, scale = 1, credit = '',
}) {
  registerFonts();
  const L = T[lang] || T.es;
  const nf = new Intl.NumberFormat(lang === 'es' ? 'es-MX' : 'en-US');
  const { stops, places, stats, perDay } = journey;
  const TH = theme;
  const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
  const ink = (a) => rgba(TH.text, a);
  const acc = (a) => rgba(TH.accent, a);
  const hot = (a) => rgba(TH.hot, a);
  const BG = (a) => rgba(TH.bg, a);
  const TITLE = (px, italic = false) => TH.title(px, italic);
  const cardsMode = showPhotos ? template.cards : 'none';

  for (const s of stops) s.spots ||= [];
  const world = loadWorld(stops);
  const dots = landDots(world.lo.land);
  const graticules = new Map([15, 5, 1].map((s) => [s, geoGraticule().step([s, s])()]));
  if (cardsMode !== 'none') await pickCards(stops, library);
  else for (const s of stops) s.cards = [];

  // ── por parada: huella local (km) y niveles de zoom ───────────────────────────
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
    s.fp = { pts, half: Math.max(0.6, (ext[Math.floor(ext.length * 0.97)] || 0.6) * 1.15) };

    const prev = stops[s.index - 1], next = stops[s.index + 1];
    const near = Math.min(prev ? haversine(prev, s) : Infinity, next ? haversine(next, s) : Infinity);
    s.viewKm = clamp(Number.isFinite(near) ? near * 0.9 : 800, Math.max(stats.radiusKm * 2.5, 6), 1500);
    s.R = VIEW / Math.sin(s.viewKm / R_EARTH);
    for (const sp of s.spots) {
      sp.viewKm = clamp(sp.extentKm * 3.2, 0.7, Math.max(0.9, s.viewKm * 0.5));
      sp.R = VIEW / Math.sin(sp.viewKm / R_EARTH);
    }
  }

  // ── línea de tiempo: intro → (salto, estancia)* → cierre ─────────────────────
  // una estancia con localidades = vista general (ov) + un tramo (sd) por localidad
  const INTRO = 3.4, OUTRO = 7.5;
  const raw = [];
  stops.forEach((s, i) => {
    if (i > 0) {
      const km = s.kmFromPrev;
      raw.push({ type: 'hop', from: stops[i - 1], to: s, km, dur: 1.0 + 0.55 * Math.log10(1 + km / 50), interp: geoInterpolate([stops[i - 1].lon, stops[i - 1].lat], [s.lon, s.lat]) });
    }
    const n = s.spots.length;
    const ov = n ? 1.9 : s.revisit ? 1.9 : s.n < 12 ? 2.4 : 3.2;
    raw.push({ type: 'dwell', stop: s, ov, sd: 1.75, dur: ov + n * 1.75 });
  });
  const natural = raw.reduce((a, s) => a + s.dur, 0);
  const k = targetDuration
    ? clamp((targetDuration - INTRO - OUTRO) / natural, 0.4, 3)
    : Math.min(1, (maxDuration - INTRO - OUTRO) / natural);
  const segments = [{ type: 'intro', t0: 0, t1: INTRO }];
  let tt = INTRO;
  for (const s of raw) {
    const seg = { ...s, t0: tt, t1: tt + s.dur * k };
    if (s.type === 'dwell') {
      seg.ov = s.ov * k; seg.sd = s.sd * k;
      const n = s.stop.spots.length;
      seg.cardAt = s.stop.cards.map((_, i) => (n ? seg.ov + i * seg.sd + seg.sd * 0.42 : 0.3 + i * 0.28));
      s.stop.seg = seg;
    }
    segments.push(seg);
    tt += s.dur * k;
  }
  segments.push({ type: 'outro', t0: tt, t1: tt + OUTRO });
  const duration = tt + OUTRO;
  const hops = segments.filter((s) => s.type === 'hop');

  // cámara dentro de una estancia (incluye el paseo por localidades)
  function stopCam(seg, ts) {
    const s = seg.stop, sp = s.spots;
    if (!sp.length) return { lon: s.lon, lat: s.lat, R: s.R * (1 + 0.05 * clamp(ts / (seg.t1 - seg.t0))), spot: -1, v: 0 };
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

  const rng = mulberry32(1337);
  const stars = Array.from({ length: 260 }, () => ({ x: rng() * W, y: rng() * H, r: 0.4 + rng() * 1.3, a: 0.15 + rng() * 0.55, p: rng() * 6.28 }));

  const canvas = createCanvas(Math.round((W * scale) / 2) * 2, Math.round((H * scale) / 2) * 2);
  const ctx = canvas.getContext('2d');
  const projection = geoOrthographic().clipAngle(90).precision(0.3);
  const path = geoPath(projection, ctx);

  // ── helpers de dibujo ─────────────────────────────────────────────────────────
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
    if (seg.type === 'intro') {
      const s0 = stops[0], e = easeOut(u), z = easeInOut(clamp((u - 0.5) / 0.5));
      cam.lon = s0.lon - 150 * (1 - e);
      cam.lat = lerp(12, s0.lat, e);
      cam.R = Math.exp(lerp(Math.log(R_GLOBE), Math.log(s0.R), z));
    } else if (seg.type === 'dwell') {
      Object.assign(cam, stopCam(seg, cam.ts));
    } else if (seg.type === 'hop') {
      const e = easeInOut(u);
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
        g.addColorStop(0, rgba(TH.atmo, 0.34));
        g.addColorStop(0.35, rgba(TH.atmo, 0.1));
        g.addColorStop(1, rgba(TH.atmo, 0));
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
    ctx.beginPath(); path(detail.land);
    ctx.fillStyle = TH.land; ctx.fill();
    ctx.strokeStyle = TH.coast; ctx.lineWidth = 1.3; ctx.stroke();
    ctx.beginPath(); path(detail.borders);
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
      text(lbl, cam.cx + r * 0.7071 + 6, cam.cy - r * 0.7071 - 4, { font: MONO(14), color: ink(0.45), alpha: a });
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

  // ── cabecera: título, fecha corriendo e histograma de fotos por día ──────────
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
      const hh = bins[i] ? Math.max(2, Math.sqrt(bins[i] / binMax) * hMax) : 0;
      if (!hh) continue;
      ctx.fillStyle = i <= cur ? acc(1) : ink(0.2);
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
        if (nDays < 800) text(monthInitial(dt.getUTCMonth(), lang), x + 5, base + 24, { font: MONO(15), color: ink(0.45) });
      } else if (labelStep && (d - period.startDay) % labelStep === 0) {
        ctx.fillStyle = ink(0.3); ctx.fillRect(x, base + 1, 1, 6);
        text(String(dt.getUTCDate()), x + 4, base + 24, { font: MONO(15), color: ink(0.45) });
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
    text(L.footprint, x + 12, y + 24, { font: MONO(14, 500), color: ink(0.55), ls: 2 });
    ctx.fillStyle = ink(0.6); ctx.fillRect(x + 12, y + h - 16, g, 2);
    text(`${niceKm} km`, x + 12, y + h - 24, { font: MONO(13), color: ink(0.55) });
    ctx.restore();
  }

  function card(img, cx, cy, w, h, rot, s) {
    if (s <= 0 || !img) return;
    ctx.save();
    ctx.translate(cx, cy); ctx.rotate(rot); ctx.scale(s, s);
    ctx.fillStyle = TH.dark ? 'rgba(0,0,0,0.45)' : 'rgba(40,30,10,0.22)'; ctx.fillRect(-w / 2 + 6, -h / 2 + 10, w, h);
    ctx.fillStyle = TH.cardFrame; ctx.fillRect(-w / 2, -h / 2, w, h);
    // recorte al aspecto de la carta, un poco hacia arriba (donde suelen estar las caras)
    const iw = w - 12, ih = h - 12, ar = iw / ih, sar = img.width / img.height;
    const sw = sar > ar ? img.height * ar : img.width, sh = sar > ar ? img.height : img.width / ar;
    ctx.drawImage(img, (img.width - sw) / 2, (img.height - sh) * 0.4, sw, sh, -w / 2 + 6, -h / 2 + 6, iw, ih);
    ctx.restore();
  }

  function dwellPanel(s, alpha, ts, done, spot = -1) {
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
    text(fmtCoord(at, 4), W - M, 1128, { font: MONO(21), color: ink(0.55), align: 'right', ls: 1 });
    text(s.place.name || fmtCoord(s, 2), M - 4, 1236, { font: TITLE(116), maxW: W - 2 * M });
    const ctxName = s.place.city && s.place.city !== s.place.name ? s.place.city : s.place.country;
    const line = [ctxName, fmtRange(s.startMs, s.endMs, lang)].filter(Boolean).join('  ·  ').toUpperCase();
    text(line, M, 1288, { font: MONO(25, 500), color: ink(0.8), ls: 2, maxW: W - 2 * M });
    if (spot >= 0 && !done) {
      const sp = s.spots[spot];
      const meta = `${L.spot} ${spot + 1}/${s.spots.length}  ·  ${(sp.name || '').toUpperCase()}  ·  ${nf.format(sp.n)} ${L.photos}`;
      text(ellipsize(meta, MONO(19, 700), 1.5, W - 2 * M), M, 1326, { font: MONO(19, 700), color: hot(1), ls: 1.5 });
    } else {
      const shown = Math.round(s.n * reveal);
      let meta = `${nf.format(shown)} ${L.photos}  ·  ${s.days} ${s.days === 1 ? L.day : L.days}`;
      const extra = s.spots.length ? s.spots.map((x) => x.name).filter(Boolean) : s.moments;
      if (extra.length) meta += `  ·  ${extra.join(' / ').toUpperCase()}`;
      text(ellipsize(meta, MONO(19), 1.5, W - 2 * M), M, 1326, { font: MONO(19), color: ink(0.5), ls: 1.5 });
    }

    const by = 1352, bh = 230;
    const cards = cardsMode === 'none' ? [] : s.cards || [];
    const large = cardsMode === 'large' && cards.length > 0;
    const showFp = template.footprint !== 'none' || !cards.length;
    const wide = template.footprint === 'wide' || !cards.length;
    if (showFp && !large) footprint(s, M, by, wide ? W - 2 * M : 230, bh, reveal, done ? -1 : spot);
    if (wide && !large) { ctx.restore(); return; }
    // cartas: máximo 3 a la vista; con más localidades, las nuevas reemplazan a las viejas
    const cw = large ? 296 : 204, ch = large ? 300 : bh, gap = large ? 36 : 24;
    const x1 = large ? M : M + 230 + 36;
    let lastShown = -1;
    cards.forEach((_, i) => { if (done || ts >= seg.cardAt[i]) lastShown = i; });
    cards.forEach((img, i) => {
      if (i > lastShown || i <= lastShown - 3) return;
      const a = done ? 1 : clamp((ts - seg.cardAt[i]) / 0.4);
      const slot = i % 3;
      const rot = [-0.035, 0.02, -0.015][slot];
      card(img, x1 + cw / 2 + slot * (cw + gap), by + ch / 2 + [4, -6, 2][slot], cw, ch, rot, easeOutBack(a));
    });
    ctx.restore();
  }

  function hopPanel(seg, alpha, u) {
    if (alpha <= 0) return;
    ctx.save(); ctx.globalAlpha = alpha;
    text(L.transit, M, 1128, { font: MONO(23, 700), color: acc(1), ls: 3 });
    const [lon, lat] = seg.interp(easeInOut(u));
    text(fmtCoord({ lat, lon }, 4), W - M, 1128, { font: MONO(21), color: ink(0.55), align: 'right', ls: 1 });
    const km = seg.km * easeInOut(u);
    const w = text(seg.km < 20 ? km.toFixed(1) : nf.format(Math.round(km)), M - 4, 1236, { font: TITLE(116) });
    text('km', M + w + 14, 1236, { font: TITLE(64, true), color: ink(0.7) });
    const route = `${seg.from.place.name || '·'}  →  ${seg.to.place.name || '·'}`.toUpperCase();
    text(route, M, 1288, { font: MONO(25, 500), color: ink(0.8), ls: 2, maxW: W - 2 * M });
    ctx.restore();
  }

  function introPanel(t) {
    const a = Math.min(clamp(t / 0.6), 1 - clamp((t - (INTRO - 0.8)) / 0.6));
    if (a <= 0) return;
    ctx.save(); ctx.globalAlpha = a;
    ctx.translate(0, (1 - easeOut(clamp(t / 0.9))) * 30);
    text(period.title, M - 8, 1390, { font: TITLE(period.title.length <= 5 ? 300 : 190, true), maxW: W - 2 * M });
    text(period.subtitle, M, 1458, { font: MONO(27, 700), color: acc(1), ls: 5, maxW: W - 2 * M });
    const line = `${nf.format(stats.photos)} ${L.photos}  ·  ${nf.format(stats.geotagged)} ${L.coords}  ·  ${stats.stops} ${L.stops}`;
    text(line, M, 1506, { font: MONO(20), color: ink(0.55), ls: 1.5, alpha: clamp((t - 0.5) / 0.6), maxW: W - 2 * M });
    ctx.restore();
  }

  function outroPanel(ts) {
    const a = clamp((ts - 1.4) / 0.7);
    if (a <= 0) return;
    ctx.save(); ctx.globalAlpha = a; ctx.translate(0, 62);
    text(period.title, M - 6, 1118, { font: TITLE(150, true), maxW: 600 });
    text(period.subtitle, W - M, 1118, { font: MONO(19, 700), color: acc(1), ls: 3, align: 'right', maxW: 330 });
    ctx.fillStyle = ink(0.25); ctx.fillRect(M, 1150, W - 2 * M, 1);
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
      const x = M + col * 325, y = 1248 + row * 150;
      text(fmt(val * easeOut(clamp((ts - 1.8 - i * 0.16) / 1.3))), x - 2, y, { font: TITLE(84), alpha: ca, maxW: 300 });
      text(label, x, y + 36, { font: MONO(17, 500), color: ink(0.55), ls: 2, alpha: ca });
    });
    const fa = clamp((ts - 3.3) / 0.6);
    if (stats.farthestKm > 1) {
      text(`${L.far}  ·  ${(stats.farthestPlace || '').toUpperCase()}  ·  ${nf.format(Math.round(stats.farthestKm))} KM`, M, 1500, { font: MONO(19), color: ink(0.6), ls: 1.5, alpha: fa, maxW: W - 2 * M });
    }
    if (stats.busiestDay != null) {
      text(`${L.busiest}  ·  ${fmtDay(stats.busiestDay, lang, false).toUpperCase()}  ·  ${nf.format(stats.busiestCount)} ${L.photos}`, M, 1536, { font: MONO(19), color: ink(0.6), ls: 1.5, alpha: fa, maxW: W - 2 * M });
    }
    // la ruta, lugar por lugar
    const names = [];
    for (const s of stops) { const n = (s.place.name || '').toUpperCase(); if (n && names[names.length - 1] !== n) names.push(n); }
    const lines = [''];
    for (const [i, n] of names.entries()) {
      const piece = (i ? ' → ' : '') + n;
      if (measure(lines[lines.length - 1] + piece + ' →', MONO(16), 1.5) > W - 2 * M) { lines[lines.length - 1] += ' →'; lines.push(n); } else lines[lines.length - 1] += piece;
    }
    lines.slice(0, 3).forEach((ln, i) => text(ln + (i === 2 && lines.length > 3 ? ' …' : ''), M, 1590 + i * 26, { font: MONO(16), color: acc(0.8), ls: 1.5, alpha: clamp((ts - 3.8) / 0.6) }));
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
    const t = clamp(time, 0, duration - 1e-4);
    const cam = camera(t);
    const { seg, u, ts, dur } = cam;
    const proj = makeProj(cam);
    ctx.setTransform(canvas.width / W, 0, 0, canvas.height / H, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = BG(1); ctx.fillRect(0, 0, W, H);

    drawGlobe(cam, proj, t);
    rangeRings(cam);
    drawJourney(cam, proj, t);
    spotLabel(cam, proj);
    scrims(cam);

    // fecha "actual" del relato
    let curMs = period.startDay * DAYMS, hAlpha = 1;
    if (seg.type === 'intro') { hAlpha = clamp((ts - (INTRO - 0.7)) / 0.6); curMs = stops[0].startMs; }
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

    if (seg.type === 'intro') introPanel(ts);
    else if (seg.type === 'dwell') dwellPanel(seg.stop, clamp(ts / 0.35), ts, false, cam.spot);
    else if (seg.type === 'hop') {
      dwellPanel(seg.from, 1 - clamp(ts / 0.25), 0, true);
      hopPanel(seg, Math.min(clamp((ts - 0.22) / 0.3), clamp((dur - ts) / 0.22)), u);
    } else {
      dwellPanel(last, 1 - clamp(ts / 0.4), 0, true);
      outroPanel(ts);
      creditMark(ts);
    }
    text(L.sig, W / 2, 1846, { font: MONO(14), color: ink(0.28), align: 'center', ls: 3 });
  }

  return { canvas, draw, duration, segments, W: canvas.width, H: canvas.height };
}
