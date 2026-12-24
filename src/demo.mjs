// Biblioteca de mentira para --demo: fotos sintéticas en lugares conocidos.
// Sirve para ver temas y plantillas, o revisar un cambio de diseño, sin tocar una biblioteca real y en cualquier sistema.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createCanvas } from '@napi-rs/canvas';
import { mulberry32 } from './geo.mjs';

// [lugar, lat, lon, inicio y fin como fracción del periodo, fotos]
const VISITS = [
  ['cdmx', 19.4326, -99.1332, 0.02, 0.10, 90],
  ['oaxaca', 17.0732, -96.7266, 0.13, 0.15, 70],
  ['cdmx', 19.4326, -99.1332, 0.18, 0.33, 60],
  ['lisboa', 38.7223, -9.1393, 0.36, 0.385, 140],
  ['oporto', 41.1579, -8.6291, 0.385, 0.40, 60],
  ['cdmx', 19.4326, -99.1332, 0.43, 0.66, 80],
  ['tokio', 35.6762, 139.6503, 0.70, 0.73, 180],
  ['kioto', 35.0116, 135.7681, 0.73, 0.75, 110],
  ['cdmx', 19.4326, -99.1332, 0.80, 0.97, 50],
];
export const DEMO_RENAME = { 'Mexico City': 'Ciudad de México', 'Oaxaca City': 'Oaxaca', Lisbon: 'Lisboa', Porto: 'Oporto', Tokyo: 'Tokio', Kyoto: 'Kioto' };
export const DEMO_HOME = { lat: 19.4326, lon: -99.1332 };

const hex = (n) => n.toString(16).toUpperCase().padStart(8, '0');

// Un paisaje inventado: cielo, sol y tres cordilleras. Basta para juzgar encuadres y marcos.
function paintPhoto(rng, portrait) {
  const w = portrait ? 720 : 960, h = portrait ? 960 : 720;
  const cv = createCanvas(w, h);
  const cx = cv.getContext('2d');
  const hue = Math.floor(rng() * 360);
  const sky = cx.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, `hsl(${hue}, 55%, ${28 + rng() * 30}%)`);
  sky.addColorStop(1, `hsl(${(hue + 40) % 360}, 70%, ${62 + rng() * 20}%)`);
  cx.fillStyle = sky; cx.fillRect(0, 0, w, h);
  cx.fillStyle = `hsla(${(hue + 60) % 360}, 90%, 85%, 0.9)`;
  cx.beginPath(); cx.arc(w * (0.2 + rng() * 0.6), h * (0.2 + rng() * 0.25), 40 + rng() * 50, 0, 7); cx.fill();
  for (let k = 0; k < 3; k++) {
    const base = h * (0.55 + k * 0.14);
    cx.fillStyle = `hsl(${(hue + 180 + k * 12) % 360}, ${30 + k * 8}%, ${34 - k * 9}%)`;
    cx.beginPath(); cx.moveTo(0, h);
    for (let x = 0; x <= w; x += w / 8) cx.lineTo(x, base - rng() * h * 0.13);
    cx.lineTo(w, h); cx.fill();
  }
  return cv.toBuffer('image/jpeg', 86);
}

// Ajustes de cámara verosímiles para la hora local: de día, obturación corta e ISO bajo; de noche, lo contrario.
// Devuelve [focal equivalente en 35 mm, apertura, obturación en segundos, ISO].
function cameraFor(rng, hour) {
  const [f35, ap] = [[13, 2.2], [24, 1.8], [24, 1.8], [77, 2.8]][Math.floor(rng() * 4)];
  const day = hour >= 8 && hour < 18, dusk = !day && hour >= 6 && hour < 20;
  const sh = day ? 1 / (800 + Math.floor(rng() * 3200)) : dusk ? 1 / (60 + Math.floor(rng() * 180)) : 1 / (15 + Math.floor(rng() * 30));
  const iso = day ? 50 : dusk ? 200 + Math.floor(rng() * 300) : 800 + Math.floor(rng() * 1200);
  return [f35, ap, sh, iso];
}

// Una base mínima con las dos tablas que lee loadExif, para que la demo enseñe la ficha de cada foto
// pasando por la misma consulta que una biblioteca real.
function writeCameraDb(library, shots) {
  const dir = path.join(library, 'database');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'Photos.sqlite');
  fs.rmSync(file, { force: true });
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE ZASSET (Z_PK INTEGER PRIMARY KEY, ZUUID TEXT); CREATE TABLE ZEXTENDEDATTRIBUTES (ZASSET INTEGER, ZFOCALLENGTHIN35MM REAL, ZAPERTURE REAL, ZSHUTTERSPEED REAL, ZISO REAL); BEGIN');
  const a = db.prepare('INSERT INTO ZASSET VALUES (?, ?)'), e = db.prepare('INSERT INTO ZEXTENDEDATTRIBUTES VALUES (?, ?, ?, ?, ?)');
  shots.forEach(([uuid, ...cam], i) => { a.run(i + 1, uuid); e.run(i + 1, ...cam); });
  db.exec('COMMIT');
  db.close();
}

export function makeDemo(period) {
  const library = path.join(os.tmpdir(), 'photprint-demo.photoslibrary');
  const rng = mulberry32(2026);
  const gauss = () => (rng() + rng() + rng() + rng() - 2) / 2;
  const span = (period.endDay - period.startDay + 1) * 864e5, t0 = period.startDay * 864e5;
  const photos = [], shots = [];
  let serial = 0;
  for (const [, lat, lon, a, b, n] of VISITS) {
    // tres barrios por visita, para que --detail 2 tenga localidades que recorrer
    const hoods = [0, 1, 2].map(() => [gauss() * 0.03, gauss() * 0.03]);
    for (let i = 0; i < n; i++) {
      const f = i / n;
      const [dy, dx] = hoods[Math.min(2, Math.floor(f * 3))];
      const localMs = t0 + span * (a + (b - a) * f) + rng() * 36e5;
      const score = rng();
      const uuid = `${hex(++serial)}-DEMO-4000-8000-${hex(Math.floor(rng() * 2 ** 32))}0000`;
      const p = {
        uuid, localMs, day: Math.floor(localMs / 864e5), geo: true,
        lat: lat + dy + gauss() * 0.004, lon: lon + dx + gauss() * 0.004,
        video: rng() < 0.04, fav: false, shot: false, score, moment: null,
      };
      // instante real aproximado por el huso de la longitud: con él se calcula la altura del sol
      p.utcMs = localMs - Math.round(lon / 15) * 36e5;
      const portrait = rng() < 0.6;
      if (p.day < period.startDay || p.day > period.endDay) continue;
      photos.push(p);
      // solo las mejor puntuadas tienen miniatura: son las únicas que el video puede elegir
      if (score < 0.72) continue;
      const dir = path.join(library, 'resources', 'derivatives', uuid[0]);
      const file = path.join(dir, `${uuid}_1_105_c.jpeg`);
      if (!fs.existsSync(file)) {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(file, paintPhoto(mulberry32(serial * 7919), portrait));
      }
      shots.push([uuid, ...cameraFor(mulberry32(serial * 104729), new Date(localMs).getUTCHours())]);
    }
  }
  photos.sort((x, y) => x.localMs - y.localMs);
  writeCameraDb(library, shots);
  return { photos, library };
}
