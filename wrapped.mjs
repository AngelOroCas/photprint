#!/usr/bin/env node
// photprint: tu año en coordenadas.
// Lee la metadata de tu biblioteca de Fotos y genera un video vertical (1080×1920) listo para Instagram.
import { parseArgs } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractPhotos, findHome, loadPlaceInfos, tagFaces, defaultLibrary } from './src/extract.mjs';
import { buildJourney, buildSpots } from './src/stops.mjs';
import { THEMES, TEMPLATES, resolveTheme, resolveTemplate } from './src/themes.mjs';
import { haversine } from './src/geo.mjs';
import { resolvePeriod, fmtRange, fmtDay } from './src/period.mjs';
import { fmtCoord } from './src/geo.mjs';
import { encodeVideo, encodeVideoParallel, defaultJobs } from './src/render.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CREDIT = 'github.com/AngelOroCas/photprint';

const HELP = `
photprint: tu año en coordenadas

  node wrapped.mjs [periodo] [opciones]

Periodo (elige uno; por defecto el año en curso)
  --year 2025               año completo
  --month 2025-07           un mes
  --week 2025-W30           una semana ISO
  --from 2025-07-01 --to 2025-07-15   rango libre

Enfoque
  --city "lisboa"           solo una ciudad: el video baja a escala de barrios
  --detail 1|2|3            nivel de detalle dentro de cada parada (1)
                              1 = solo paradas · 2 = zoom a 3 localidades · 3 = hasta 5, también en regresos

Paradas
  --radius <km>             radio para agrupar fotos en un "lugar" (auto según el periodo)
  --min-photos <n>          fotos mínimas para contar una parada (3)
  --max-stops <n>           tope de paradas con radio automático (24)

Estilo
  --theme <nombre>          noche (por defecto) · papel · terminal · atardecer · carbon
  --template <nombre>       clasico (huella + fotos) · postal (fotos grandes) · datos (sin fotos)

Video
  --pace <ritmo>            viaje · rapido · normal (por defecto) · lento. "viaje" fluye: paradas breves donde hubo poco, cámara siempre en movimiento
  --duration <seg>          duración total objetivo (auto)
  --fps <n>                 cuadros por segundo (30)
  --scale <f>               escala de render, 0.5 = borrador rápido (1)
  --jobs <n>                hilos de render en paralelo (auto según tus núcleos; 1 = sin paralelismo)
  --no-photos               no mostrar fotos, solo datos
  --no-wrapped              sin el arranque de fotos y datos: el video empieza directo en el recorrido
  --me <nombre>             tu nombre en Fotos → Personas: si una foto tiene gente, solo se usa si sales tú
  --title <txt>             título grande (por defecto el periodo)
  --credit <txt>            marca de agua del cierre (por defecto el repo del proyecto; "" la quita)
  --lang es|en              idioma de los textos (es)
  --out <dir>               carpeta de salida (./out)

Otros
  --library <ruta>          biblioteca .photoslibrary (la de ~/Pictures)
  --dry                     solo analiza e imprime las paradas
  --stills                  exporta un PNG por escena en vez del video
  --frame <seg>             exporta un solo cuadro en ese segundo
  --demo                    usa una biblioteca sintética en vez de la tuya (para probar temas; funciona en cualquier sistema)
`;

const { values: args } = parseArgs({
  options: {
    year: { type: 'string' }, month: { type: 'string' }, week: { type: 'string' },
    from: { type: 'string' }, to: { type: 'string' },
    city: { type: 'string' }, detail: { type: 'string' }, theme: { type: 'string' }, credit: { type: 'string' }, pace: { type: 'string' }, template: { type: 'string' },
    radius: { type: 'string' }, 'min-photos': { type: 'string' }, 'max-stops': { type: 'string' },
    duration: { type: 'string' }, fps: { type: 'string' }, scale: { type: 'string' }, jobs: { type: 'string' },
    'no-photos': { type: 'boolean' }, 'no-wrapped': { type: 'boolean' }, demo: { type: 'boolean' }, me: { type: 'string' }, title: { type: 'string' }, lang: { type: 'string' },
    out: { type: 'string' }, library: { type: 'string' },
    dry: { type: 'boolean' }, stills: { type: 'boolean' }, frame: { type: 'string' },
    help: { type: 'boolean', short: 'h' },
  },
});
if (args.help) { console.log(HELP); process.exit(0); }

// configuración opcional: photprint.config.json  (ver photprint.config.example.json)
let config = {};
const cfgPath = path.join(ROOT, 'photprint.config.json');
if (fs.existsSync(cfgPath)) config = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));

const lang = args.lang || config.lang || 'es';
let library = args.library || config.library || defaultLibrary();
const outDir = path.resolve(args.out || config.out || path.join(ROOT, 'out'));
const num = (v) => (v == null ? undefined : Number(v));
const clamp3 = (d) => Math.min(3, Math.max(1, Math.round(d) || 1));
const nf = new Intl.NumberFormat(lang === 'es' ? 'es-MX' : 'en-US');
const dim = (s) => `\x1b[2m${s}\x1b[0m`;
const amber = (s) => `\x1b[38;5;215m${s}\x1b[0m`;

try {
  await main();
} catch (e) {
  console.error(`\n✗ ${e.message}`);
  process.exit(1);
}

async function main() {
  const period = resolvePeriod(args, lang);
  if (args.title) period.title = args.title;

  console.log(amber(`\n◐ photprint`) + dim(`  ${period.title} · ${fmtDay(period.startDay, lang)} → ${fmtDay(period.endDay, lang)}`));
  let photos;
  if (args.demo) {
    const { makeDemo, DEMO_RENAME } = await import('./src/demo.mjs');
    ({ photos, library } = makeDemo(period));
    config = { rename: DEMO_RENAME };
  } else photos = extractPhotos(library, period);
  if (!photos.length) throw new Error('No hay fotos en ese periodo.');
  const me = args.demo ? null : args.me || config.me;
  if (me) {
    const f = tagFaces(library, photos, me);
    console.log(dim(`  fotos del video: con gente solo si sale ${f.name} (${nf.format(f.withMe)} fotos contigo · ${nf.format(f.blocked)} descartadas)`));
  }
  const detail = clamp3(num(args.detail) ?? config.detail ?? 1);
  const theme = resolveTheme(args.theme || config.theme || 'noche', config.themes);
  const template = resolveTemplate(args.template || config.template || 'clasico', config.templates);
  const lookup = args.demo ? null : (uuids) => loadPlaceInfos(library, uuids);
  const home = args.demo ? (await import('./src/demo.mjs')).DEMO_HOME : config.home || findHome(library, period.endDay);
  const journeyOpts = {
    minPhotos: num(args['min-photos']) ?? config.minPhotos,
    maxStops: num(args['max-stops']) ?? config.maxStops,
    rename: config.rename, home, lookup, lang,
  };

  // --city: primero se ubican las ciudades del periodo, luego se queda solo con las fotos de una
  let slug = (args.demo ? 'demo_' : '') + period.slug;
  if (args.city) {
    const norm = (x) => (x || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    const coarse = buildJourney(photos, { ...journeyOpts, radiusKm: 60, lookup: null });
    const want = norm(args.city);
    const hit = coarse.places.find((p) => norm(p.name) === want || norm(p.rawName) === want)
      || coarse.places.find((p) => norm(p.name).includes(want) || norm(p.rawName).includes(want));
    if (!hit) {
      throw new Error(`No encontré "${args.city}" en ese periodo. Ciudades disponibles: ${coarse.places.map((p) => p.name).join(', ')}`);
    }
    photos = photos.filter((p) => p.geo && haversine(p, hit) < 60);
    period.startDay = Math.min(...photos.map((p) => p.day));
    period.endDay = Math.max(...photos.map((p) => p.day));
    if (!args.title) period.title = hit.name;
    period.subtitle = `${fmtDay(period.startDay, lang, false)} – ${fmtDay(period.endDay, lang)}`.toUpperCase();
    slug += `_${norm(hit.name).replace(/[^a-z0-9]+/g, '-')}`;
    console.log(dim(`  solo ${hit.name}: ${nf.format(photos.length)} fotos, ${fmtDay(period.startDay, lang)} → ${fmtDay(period.endDay, lang)}`));
  }

  const journey = buildJourney(photos, { ...journeyOpts, radiusKm: num(args.radius) ?? config.radius });

  // reglas por parada (config "stopRules"): afinan qué fotos se eligen en una parada concreta
  // { "place": "Lisboa", "on": "2025-07-04", "avoidPairs": true, "preferGroups": true, "preferSolo": false }
  for (const rule of config.stopRules || []) {
    if (!me) throw new Error('"stopRules" necesita que definas "me" (tu nombre en Fotos → Personas).');
    const norm = (x) => (x || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    const day = rule.on ? Math.floor(Date.parse(`${rule.on}T00:00:00Z`) / 864e5) : null;
    const hits = journey.stops.filter((s) =>
      (!rule.place || norm(s.place.name) === norm(rule.place)) &&
      (day == null || (Math.floor(s.startMs / 864e5) <= day && day <= Math.floor(s.endMs / 864e5))));
    for (const s of hits) {
      if (rule.preferGroups || rule.preferSolo) s.cardsByPreference = true;
      let pairs = 0, groups = 0;
      for (const p of s.photos) {
        const n = p.faces || 0;
        if (rule.avoidPairs && n === 2) { p.skipCard = true; pairs++; }
        if (rule.avoidPortraits && p.me) p.skipCard = true;
        if (rule.preferGroups && n >= 3 && p.me) { p.cardBoost = 3; groups++; }
        if (rule.preferSolo && n === 1 && p.me) p.cardBoost = 3;
      }
      console.log(dim(`  regla en ${s.place.name} (${fmtRange(s.startMs, s.endMs, lang)}): ${pairs} fotos en pareja descartadas · ${groups} grupales con preferencia`));
    }
    if (!hits.length) console.log(dim(`  regla sin coincidencias: ${JSON.stringify(rule)}`));
  }

  // --detail: localidades dentro de cada parada
  for (const s of journey.stops) {
    s.spots = [];
    if (detail < 2) continue;
    if (detail === 2 && (s.revisit || s.n < 30)) continue;
    if (s.n < 20) continue;
    s.spots = buildSpots(s, { max: detail === 2 ? 3 : s.revisit ? 3 : 5, lookup, rename: config.rename });
  }
  const { stops, stats } = journey;

  console.log(dim(`  ${nf.format(stats.photos)} fotos · ${nf.format(stats.geotagged)} con GPS · radio ${stats.radiusKm.toFixed(1)} km\n`));
  for (const s of stops) {
    const hop = s.kmFromPrev ? dim(`↓ ${nf.format(Math.round(s.kmFromPrev))} km`) : '';
    if (hop) console.log(`     ${hop}`);
    console.log(
      `  ${String(s.index + 1).padStart(2, '0')} ${amber((s.place.name || '¿?').slice(0, 22).padEnd(22))} ` +
        `${(s.place.countryCode || '--')}  ${fmtRange(s.startMs, s.endMs, lang).padEnd(16)} ` +
        `${String(s.n).padStart(5)} fotos  ${dim(fmtCoord(s, 2))}` +
        (s.moments.length ? dim(`  ${s.moments.join(' · ')}`) : '')
    );
    for (const sp of s.spots) console.log(dim(`        ▸ ${(sp.name || fmtCoord(sp, 3)).padEnd(36)} ${String(sp.n).padStart(5)} fotos  ~${sp.extentKm.toFixed(1)} km`));
  }
  console.log(
    `\n  ${amber(nf.format(Math.round(stats.totalKm)) + ' km')} · ${stats.countries} países · ${stats.places} lugares · ` +
      `${stats.awayDays} días fuera de casa${journey.home ? ` (${journey.home.name})` : ''} · más lejos: ${stats.farthestPlace} (${nf.format(Math.round(stats.farthestKm))} km)\n`
  );

  fs.mkdirSync(outDir, { recursive: true });
  if (detail > 1) slug += `_d${detail}`;
  if ((args.theme || config.theme || 'noche') !== 'noche') slug += `_${args.theme || config.theme}`;
  if ((args.template || config.template || 'clasico') !== 'clasico') slug += `_${args.template || config.template}`;
  const PACES = { viaje: 1, rapido: 0.65, normal: 1, lento: 1.35 };
  const paceName = args.pace || config.pace || 'normal';
  if (!(paceName in PACES)) throw new Error(`Ritmo "${paceName}" no existe. Disponibles: ${Object.keys(PACES).join(', ')}`);
  if (paceName !== 'normal') slug += `_${paceName}`;
  const base = path.join(outDir, `wrapped_${slug}`);
  fs.writeFileSync(
    `${base}.json`,
    JSON.stringify(
      {
        period, stats,
        stops: stops.map((s) => ({
          n: s.index + 1, place: s.place.name, country: s.place.country,
          lat: +s.lat.toFixed(5), lon: +s.lon.toFixed(5),
          from: new Date(s.startMs).toISOString().slice(0, 16),
          to: new Date(s.endMs).toISOString().slice(0, 16),
          photos: s.n, days: s.days, kmFromPrev: s.kmFromPrev ? Math.round(s.kmFromPrev) : 0,
          revisit: s.revisit, moments: s.moments,
          spots: s.spots.map((sp) => ({ name: sp.name, lat: +sp.lat.toFixed(5), lon: +sp.lon.toFixed(5), photos: sp.n })),
        })),
      },
      null, 2
    )
  );
  if (args.dry) { console.log(dim(`  datos → ${base}.json\n`)); return; }

  const { createScene } = await import('./src/scene.mjs');
  const scale = num(args.scale) ?? 1;
  const fps = num(args.fps) ?? 30;
  const jobs = num(args.jobs) ?? config.jobs ?? defaultJobs();
  if (!Number.isInteger(jobs) || jobs < 1) throw new Error('--jobs espera un entero mayor o igual a 1');
  const sceneOptions = {
    journey, period, lang, library,
    showPhotos: !args['no-photos'],
    wrapped: !(args['no-wrapped'] || config.wrapped === false),
    maxDuration: [80, 105, 150][detail - 1],
    pace: PACES[paceName], flow: paceName === 'viaje',
    coverExclude: config.coverExclude || [], cardExclude: config.cardExclude || [], cardSwap: config.cardSwap || {},
    credit: args.credit ?? config.credit ?? DEFAULT_CREDIT,
    duration: num(args.duration) ?? config.duration,
    scale,
  };
  const out = `${base}.mp4`;
  const started = Date.now();
  const onFrame = (f, total) => {
    if (f % 15 !== 1 && f !== total) return;
    const pct = f / total;
    const bar = '█'.repeat(Math.round(pct * 28)).padEnd(28, '░');
    process.stdout.write(`\r  ${amber(bar)} ${String(Math.round(pct * 100)).padStart(3)}%  ${f}/${total} cuadros`);
  };
  const report = ({ poster, duration, W, H }, how) => {
    fs.writeFileSync(`${base}_poster.png`, poster);
    const secs = ((Date.now() - started) / 1000).toFixed(0);
    console.log(`\n\n  ✓ video  → ${out}  ${dim(`(${duration.toFixed(1)} s, ${W}×${H}, ${fps} fps, render en ${secs} s${how})`)}`);
    console.log(`  ✓ póster → ${base}_poster.png\n`);
  };

  const writePicks = ({ cover, cards }) => {
    // el mosaico de portada, foto por foto: sirve para vetar alguna con "coverExclude" en la configuración
    fs.writeFileSync(`${base}_cover.json`, JSON.stringify(cover.map((uuid, i) => ({ fila: Math.floor(i / 3), columna: i % 3, uuid })), null, 2));
    // y las fotos de cada parada, para "cardExclude" y "cardSwap"
    fs.writeFileSync(`${base}_cards.json`, JSON.stringify(cards, null, 2));
  };

  // Video con varios hilos: cada hilo arma su copia de la escena, así que aquí no se construye.
  if (args.frame == null && !args.stills && jobs > 1) {
    const spec = {
      options: sceneOptions,
      theme: args.theme || config.theme || 'noche', themes: config.themes,
      template: args.template || config.template || 'clasico', templates: config.templates,
    };
    report(await encodeVideoParallel(spec, { out, fps, jobs, onFrame, onReady: writePicks }), `, ${jobs} hilos`);
    return;
  }

  const scene = await createScene({ ...sceneOptions, theme, template });
  writePicks(scene);
  const { canvas, duration, W, H } = scene;

  if (args.frame != null) {
    const t = Number(args.frame);
    scene.draw(t);
    const f = `${base}_t${t.toFixed(1)}.png`;
    fs.writeFileSync(f, canvas.toBuffer('image/png'));
    console.log(`  cuadro → ${f}\n`);
    return;
  }
  if (args.stills) {
    const dir = `${base}_stills`;
    fs.mkdirSync(dir, { recursive: true });
    let count = 0;
    const shot = (t, name) => { scene.draw(t); fs.writeFileSync(path.join(dir, name), canvas.toBuffer('image/png')); count++; };
    scene.segments.forEach((sg, i) => {
      const id = String(i).padStart(2, '0');
      const nSpots = sg.type === 'dwell' ? sg.stop.spots.length : 0;
      if (nSpots) {
        shot(sg.t0 + sg.ov * 0.85, `${id}_dwell.png`);
        for (let j = 0; j < nSpots; j++) shot(sg.t0 + sg.ov + (j + 0.85) * sg.sd, `${id}_dwell_spot${j + 1}.png`);
      } else {
        shot(sg.type === 'outro' ? sg.t1 - 0.05 : sg.t0 + (sg.t1 - sg.t0) * (sg.type === 'hop' ? 0.5 : 0.8), `${id}_${sg.type}.png`);
      }
    });
    if (scene.posterTime < duration - 0.1) shot(duration - 0.05, 'zz_creditos.png');
    console.log(`  ${count} cuadros → ${dir}\n`);
    return;
  }

  report(await encodeVideo(scene, { out, fps, onFrame }), '');
}
