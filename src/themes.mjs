// Temas (color + tipografía) y plantillas (qué se muestra en el panel de cada parada).
// Para crear uno propio: copia un bloque, cámbiale el nombre y úsalo con --theme / --template,
// o defínelo en photprint.config.json bajo "themes" / "templates".

const SERIF = (px, italic) => `${italic ? 'italic ' : ''}${px}px PPSerif, Didot, Georgia, serif`;
// grotesca geométrica: más técnica que la serif; ligera en los tamaños grandes, media en los pequeños
const GROTESK = (px) => `${px >= 140 ? 300 : 500} ${Math.round(px * 0.74)}px PPGrotesk, 'Helvetica Neue', Helvetica, sans-serif`;
const MONO_TITLE = (px) => `700 ${Math.round(px * 0.62)}px PPMono, Menlo, monospace`;

export const THEMES = {
  // el original: noche azul, ámbar y crema
  noche: {
    dark: true,
    bg: [6, 7, 12], text: [243, 236, 220], accent: [255, 180, 84], hot: [255, 95, 109],
    ocean: ['#16203a', '#080b15'], land: '#1d2743',
    coast: 'rgba(150,178,240,0.45)', border: 'rgba(150,178,240,0.15)', grat: 'rgba(130,160,235,0.07)',
    dots: '#8fa6dc', atmo: [96, 150, 255], limb: [3, 4, 8, 0.6], stars: true,
    cardFrame: '#f3ecdc', title: SERIF,
  },
  // atlas impreso: papel, tinta, bermellón y mar azul
  papel: {
    dark: false,
    bg: [238, 231, 214], text: [27, 33, 56], accent: [188, 50, 26], hot: [14, 48, 104],
    ocean: ['#c3dbe9', '#9cc0d8'], land: '#f6efdd',
    coast: 'rgba(38,72,110,0.7)', border: 'rgba(27,33,56,0.2)', grat: 'rgba(30,70,120,0.13)',
    dots: '#1b2138', atmo: [120, 170, 205], limb: [30, 70, 115, 0.28], stars: false,
    cardFrame: '#fffdf6', title: SERIF,
  },
  // fósforo verde: todo monoespaciado
  terminal: {
    dark: true,
    bg: [2, 7, 4], text: [196, 255, 210], accent: [94, 255, 140], hot: [255, 200, 40],
    ocean: ['#06170c', '#020804'], land: '#0a2613',
    coast: 'rgba(94,255,140,0.65)', border: 'rgba(94,255,140,0.22)', grat: 'rgba(94,255,140,0.09)',
    dots: '#5eff8c', atmo: [94, 255, 140], limb: [0, 4, 1, 0.6], stars: false,
    cardFrame: '#5eff8c', title: MONO_TITLE,
  },
  // atardecer: ciruela, coral y oro
  atardecer: {
    dark: true,
    bg: [17, 8, 22], text: [255, 237, 226], accent: [255, 128, 92], hot: [255, 214, 102],
    ocean: ['#3d1846', '#150819'], land: '#52224f',
    coast: 'rgba(255,176,158,0.5)', border: 'rgba(255,176,158,0.17)', grat: 'rgba(255,160,170,0.07)',
    dots: '#ff9db0', atmo: [255, 110, 150], limb: [10, 3, 12, 0.6], stars: true,
    cardFrame: '#ffede2', title: SERIF,
  },
  // penumbra: casi negro, con grano y viñeta; el acento lo ponen tus fotos, lugar por lugar
  misterio: {
    dark: true,
    bg: [7, 8, 11], text: [232, 226, 214], accent: [201, 169, 110], hot: [214, 122, 104],
    ocean: ['#0f1722', '#04060a'], land: '#151d28',
    coast: 'rgba(170,190,210,0.3)', border: 'rgba(170,190,210,0.1)', grat: 'rgba(150,170,200,0.05)',
    dots: '#52647a', atmo: [86, 112, 148], limb: [1, 2, 4, 0.72], stars: true,
    cardFrame: '#e9e2d3', title: GROTESK,
    tint: true, grain: 0.11, vignette: 0.42,
  },
};

export const TEMPLATES = {
  clasico: { footprint: 'box', cards: 'small' },  // huella + 3 fotos
  postal: { footprint: 'none', cards: 'large' },  // fotos grandes, sin huella
  datos: { footprint: 'wide', cards: 'none' },    // solo datos: huella panorámica, sin fotos
};

export function resolveTheme(name = 'noche', custom = {}) {
  const all = { ...THEMES };
  for (const [k, v] of Object.entries(custom)) {
    const base = all[v.base || 'noche'];
    all[k] = { ...base, ...v, title: v.mono ? MONO_TITLE : base.title };
  }
  if (!all[name]) throw new Error(`Tema "${name}" no existe. Disponibles: ${Object.keys(all).join(', ')}`);
  return all[name];
}

export function resolveTemplate(name = 'clasico', custom = {}) {
  const all = { ...TEMPLATES, ...custom };
  if (!all[name]) throw new Error(`Plantilla "${name}" no existe. Disponibles: ${Object.keys(all).join(', ')}`);
  return all[name];
}
