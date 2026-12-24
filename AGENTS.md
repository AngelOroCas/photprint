# Guía para agentes de IA

Instrucciones para un agente (Claude Code, Codex, Cursor, etc.) al que su usuario le pide generar su video con photprint. `CLAUDE.md` apunta a este archivo.

## Qué es

Un CLI de Node que lee **en solo lectura** la biblioteca de Fotos de macOS del usuario y genera un video vertical con los lugares donde tomó fotos. No hay servidor, ni build, ni pruebas automáticas: el punto de entrada es `wrapped.mjs`.

## Antes de empezar, comprueba

1. `uname` devuelve `Darwin`. En otro sistema no funciona: dilo y detente.
2. `node --version` es 24 o superior (se usa `node:sqlite`).
3. `npm install` terminó sin errores (descarga un binario de ffmpeg; no hace falta instalar ffmpeg aparte).
4. Existe `~/Pictures/Photos Library.photoslibrary`. Si no, pregunta la ruta y usa `--library`.

## Flujo recomendado

Ve de lo barato a lo caro y enseña cada resultado al usuario antes de seguir.

```sh
node wrapped.mjs --year <AAAA> --dry                  # 1. segundos: lista de paradas detectadas
node wrapped.mjs --year <AAAA> --stills --scale 0.5   # 2. un PNG por escena en out/…_stills/
node wrapped.mjs --year <AAAA>                        # 3. render final: varios minutos
```

1. **`--dry` primero, siempre.** Muestra al usuario la tabla de paradas y pregunta si reconoce su recorrido. Es el momento de ajustar, no después del render.
2. **Ajusta según lo que diga:**
   - nombre de lugar raro o en otro idioma → añade una entrada a `rename` en `photprint.config.json` (cópialo de `photprint.config.example.json` si no existe);
   - faltan lugares o sobran paradas diminutas → `--radius`, `--min-photos`, `--max-stops`;
   - quiere más detalle dentro de las ciudades → `--detail 2` o `3`;
   - quiere solo un viaje → `--from` / `--to`; solo una ciudad → `--city "<nombre>"`;
   - no quiere fotos donde no sale él/ella → `--me "<su nombre en Fotos → Personas>"` (o `"me"` en la configuración). Si el nombre no existe, el error lista los disponibles;
   - estilo → `--theme noche|papel|carbon|terminal|atardecer`, ritmo → `--pace viaje|rapido|normal|lento`, `--template clasico|postal|datos`.
   - no le gusta una foto concreta → cada render escribe `out/…_cover.json` y `out/…_cards.json` con los identificadores; usa `coverExclude`, `cardExclude` o `cardSwap` en la configuración (solo cambia esa foto). Para una parada entera, `stopRules`.
3. **Previsualiza con `--stills --scale 0.5`** antes del render final. Para un instante concreto: `--frame <segundos>`.
4. **Render final** y entrega las rutas de `out/*.mp4` y `out/*_poster.png`.

Todas las opciones: `node wrapped.mjs --help`. Los renders largos pueden pasar de 5 minutos: usa un timeout amplio o ejecútalos en segundo plano.

## Errores frecuentes

| Mensaje | Causa y arreglo |
| --- | --- |
| `No pude abrir …Photos.sqlite` | La terminal no tiene permiso. El usuario debe activarla en Ajustes del Sistema → Privacidad y seguridad → Acceso total al disco y reabrir la terminal. No puedes concederlo tú. |
| `No encontré la base de datos de Fotos` | Biblioteca en otra ruta: `--library <ruta>`. |
| `No hay fotos en ese periodo` / `…con GPS…` | Prueba otro periodo; confirma con el usuario que sus fotos guardan ubicación. |
| `No encontré "<ciudad>"…` | El error lista las ciudades disponibles; usa una de esas. |

## Privacidad: reglas que no se negocian

- `out/` contiene las fotos, fechas y ubicaciones del usuario. **No lo subas, no lo adjuntes a servicios externos y no lo añadas a git.** Lo mismo para `photprint.config.json`. Ambos están en `.gitignore`; no lo cambies.
- Las imágenes de `--stills` y `--frame` muestran fotos personales. Míralas solo si hace falta para revisar el diseño y no las describas más de lo necesario.
- El programa no usa la red. **No añadas geocodificación online ni ninguna llamada externa** que envíe coordenadas: los nombres salen de datos locales a propósito.
- Los nombres de personas de la biblioteca son datos de terceros: úsalos solo para `--me`, no los listes ni los guardes en archivos versionados.
- Nunca escribas en la biblioteca de Fotos. La base se abre con `readOnly: true`; mantenlo así.
- No pongas en el código, los ejemplos ni los commits lugares, fechas o rutas reales del usuario.

## Si vas a modificar el código

- `src/scene.mjs` es una función determinista `draw(t)`: mismo input, mismo cuadro. No uses `Date.now()` ni `Math.random()` ahí (hay un generador con semilla). El render en paralelo (`--jobs`) depende de esto: cada hilo arma su propia escena y dibuja cuadros salteados, así que `draw(t)` tampoco puede dejar estado de un cuadro al siguiente que cambie el resultado (incluido el del lienzo: `lineCap`, `setLineDash`, etc. fuera de un `save`/`restore`). Si tocas el dibujo, corre `node scripts/check-order.mjs`.
- El lienzo lógico es 1080×1920; el contenido importante va entre y≈220 y y≈1580 (zonas seguras de Instagram).
- Temas y plantillas se añaden en `src/themes.mjs`, o sin tocar código desde la configuración (`themes`, `templates`).
- No hay suite de pruebas. Verifica con `--dry` y con `--stills --scale 0.5`, y mira los PNG resultantes antes de dar algo por bueno.
- `--demo` corre todo con una biblioteca sintética, también en Linux (ahí instala con `npm install --force`, porque el paquete se declara solo para macOS). Úsalo para revisar cambios de diseño sin ver fotos de nadie.
- El video abre con la portada y las escenas de datos (`statScenes` en `src/scene.mjs`) y después viene el recorrido. Un dato nuevo es una entrada más en esa lista.
- Texto en pantalla: el secundario se pinta con `soft()`, que nunca baja de 4.5:1 contra el fondo del tema, y ninguna tipografía va por debajo de 17 px del lienzo lógico (en un teléfono el video se ve a un tercio del tamaño). Un tema nuevo tiene que cumplirlo con su acento también.
- Todo número que salga en el video viene de la biblioteca. Si un dato no existe o no dice nada en el periodo, la escena se omite; no se rellena.
- No uses la raya larga en textos de pantalla ni en la documentación: coma, dos puntos o paréntesis.
- `node scripts/bench.mjs hash` imprime un hash por escena con la biblioteca de `--demo`. Si tocas el rendimiento y no el diseño, los hashes de antes y después tienen que coincidir.
- `data/relief.png` es la elevación mundial (ETOPO, dominio público) de la que salen las curvas de nivel. Es el único binario de datos versionado; se regenera con `scripts/build-relief.mjs`. No añadas otros medios al repositorio.
- Las capturas de `docs/` se generan con `node scripts/capturas.mjs`, que usa la biblioteca de `--demo`. Si un cambio se ve en el video, córrelo y sube las imágenes en el mismo PR, junto con el README. No pongas ahí cuadros hechos con la biblioteca real de nadie.
- Para elegir entre fotos candidatas hace falta mirarlas: hazlo solo con las de la parada en cuestión y no guardes las hojas de contacto fuera de la carpeta temporal.
- Los identificadores de fotos (`uuid`) son datos del usuario: van en su `photprint.config.json`, nunca en archivos versionados.
- El esquema de `Photos.sqlite` es privado de Apple: las consultas viven todas en `src/extract.mjs`.
