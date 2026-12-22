// Mide ms por cuadro de cada tipo de escena con la biblioteca de --demo.
// Con un argumento cualquiera imprime además un hash por escena: si no cambia entre dos commits, el dibujo es idéntico.
// Uso: node scripts/bench.mjs [hash]
import { createScene } from '../src/scene.mjs';
import { makeDemo, DEMO_RENAME, DEMO_HOME } from '../src/demo.mjs';
import { buildJourney } from '../src/stops.mjs';
import { resolvePeriod } from '../src/period.mjs';
import { resolveTheme, resolveTemplate } from '../src/themes.mjs';
import crypto from 'node:crypto';
const period = resolvePeriod({ year: '2025' }, 'es');
const { photos, library } = makeDemo(period);
const journey = buildJourney(photos, { home: DEMO_HOME, rename: DEMO_RENAME, detail: 1, period });
const scene = await createScene({ journey, period, library, theme: resolveTheme('noche'), template: resolveTemplate('clasico'), scale: 0.5 });
const out = {};
for (const seg of scene.segments) {
  const n = 6; const t0 = performance.now(); const h = crypto.createHash('md5');
  for (let i = 0; i < n; i++) { scene.draw(seg.t0 + (seg.t1 - seg.t0) * (i + 0.5) / n); h.update(scene.canvas.data()); }
  const ms = (performance.now() - t0) / n;
  (out[seg.type] ||= []).push(Math.round(ms));
  if (process.argv[2]) console.log(seg.type, h.digest('hex'));
}
console.error(JSON.stringify(out));
