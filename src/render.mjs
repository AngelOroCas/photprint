// Codifica la escena cuadro a cuadro con ffmpeg (H.264, yuv420p, faststart: lo que Instagram espera).
import fs from 'node:fs';
import { spawn } from 'node:child_process';

export async function encodeVideo(scene, { out, fps = 30, onFrame = () => {} }) {
  const { default: ffmpegPath } = await import('ffmpeg-static');
  const { canvas, duration, W, H } = scene;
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

  let failure = null;
  const done = new Promise((res) => {
    ff.on('close', (code) => { if (code !== 0) failure ||= new Error(`ffmpeg terminó con código ${code}`); res(); });
    ff.on('error', (e) => { failure ||= e; res(); });
  });
  // si ffmpeg muere, el error útil es su código de salida, no el EPIPE de la tubería
  ff.stdin.on('error', () => {});

  const total = Math.round(duration * fps);
  let poster = null;
  for (let f = 0; f < total && !failure; f++) {
    scene.draw(f / fps);
    if (!ff.stdin.write(canvas.data())) await Promise.race([new Promise((r) => ff.stdin.once('drain', r)), done]);
    onFrame(f + 1, total);
  }
  // el póster es el cierre con los datos, no la pantalla de créditos que va después
  if (!failure) { scene.draw(scene.posterTime ?? duration); poster = canvas.toBuffer('image/png'); }
  ff.stdin.end();
  await done;
  if (failure) {
    fs.rmSync(part, { force: true });
    throw failure;
  }
  fs.renameSync(part, out);
  return { frames: total, poster };
}
