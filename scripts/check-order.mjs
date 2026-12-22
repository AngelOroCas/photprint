// Comprueba que draw(t) no depende de los cuadros dibujados antes: dibuja una muestra de cuadros
// en orden en una escena y en orden inverso en otra, y compara. El render en paralelo (--jobs) lo necesita.
// Uso: node scripts/check-order.mjs [cada cuántos cuadros, 5]   (sale con código 1 si alguno difiere)
import { createScene } from '../src/scene.mjs';
import { makeDemo, DEMO_RENAME, DEMO_HOME } from '../src/demo.mjs';
import { buildJourney } from '../src/stops.mjs';
import { resolvePeriod } from '../src/period.mjs';
import { resolveTheme, resolveTemplate } from '../src/themes.mjs';
import crypto from 'node:crypto';

const step = Number(process.argv[2]) || 5, fps = 30;
async function make() {
  const period = resolvePeriod({ year: '2025' }, 'es');
  const { photos, library } = makeDemo(period);
  const journey = buildJourney(photos, { home: DEMO_HOME, rename: DEMO_RENAME });
  return createScene({ journey, period, library, theme: resolveTheme('noche'), template: resolveTemplate('clasico'), scale: 0.3 });
}
const hash = (scene, f) => { scene.draw(f / fps); return crypto.createHash('md5').update(scene.canvas.data()).digest('hex'); };

const forward = await make(), backward = await make();
const frames = [];
for (let f = 0; f < Math.round(forward.duration * fps); f += step) frames.push(f);
const expected = new Map(frames.map((f) => [f, hash(forward, f)]));
const differ = frames.toReversed().filter((f) => hash(backward, f) !== expected.get(f)).reverse();
if (differ.length) {
  console.error(`✗ ${differ.length} de ${frames.length} cuadros cambian según el orden: ${differ.slice(0, 20).join(', ')}${differ.length > 20 ? '…' : ''}`);
  process.exit(1);
}
console.log(`✓ ${frames.length} cuadros iguales en orden y en orden inverso`);
