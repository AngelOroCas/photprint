// Hilo de render: arma su propia copia de la escena y dibuja los cuadros que le pide src/render.mjs.
// draw(t) es determinista, así que el cuadro no depende de qué hilo lo dibuje ni en qué orden.
import { parentPort, workerData } from 'node:worker_threads';
import { createScene } from './scene.mjs';
import { resolveTheme, resolveTemplate } from './themes.mjs';

const { spec, fps } = workerData;
const scene = await createScene({
  ...spec.options,
  theme: resolveTheme(spec.theme, spec.themes),
  template: resolveTemplate(spec.template, spec.templates),
});
const { canvas } = scene;

parentPort.on('message', ({ frame, poster }) => {
  scene.draw(frame / fps);
  // copia a un ArrayBuffer propio para transferirlo al hilo principal sin otra copia
  const pixels = new Uint8Array(canvas.data()).buffer;
  const png = poster ? new Uint8Array(canvas.toBuffer('image/png')).buffer : null;
  parentPort.postMessage({ frame, pixels, png }, png ? [pixels, png] : [pixels]);
});
parentPort.postMessage({ ready: true, duration: scene.duration, W: scene.W, H: scene.H });
