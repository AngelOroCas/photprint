// Utilidades de geometría esférica y easing.
export const R_EARTH = 6371.0088; // km
export const rad = (d) => (d * Math.PI) / 180;
export const deg = (r) => (r * 180) / Math.PI;

export function haversine(a, b) {
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(s)));
}

export function toVec({ lat, lon }) {
  const p = rad(lat), l = rad(lon);
  return [Math.cos(p) * Math.cos(l), Math.cos(p) * Math.sin(l), Math.sin(p)];
}

export function fromVec([x, y, z]) {
  const n = Math.hypot(x, y, z) || 1;
  return { lat: deg(Math.asin(z / n)), lon: deg(Math.atan2(y, x)) };
}

// Centro de masa sobre la esfera (inmune al antimeridiano).
export function centroid(points) {
  const s = [0, 0, 0];
  for (const p of points) {
    const v = toVec(p);
    s[0] += v[0]; s[1] += v[1]; s[2] += v[2];
  }
  return fromVec(s);
}

export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const lerp = (a, b, t) => a + (b - a) * t;
export const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
export const easeOut = (t) => 1 - (1 - t) ** 3;
export const easeOutBack = (t) => {
  const c1 = 1.70158, c3 = c1 + 1;
  return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2;
};

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 19.4326, -99.1332 -> "19.4326° N  99.1332° W"
export function fmtCoord({ lat, lon }, digits = 4) {
  const la = `${Math.abs(lat).toFixed(digits)}° ${lat >= 0 ? 'N' : 'S'}`;
  const lo = `${Math.abs(lon).toFixed(digits)}° ${lon >= 0 ? 'E' : 'W'}`;
  return `${la}  ${lo}`;
}
