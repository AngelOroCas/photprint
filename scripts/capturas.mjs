// Regenera las imágenes del README (docs/) con la biblioteca sintética de --demo.
// Córrelo cada vez que cambie algo que se ve en el video, para que la página no enseñe una versión vieja.
// Uso: node scripts/capturas.mjs
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import ffmpegPath from 'ffmpeg-static';
import { createScene } from '../src/scene.mjs';
import { makeDemo, DEMO_RENAME, DEMO_HOME } from '../src/demo.mjs';
import { buildJourney } from '../src/stops.mjs';
import { resolvePeriod } from '../src/period.mjs';
import { THEMES, resolveTheme, resolveTemplate } from '../src/themes.mjs';

const DOCS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs');
const CREDIT = 'github.com/AngelOroCas/photprint';
// el año fijo: las capturas no cambian solo porque cambió el calendario
const period = resolvePeriod({ year: '2026' }, 'es');

async function scene(theme, scale) {
  const { photos, library } = makeDemo(period);
  const journey = buildJourney(photos, { home: DEMO_HOME, rename: DEMO_RENAME, lang: 'es' });
  for (const s of journey.stops) s.spots = [];
  return createScene({
    journey, period, library, theme: resolveTheme(theme), template: resolveTemplate('clasico'),
    flow: true, credit: CREDIT, scale,
  });
}
const of = (sc, type) => sc.segments.filter((s) => s.type === type);
const at = (seg, f) => seg.t0 + (seg.t1 - seg.t0) * f;

// varios cuadros lado a lado sobre un fondo oscuro
async function strip(file, frames) {
  const gap = 14, w = Math.floor((2244 - gap * (frames.length + 1)) / frames.length), h = Math.round(w * 16 / 9);
  const cv = createCanvas(gap + frames.length * (w + gap), h + 2 * gap), cx = cv.getContext('2d');
  cx.fillStyle = '#0b0c10'; cx.fillRect(0, 0, cv.width, cv.height);
  for (const [i, png] of frames.entries()) cx.drawImage(await loadImage(png), gap + i * (w + gap), gap, w, h);
  fs.writeFileSync(path.join(DOCS, file), cv.toBuffer('image/jpeg', 88));
  console.log(`  ${file}  ${cv.width}×${cv.height}`);
}
const shot = (sc, t) => { sc.draw(t); return sc.canvas.toBuffer('image/png'); };

// 1. recorrido.jpg: seis momentos del video, tema carbon
{
  const sc = await scene('carbon', 0.5);
  await strip('recorrido.jpg', [
    shot(sc, at(of(sc, 'cover')[0], 0.8)),
    shot(sc, at(of(sc, 'stat')[1], 0.8)),
    shot(sc, at(of(sc, 'hop')[0], 0.5)),
    shot(sc, at(of(sc, 'dwell')[2], 0.8)),
    shot(sc, of(sc, 'outro')[0].t1 - 0.05),
    shot(sc, sc.duration - 0.05),
  ]);
}

// 2. temas.jpg: la misma parada en cada tema, en el orden en que el README los nombra
{
  const order = ['noche', 'papel', 'carbon', 'terminal', 'atardecer'];
  const missing = Object.keys(THEMES).filter((t) => !order.includes(t));
  if (missing.length) throw new Error(`Hay temas sin captura: ${missing.join(', ')}. Añádelos aquí y al pie de la imagen en el README.`);
  const frames = [];
  for (const t of order) { const sc = await scene(t, 0.5); frames.push(shot(sc, at(of(sc, 'dwell')[2], 0.8))); }
  await strip('temas.jpg', frames);
}

// 3. demo.gif: del título del primer viaje al salto que sale del país
{
  const sc = await scene('carbon', 0.25);
  const t0 = of(sc, 'intro')[0].t0, t1 = at(of(sc, 'hop')[2], 0.6), fps = 8, speed = 1.5;
  const n = Math.round((t1 - t0) / speed * fps), raw = [];
  for (let i = 0; i < n; i++) { sc.draw(t0 + (i / fps) * speed); raw.push(Buffer.from(sc.canvas.data())); }
  const out = path.join(DOCS, 'demo.gif');
  const r = spawnSync(ffmpegPath, [
    '-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-video_size', `${sc.W}x${sc.H}`, '-framerate', String(fps), '-i', 'pipe:0',
    '-vf', 'split[a][b];[a]palettegen=max_colors=96:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle', out,
  ], { input: Buffer.concat(raw), stdio: ['pipe', 'inherit', 'inherit'], maxBuffer: 2 ** 31 - 1 });
  if (r.status !== 0) throw new Error(`ffmpeg terminó con código ${r.status}`);
  console.log(`  demo.gif  ${sc.W}×${sc.H}, ${n} cuadros, ${(fs.statSync(out).size / 1e6).toFixed(1)} MB`);
}
