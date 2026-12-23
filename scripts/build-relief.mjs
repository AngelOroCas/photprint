// Genera data/relief.png (elevación mundial a 0.1°) a partir de ETOPO de NOAA, de dominio público.
// Solo hace falta volver a correrlo para cambiar la resolución. El CSV se baja así:
//   curl -g -o etopo.csv "https://coastwatch.pfeg.noaa.gov/erddap/griddap/etopo180.csv?altitude[(-90.0):6:(90.0)][(-180.0):6:(180.0)]"
//   node scripts/build-relief.mjs etopo.csv
// Cada píxel guarda la altura de la tierra como round(255·√(m/9000)); el mar es 0.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvas } from '@napi-rs/canvas';

const src = process.argv[2];
if (!src) { console.error('uso: node scripts/build-relief.mjs <etopo.csv>'); process.exit(1); }
const PPD = 10, W = 360 * PPD, H = 180 * PPD; // píxeles por grado
const cv = createCanvas(W, H), cx = cv.getContext('2d'), im = cx.createImageData(W, H);
for (let i = 3; i < im.data.length; i += 4) im.data[i] = 255;
// el CSV pesa cientos de MB: se lee por líneas
const rl = (await import('node:readline')).createInterface({ input: fs.createReadStream(src) });
for await (const line of rl) {
  const [lat, lon, alt] = line.split(',').map(Number);
  if (!Number.isFinite(alt) || !Number.isFinite(lat)) continue;
  const x = Math.round((lon + 180) * PPD), y = Math.round((90 - lat) * PPD);
  if (x >= W || y >= H) continue;
  const v = alt > 0 ? Math.max(1, Math.round(255 * Math.sqrt(Math.min(alt, 9000) / 9000))) : 0;
  const o = (y * W + x) * 4;
  im.data[o] = im.data[o + 1] = im.data[o + 2] = v;
}
cx.putImageData(im, 0, 0);
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'data', 'relief.png');
fs.writeFileSync(out, cv.toBuffer('image/png'));
console.log(out, fs.statSync(out).size, 'bytes');
