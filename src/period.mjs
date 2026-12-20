// Periodos configurables: año, mes, semana ISO o rango libre.
// Todo se maneja en "días locales" (número de día desde 1970 según la hora de pared).
const DAYMS = 864e5;
const dayOf = (y, m, d) => Math.floor(Date.UTC(y, m, d) / DAYMS);

const MONTHS = {
  es: ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'],
  en: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
};
const MON = {
  es: ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'],
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
};

export function fmtDay(day, lang = 'es', withYear = true) {
  const d = new Date(day * DAYMS);
  const s = `${d.getUTCDate()} ${MON[lang][d.getUTCMonth()]}`;
  return withYear ? `${s} ${d.getUTCFullYear()}` : s;
}

export function fmtRange(aMs, bMs, lang = 'es') {
  const a = Math.floor(aMs / DAYMS), b = Math.floor(bMs / DAYMS);
  if (a === b) return fmtDay(a, lang, false);
  const da = new Date(a * DAYMS), db = new Date(b * DAYMS);
  if (da.getUTCMonth() === db.getUTCMonth()) {
    return `${da.getUTCDate()}–${db.getUTCDate()} ${MON[lang][db.getUTCMonth()]}`;
  }
  return `${fmtDay(a, lang, false)} – ${fmtDay(b, lang, false)}`;
}

export const monthInitial = (m, lang = 'es') => MON[lang][m][0].toUpperCase();

function parseDate(s) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s || '');
  if (!m) throw new Error(`Fecha inválida "${s}" (usa AAAA-MM-DD)`);
  return dayOf(+m[1], +m[2] - 1, +m[3]);
}

export function resolvePeriod(args, lang = 'es') {
  const now = new Date();
  if (args.from || args.to) {
    const startDay = parseDate(args.from || `${now.getFullYear()}-01-01`);
    const endDay = args.to ? parseDate(args.to) : dayOf(now.getFullYear(), now.getMonth(), now.getDate());
    if (endDay < startDay) throw new Error('--to es anterior a --from');
    const y = new Date(endDay * DAYMS).getUTCFullYear();
    return {
      startDay, endDay,
      title: String(y),
      subtitle: `${fmtDay(startDay, lang, false)} – ${fmtDay(endDay, lang, false)}`.toUpperCase(),
      slug: `${args.from || 'inicio'}_${args.to || 'hoy'}`,
      kind: 'range',
    };
  }
  if (args.month) {
    const m = /^(\d{4})-(\d{1,2})$/.exec(args.month);
    if (!m) throw new Error('--month espera AAAA-MM');
    const y = +m[1], mo = +m[2] - 1;
    return {
      startDay: dayOf(y, mo, 1), endDay: dayOf(y, mo + 1, 0),
      title: MONTHS[lang][mo][0].toUpperCase() + MONTHS[lang][mo].slice(1),
      subtitle: String(y),
      slug: `${y}-${String(mo + 1).padStart(2, '0')}`,
      kind: 'month',
    };
  }
  if (args.week) {
    const m = /^(\d{4})-W?(\d{1,2})$/i.exec(args.week);
    if (!m) throw new Error('--week espera AAAA-Wnn (semana ISO)');
    const y = +m[1], w = +m[2];
    // lunes de la semana ISO 1 = lunes de la semana que contiene el 4 de enero
    const jan4 = new Date(Date.UTC(y, 0, 4));
    const mon1 = dayOf(y, 0, 4) - ((jan4.getUTCDay() + 6) % 7);
    const startDay = mon1 + (w - 1) * 7;
    return {
      startDay, endDay: startDay + 6,
      title: lang === 'es' ? `Semana ${w}` : `Week ${w}`,
      subtitle: `${fmtDay(startDay, lang, false)} – ${fmtDay(startDay + 6, lang)}`.toUpperCase(),
      slug: `${y}-W${String(w).padStart(2, '0')}`,
      kind: 'week',
    };
  }
  const y = +(args.year || now.getFullYear());
  if (!Number.isInteger(y)) throw new Error('--year espera un año, p. ej. 2025');
  return {
    startDay: dayOf(y, 0, 1), endDay: dayOf(y, 11, 31),
    title: String(y),
    subtitle: lang === 'es' ? 'UN AÑO EN COORDENADAS' : 'A YEAR IN COORDINATES',
    slug: String(y),
    kind: 'year',
  };
}
