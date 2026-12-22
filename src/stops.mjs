// De una nube de fotos geolocalizadas a una secuencia de "paradas" (lugar + intervalo de tiempo).
import { createRequire } from 'node:module';
import { haversine, centroid, clamp } from './geo.mjs';

const require = createRequire(import.meta.url);

// 1) Lugares: clustering espacial por radio. 2) Visitas: rachas consecutivas en el mismo lugar.
function spatialAssign(geo, radiusKm) {
  let places = [];
  const assign = new Array(geo.length);

  // pasada "leader": cada foto se une al lugar más cercano dentro del radio, o funda uno nuevo
  for (let i = 0; i < geo.length; i++) {
    const p = geo[i];
    let best = -1, bestD = radiusKm;
    for (let k = 0; k < places.length; k++) {
      const d = haversine(p, places[k]);
      if (d < bestD) { bestD = d; best = k; }
    }
    if (best < 0) {
      places.push({ lat: p.lat, lon: p.lon, n: 1, sum: [p] });
      assign[i] = places.length - 1;
    } else {
      const pl = places[best];
      pl.sum.push(p);
      pl.n++;
      if (pl.n < 50 || pl.n % 25 === 0) Object.assign(pl, centroid(pl.sum));
      assign[i] = best;
    }
  }
  for (const pl of places) Object.assign(pl, centroid(pl.sum));

  // fusiona lugares cuyos centros quedaron a menos de un radio (el grande absorbe al chico)
  const order = places.map((_, i) => i).sort((a, b) => places[b].n - places[a].n);
  const alias = places.map((_, i) => i);
  for (let a = 0; a < order.length; a++) {
    const i = order[a];
    if (alias[i] !== i) continue;
    for (let b = a + 1; b < order.length; b++) {
      const j = order[b];
      if (alias[j] !== j) continue;
      if (haversine(places[i], places[j]) < radiusKm) alias[j] = i;
    }
  }
  for (let i = 0; i < geo.length; i++) assign[i] = alias[assign[i]];
  return assign;
}

// Un radio amplio puede fundir dos ciudades grandes vecinas en un solo "lugar".
// Si dentro de un lugar hay dos núcleos con muchas fotos, a más de 30 km entre sí y
// pegados a metrópolis distintas, se separan. Lo pequeño (escalas, salidas cortas) no se toca.
function splitMetros(geo, assign, radiusKm) {
  const byPlace = new Map();
  assign.forEach((pl, i) => { if (!byPlace.has(pl)) byPlace.set(pl, []); byPlace.get(pl).push(i); });
  let nextId = Math.max(...assign) + 1;
  for (const idx of byPlace.values()) {
    if (idx.length < 80) continue;
    const photos = idx.map((i) => geo[i]);
    const sub = spatialAssign(photos, radiusKm / 3);
    const groups = new Map();
    sub.forEach((g, j) => { if (!groups.has(g)) groups.set(g, []); groups.get(g).push(photos[j]); });
    const minN = Math.max(40, photos.length * 0.05);
    const cores = [];
    for (const g of [...groups.values()].sort((a, b) => b.length - a.length)) {
      if (g.length < minN) break;
      const center = centroid(g);
      const metro = metroFor(center);
      if (!metro) continue;
      if (cores.every((c) => c.metro !== metro && haversine(c, center) >= 30)) cores.push({ ...center, metro });
    }
    if (cores.length < 2) continue;
    const ids = cores.map(() => nextId++);
    for (const i of idx) {
      let best = 0, bestD = Infinity;
      cores.forEach((c, k) => { const d = haversine(geo[i], c); if (d < bestD) { bestD = d; best = k; } });
      assign[i] = ids[best];
    }
  }
}

function cluster(geo, radiusKm, minPhotos) {
  const assign = spatialAssign(geo, radiusKm);
  if (radiusKm >= 30) splitMetros(geo, assign, radiusKm);
  // visitas = rachas; las rachas diminutas (fotos sueltas, ventanilla del avión) se descartan
  let runs = [];
  for (let i = 0; i < geo.length; i++) {
    const last = runs[runs.length - 1];
    if (last && last.place === assign[i]) last.photos.push(geo[i]);
    else runs.push({ place: assign[i], photos: [geo[i]] });
  }
  runs = runs.filter((r) => r.photos.length >= minPhotos);
  // a escala de barrio, los regresos breves al mismo sitio (pasar por el hotel) son ruido
  if (radiusKm < 15) {
    const minRevisit = Math.max(minPhotos, Math.ceil(geo.length * 0.015));
    const seen = new Set();
    runs = runs.filter((r) => {
      const keep = !seen.has(r.place) || r.photos.length >= minRevisit;
      seen.add(r.place);
      return keep;
    });
  }
  const merged = [];
  for (const r of runs) {
    const last = merged[merged.length - 1];
    if (last && last.place === r.place) last.photos.push(...r.photos);
    else merged.push({ place: r.place, photos: [...r.photos] });
  }
  return merged;
}

let cityIndex = null;
function loadCities() {
  if (!cityIndex) {
    cityIndex = require('all-the-cities').map((c) => ({
      name: c.name,
      country: c.country,
      pop: c.population || 0,
      lon: c.loc.coordinates[0],
      lat: c.loc.coordinates[1],
    }));
  }
  return cityIndex;
}

// Geocodificación inversa 100% offline: la ciudad "más importante y cercana".
// Los títulos de los Momentos de Fotos sirven de desempate (dos ciudades grandes vecinas).
// La metrópoli (≥300 mil hab.) que domina un punto, o null si no hay ninguna a 25 km.
function metroFor(center) {
  let best = null, bestScore = -1;
  for (const c of loadCities()) {
    if (c.pop < 300000 || Math.abs(c.lat - center.lat) > 0.4) continue;
    const d = haversine(center, c);
    if (d > 25) continue;
    const score = c.pop / (1 + (d / 25) ** 3);
    if (score > bestScore) { bestScore = score; best = c; }
  }
  return best ? best.name : null;
}

function nameFor(center, hints = new Map()) {
  // 1) ¿hay una metrópoli cerca? gana la más grande/cercana (así un municipio conurbado toma el nombre de su ciudad)
  // 2) si no, la localidad más relevante pegada al centro (pueblos y ciudades pequeñas)
  let metro = null, metroScore = -1, local = null, localScore = -1;
  for (const c of loadCities()) {
    if (Math.abs(c.lat - center.lat) > 1.2) continue;
    const d = haversine(center, c);
    if (d > 110) continue;
    if (c.pop >= 300000 && d < 40) {
      const boost = 1 + 3 * (hints.get(c.name.toLowerCase()) || 0);
      const score = (c.pop * boost) / (1 + (d / 25) ** 3);
      if (score > metroScore) { metroScore = score; metro = c; }
    }
    const score = (c.pop + 500) / (1 + (d / 8) ** 3);
    if (score > localScore) { localScore = score; local = c; }
  }
  const best = metro || local;
  return best ? { name: best.name, country: best.country } : { name: null, country: null };
}

function momentShares(photos) {
  const count = new Map();
  let total = 0;
  for (const p of photos) {
    if (!p.moment) continue;
    total++;
    for (const part of p.moment.split(/\s*(?:&|,| - | – )\s*/)) {
      if (part) count.set(part.toLowerCase(), (count.get(part.toLowerCase()) || 0) + 1);
    }
  }
  for (const [k, v] of count) count.set(k, v / (total || 1));
  return count;
}

// Nombre fino desde la jerarquía de lugares de Fotos: el lugar MÁS PEQUEÑO que aún
// cubre una buena parte de las fotos del grupo (el museo antes que el barrio, el barrio antes que la ciudad).
function nameFromInfos(photos, lookup, { minShare = 0.5, maxArea = 2e9, avoid = [], localArea = 0 } = {}) {
  if (!lookup) return null;
  const step = Math.max(1, Math.floor(photos.length / 40));
  const sample = photos.filter((_, i) => i % step === 0).slice(0, 60);
  const infos = lookup(sample.map((p) => p.uuid));
  const agg = new Map();
  let total = 0;
  for (const p of sample) {
    const list = infos.get(p.uuid);
    if (!list) continue;
    total++;
    const seen = new Map();
    for (const { name, area } of list) {
      // área 0 = "desconocida": solo cuenta si ese nombre nunca aparece con área real
      const prev = seen.get(name);
      if (prev == null || (area > 0 && (prev === 0 || area < prev))) seen.set(name, area);
    }
    for (const [name, a] of seen) {
      const e = agg.get(name) || { n: 0, area: 0 };
      e.n++;
      if (a > 0 && (e.area === 0 || a < e.area)) e.area = a;
      agg.set(name, e);
    }
  }
  for (const e of agg.values()) if (e.area === 0) e.area = 1;
  if (!total) return null;
  const skip = avoid.filter(Boolean).map((x) => x.toLowerCase());
  // evita repetir la ciudad misma: "Springfield" dentro de "Springfield City", o el país en "<País> City"
  const skipped = (name) => { const n = name.toLowerCase(); return skip.some((a) => a.startsWith(n) || n.startsWith(a)); };
  let best = null;
  for (const [name, e] of agg) {
    if (e.n / total < minShare || e.area > maxArea || skipped(name)) continue;
    if (!best || e.area < best.area) best = { name, area: e.area };
  }
  // si lo único que cubre a la mayoría es enorme (un distrito entero), gana el barrio más frecuente
  if (localArea && (!best || best.area > localArea)) {
    let top = null;
    for (const [name, e] of agg) {
      if (e.area > localArea || e.area <= 1 || e.n / total < 0.25 || skipped(name)) continue;
      if (!top || e.n > top.n) top = { name, n: e.n };
    }
    if (top) return top.name;
  }
  return best ? best.name : null;
}

// Localidades dentro de una parada: sub-grupos espaciales, para el "zoom in" del video.
export function buildSpots(stop, { max = 3, lookup, rename = {} } = {}) {
  const ph = stop.photos;
  if (ph.length < 12) return [];
  const split = (photos) => {
    const c = centroid(photos);
    const dist = photos.map((p) => haversine(p, c)).sort((a, b) => a - b);
    const spread = dist[Math.floor(dist.length * 0.9)];
    const assign = spatialAssign(photos, clamp(spread / 3.5, 0.15, 12));
    const groups = new Map();
    photos.forEach((p, i) => { if (!groups.has(assign[i])) groups.set(assign[i], []); groups.get(assign[i]).push(p); });
    return [...groups.values()];
  };
  // si un grupo se traga casi todo (p. ej. todo el centro de una ciudad), se vuelve a partir más fino
  let groups = split(ph);
  for (let pass = 0; pass < 2; pass++) {
    const big = groups.find((g) => g.length > ph.length * 0.55 && g.length >= 40);
    if (!big) break;
    const sub = split(big);
    if (sub.length < 2) break;
    groups = groups.filter((g) => g !== big).concat(sub);
  }
  const minN = Math.max(4, Math.round(ph.length * 0.02));
  const avoid = [stop.place.rawName, stop.place.city, stop.place.countryCode && enRegions.of(stop.place.countryCode)];
  let spots = groups
    .filter((g) => g.length >= minN)
    .sort((a, b) => b.length - a.length)
    .map((g) => {
      const center = centroid(g);
      const d = g.map((p) => haversine(p, center)).sort((a, b) => a - b);
      const raw =
        nameFromInfos(g, lookup, { minShare: 0.45, maxArea: 3e8, avoid }) ||
        topMoments(g, null, 3).find((m) => !avoid.some((a) => a && (a.toLowerCase().startsWith(m.toLowerCase()) || m.toLowerCase().startsWith(a.toLowerCase())))) ||
        null;
      const times = g.map((p) => p.localMs).sort((a, b) => a - b);
      return {
        ...center, photos: g, n: g.length,
        name: raw ? rename[raw] || raw : null,
        extentKm: d[Math.floor(d.length * 0.9)] || 0.1,
        startMs: times[0], endMs: times[times.length - 1], midMs: times[Math.floor(times.length / 2)],
      };
    });
  if (spots.filter((sp) => sp.name).length >= 2) spots = spots.filter((sp) => sp.name);
  // sin nombres repetidos: se queda el grupo más grande de cada nombre
  const seen = new Set();
  spots = spots.filter((sp) => { const k = (sp.name || `${sp.lat.toFixed(3)},${sp.lon.toFixed(3)}`).toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
  spots = spots.slice(0, max).sort((a, b) => a.midMs - b.midMs);
  return spots.length >= 2 ? spots : [];
}

function topMoments(photos, exclude, max = 3) {
  const count = new Map();
  for (const p of photos) {
    if (!p.moment) continue;
    for (const part of p.moment.split(/\s*(?:&|,| - | – )\s*/)) {
      if (part && !/^(home|casa)$/i.test(part)) count.set(part, (count.get(part) || 0) + 1);
    }
  }
  return [...count.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([k]) => k)
    .filter((k) => k.toLowerCase() !== (exclude || '').toLowerCase())
    .slice(0, max);
}

const enRegions = new Intl.DisplayNames(['en'], { type: 'region' });
function skipMoment(m, place) {
  const x = m.toLowerCase();
  if (place.countryCode && x === enRegions.of(place.countryCode).toLowerCase()) return true;
  return x === (place.country || '').toLowerCase();
}

export function buildJourney(photos, opts = {}) {
  const geo = photos.filter((p) => p.geo);
  if (!geo.length) throw new Error('No hay fotos con GPS en ese periodo.');
  const minPhotos = opts.minPhotos ?? 3;
  const maxStops = opts.maxStops ?? 24;

  // radio automático: proporcional a la extensión del periodo, y crece hasta caber en maxStops
  let radiusKm = opts.radiusKm;
  let runs;
  if (radiusKm) {
    runs = cluster(geo, radiusKm, minPhotos);
  } else {
    let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;
    for (const p of geo) {
      minLat = Math.min(minLat, p.lat); maxLat = Math.max(maxLat, p.lat);
      minLon = Math.min(minLon, p.lon); maxLon = Math.max(maxLon, p.lon);
    }
    const extent = haversine({ lat: minLat, lon: minLon }, { lat: maxLat, lon: maxLon });
    // empieza amplio y afina: si el periodo cabe en una sola ciudad, baja hasta ver barrios
    radiusKm = clamp(extent / 120, 0.4, 60);
    runs = cluster(geo, radiusKm, minPhotos);
    while (runs.length < 5 && radiusKm > 0.5) {
      const r = radiusKm / 2;
      const finer = cluster(geo, r, minPhotos);
      if (finer.length > maxStops) break;
      radiusKm = r; runs = finer;
    }
    while (runs.length > maxStops && radiusKm < 500) {
      radiusKm *= 1.3;
      runs = cluster(geo, radiusKm, minPhotos);
    }
  }
  if (!runs.length) runs = cluster(geo, radiusKm, 1);

  // lugares únicos (una visita repetida vuelve al mismo punto)
  const placeIds = [...new Set(runs.map((r) => r.place))];
  const rename = opts.rename || {};
  const regionNames = new Intl.DisplayNames([opts.lang || 'es'], { type: 'region' });
  const places = placeIds.map((id, idx) => {
    const all = runs.filter((r) => r.place === id).flatMap((r) => r.photos);
    const center = centroid(all);
    const { name, country } = nameFor(center, momentShares(all));
    const days = new Set(all.map((p) => p.day));
    const display = name ? rename[name] || name : null;
    const fine = radiusKm < 15 ? nameFromInfos(all, opts.lookup, { maxArea: 2e9, localArea: 3e7, avoid: [name, country && enRegions.of(country)] }) : null;
    return {
      id: idx,
      rawId: id,
      ...center,
      name: fine ? rename[fine] || fine : display,
      city: display,
      rawName: name,
      countryCode: country,
      country: country ? regionNames.of(country) : null,
      photos: all.length,
      days: days.size,
    };
  });
  const byRaw = new Map(places.map((p) => [p.rawId, p]));
  // casa: la que viene de fuera (12 meses de historial) o, en su defecto, el lugar con más días
  const homeR = Math.max(radiusKm * 1.5, 40);
  const homeRef = opts.home || [...places].sort((a, b) => b.days - a.days)[0];
  const isHome = (pl) => haversine(pl, homeRef) < homeR;
  const home = places.filter(isHome).sort((a, b) => b.days - a.days)[0] || null;
  // varios lugares dentro de la misma ciudad: el nombre fino lo da el Momento de Fotos
  const byName = new Map();
  for (const pl of places) byName.set(pl.name, (byName.get(pl.name) || 0) + 1);
  for (const pl of places) {
    if (byName.get(pl.name) < 2 || radiusKm < 15) continue;
    const all = runs.filter((r) => r.place === pl.rawId).flatMap((r) => r.photos);
    const m = topMoments(all, null, 1)[0];
    if (m) { pl.city = pl.name; pl.name = rename[m] || m; }
  }

  const seen = new Set();
  const stops = runs.map((r, i) => {
    const place = byRaw.get(r.place);
    const revisit = seen.has(place.id);
    seen.add(place.id);
    const ph = r.photos;
    return {
      index: i,
      place,
      revisit,
      lat: place.lat,
      lon: place.lon,
      photos: ph,
      n: ph.length,
      startMs: ph[0].localMs,
      endMs: ph[ph.length - 1].localMs,
      days: new Set(ph.map((p) => p.day)).size,
      moments: topMoments(ph, place.name).filter((m) => !skipMoment(m, place)),
    };
  });
  for (let i = 1; i < stops.length; i++) {
    stops[i].kmFromPrev = haversine(stops[i - 1], stops[i]);
  }

  // estadísticas del periodo
  const totalKm = stops.reduce((s, st) => s + (st.kmFromPrev || 0), 0);
  let farthest = { km: 0, place: places[0] };
  for (const pl of places) {
    const km = haversine(homeRef, pl);
    if (km > farthest.km) farthest = { km, place: pl };
  }
  const awayDays = new Set();
  for (const st of stops) if (!isHome(st.place)) for (const p of st.photos) awayDays.add(p.day);
  const perDay = new Map();
  for (const p of photos) perDay.set(p.day, (perDay.get(p.day) || 0) + 1);
  let busiest = { day: null, n: 0 };
  for (const [day, n] of perDay) if (n > busiest.n) busiest = { day, n };

  const stats = {
    photos: photos.length,
    geotagged: geo.length,
    videos: photos.filter((p) => p.video).length,
    totalKm,
    laps: totalKm / 40075,
    countries: new Set(places.map((p) => p.countryCode).filter(Boolean)).size,
    places: places.length,
    stops: stops.length,
    awayDays: awayDays.size,
    farthestKm: farthest.km,
    farthestPlace: farthest.place.name,
    farthestPlaceId: farthest.place.id,
    busiestDay: busiest.day,
    busiestCount: busiest.n,
    activeDays: perDay.size,
    radiusKm,
  };
  return { stops, places, home, stats, perDay };
}
