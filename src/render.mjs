// Codifica la escena cuadro a cuadro con ffmpeg (H.264, yuv420p, faststart: lo que Instagram espera).
import fs from 'node:fs';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { Worker } from 'node:worker_threads';

// Hilos de render por defecto: deja dos núcleos para ffmpeg y el sistema. Cada hilo carga su copia
// de la escena (mapa y fotos), así que el tope también acota la memoria.
export function defaultJobs() {
  return Math.max(1, Math.min(6, os.availableParallelism() - 2));
}

async function openEncoder({ out, fps, W, H }) {
  const { default: ffmpegPath } = await import('ffmpeg-static');
  // se escribe a un temporal: si algo falla no queda un .mp4 a medias con el nombre final
  const part = `${out}.part`;
  const ff = spawn(ffmpegPath, [
    '-y', '-loglevel', 'error',
    '-f', 'rawvideo', '-pix_fmt', 'rgba', '-video_size', `${W}x${H}`, '-framerate', String(fps), '-i', 'pipe:0',
    // sin esto swscale convierte con la matriz BT.601 y el archivo, etiquetado BT.709, se ve con otro color
    '-vf', 'scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '16', '-pix_fmt', 'yuv420p', '-profile:v', 'high',
    // un cuadro clave cada 2 s: el video se puede recortar y adelantar sin saltos
    '-g', String(Math.round(fps * 2)),
    '-color_range', 'tv', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
    '-movflags', '+faststart', '-an', '-f', 'mp4', part,
  ], { stdio: ['pipe', 'inherit', 'inherit'] });

  const enc = { failure: null };
  enc.done = new Promise((res) => {
    ff.on('close', (code) => { if (code !== 0) enc.failure ||= new Error(`ffmpeg terminó con código ${code}`); res(); });
    ff.on('error', (e) => { enc.failure ||= e; res(); });
  });
  // si ffmpeg muere, el error útil es su código de salida, no el EPIPE de la tubería
  ff.stdin.on('error', () => {});
  // escribe un cuadro y espera si ffmpeg va atrasado
  enc.write = async (pixels) => {
    if (!ff.stdin.write(pixels)) await Promise.race([new Promise((r) => ff.stdin.once('drain', r)), enc.done]);
  };
  enc.finish = async (error) => {
    if (error) { enc.failure ||= error; ff.kill(); } else ff.stdin.end();
    await enc.done;
    if (enc.failure) {
      fs.rmSync(part, { force: true });
      throw enc.failure;
    }
    fs.renameSync(part, out);
  };
  return enc;
}

export async function encodeVideo(scene, { out, fps = 30, onFrame = () => {} }) {
  const { canvas, duration, W, H } = scene;
  const enc = await openEncoder({ out, fps, W, H });
  const total = Math.round(duration * fps);
  let poster = null;
  for (let f = 0; f < total && !enc.failure; f++) {
    scene.draw(f / fps);
    await enc.write(canvas.data());
    onFrame(f + 1, total);
  }
  // el póster es el cierre con los datos, no la pantalla de créditos que va después
  if (!enc.failure) { scene.draw(scene.posterTime ?? duration); poster = canvas.toBuffer('image/png'); }
  await enc.finish();
  return { frames: total, poster, duration, W, H };
}

// Igual que encodeVideo, pero los cuadros se dibujan en `jobs` hilos y se entregan a ffmpeg en orden.
// `spec` describe la escena con datos clonables (ver src/render-worker.mjs); el video que sale es
// el mismo que con un solo hilo. `onReady` recibe los datos de la escena (duración, portada, fotos por parada)
// en cuanto el primer hilo la tiene armada.
export async function encodeVideoParallel(spec, { out, fps = 30, jobs = defaultJobs(), onFrame = () => {}, onReady = () => {} }) {
  const workers = [];
  let fail;
  const failed = new Promise((_, rej) => { fail = rej; });
  failed.catch(() => {});
  let closing = false;
  const stop = () => { closing = true; return Promise.all(workers.map((w) => w.terminate())); };

  try {
    const ready = [];
    for (let i = 0; i < jobs; i++) {
      const w = new Worker(new URL('./render-worker.mjs', import.meta.url), { workerData: { spec, fps } });
      w.on('error', fail);
      w.on('exit', (code) => { if (!closing) fail(new Error(`un hilo de render terminó antes de tiempo (código ${code})`)); });
      workers.push(w);
      ready.push(new Promise((res) => w.once('message', res)));
    }
    const [info] = await Promise.race([Promise.all(ready), failed]);
    const { duration, W, H } = info;
    onReady(info);
    const total = Math.round(duration * fps);
    const enc = await openEncoder({ out, fps, W, H });

    // cuadros dibujados que esperan su turno; la ventana acota la memoria (cada cuadro son W×H×4 bytes)
    const pending = new Map();
    const window = jobs * 3;
    const idle = [...workers];
    let next = 0, written = 0, poster = null, writing = false, finish, gotPoster;
    const finished = new Promise((res) => { finish = res; });
    const posterDone = new Promise((res) => { gotPoster = res; });

    const dispatch = () => {
      while (idle.length && next < total && next - written < window) {
        idle.pop().postMessage({ frame: next });
        next++;
      }
    };
    const flush = async () => {
      if (writing) return;
      writing = true;
      while (pending.has(written) && !enc.failure) {
        const pixels = pending.get(written);
        pending.delete(written);
        await enc.write(pixels);
        written++;
        onFrame(written, total);
        dispatch();
      }
      writing = false;
      if (written === total || enc.failure) finish();
    };
    for (const w of workers) {
      w.on('message', ({ frame, pixels, png }) => {
        if (png) { poster = Buffer.from(png); gotPoster(); return; }
        pending.set(frame, new Uint8Array(pixels));
        idle.push(w);
        dispatch();
        flush();
      });
    }
    dispatch();
    if (!total) finish();
    try {
      await Promise.race([finished, failed, enc.done]);
    } catch (e) {
      await stop();
      await enc.finish(e);
    }
    // el póster es el cierre con los datos, no la pantalla de créditos que va después
    if (!enc.failure) {
      workers[0].postMessage({ posterAt: info.posterTime ?? duration });
      await Promise.race([posterDone, failed]);
    }
    await stop();
    await enc.finish();
    return { frames: total, poster, duration, W, H };
  } finally {
    await stop();
  }
}
