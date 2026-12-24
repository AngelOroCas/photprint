# photprint

**Tu año en coordenadas.** Un "wrapped" en video generado a partir de la metadata de tu biblioteca de Fotos de macOS: un globo terráqueo que salta de lugar en lugar siguiendo dónde tomaste tus fotos. Es mitad álbum y mitad proyecto de datos: mapas con curvas de nivel, la huella de cada ciudad, el color de cada día y la ficha técnica de cada foto, todo dibujado a partir de lo que tu biblioteca ya guarda.

<p align="center">
  <img src="docs/demo.gif" alt="Un tramo del video: el globo al empezar el recorrido, el título de un viaje, la llegada a una parada con sus fotos y su ficha, y el salto al siguiente país" width="300">
</p>

![Seis momentos del video: la portada en mosaico, un dato con su foto, el título de un viaje, una parada con su huella, sus fotos y la ficha de cada una, el cierre con el código de barras del año y la pantalla de créditos](docs/recorrido.jpg)

*Las imágenes de esta página salen de `--demo`, una biblioteca sintética: ninguna es una foto real. Se regeneran con `node scripts/capturas.mjs`.*

Corres un comando y obtienes un MP4 vertical (1080×1920, H.264, 30 fps) listo para Instagram Reels / Stories, un póster PNG y los datos en JSON.

> *English:* photprint turns the metadata of your macOS Photos library into a vertical "year wrapped" video: a globe hopping between the places you photographed, with stats, footprint maps and your best shots. Everything runs locally. Run `node wrapped.mjs --lang en --help`. On-screen video text supports `es` and `en`; the CLI and docs are in Spanish.

## Qué muestra el video

1. **Portada**: un mosaico de doce fotos del periodo con el título encima. Si el programa sabe quién eres (`--me`), alterna paisajes y retratos tuyos.
2. **Tus datos, uno por escena**: fotos tomadas, kilómetros recorridos, lugares (con los tres más fotografiados), el punto más lejos de casa y el día más fotografiado. Cada dato sale con fotos de ese lugar o de ese día. Los que no dicen nada en tu periodo se omiten (por ejemplo, "más lejos de casa" si no saliste de tu ciudad).
3. **El recorrido**: tus paradas en orden cronológico, unidas por arcos de círculo máximo. En cada una: nombre, país, fechas, coordenadas, número de fotos, la **huella** (el trazo de tus fotos, en km, con curvas de nivel de dónde fotografiaste más), un reloj de 24 horas con la hora a la que fotografiaste ahí y tres fotos que nacen del punto del mapa donde las tomaste.
4. **La ficha de cada foto**: su histograma de luz, sus cinco colores dominantes, el lente, la hora, el valor de exposición y la altura del sol en ese instante.
5. **El mapa**: orografía en curvas de nivel, grados en los bordes, barra de escala y, sobre el globo, una aguja por lugar proporcional a sus fotos.
6. **Arriba, durante el recorrido**: histograma de fotos por día, con cada barra del color dominante de ese día y un cursor que avanza.
7. **Zoom por localidades** (opcional, `--detail`): dentro de cada parada entra a los barrios y puntos de interés donde estuviste.
8. **Cierre**: el periodo entero como un código de barras de colores, con kilómetros, vueltas al mundo, países, lugares, fotos y días de viaje.
9. **Créditos**: una pantalla final con el logo, el enlace al repositorio y las marcas de GitHub y Claude (se quita con `--credit ""`).

Todo número que aparece viene de tu biblioteca. Si un dato no existe en tu periodo (por ejemplo, fotos sin ajustes de cámara), esa pieza no se dibuja.

## Privacidad

- **Todo ocurre en tu computadora.** El programa no hace ninguna conexión de red: los mapas, la base de ciudades y las tipografías vienen en los paquetes de npm, y la elevación del terreno viene en el propio repositorio.
- La biblioteca de Fotos se abre en **solo lectura**. No se modifica ni se copia nada de ella.
- Los nombres de lugares salen de dos fuentes offline: una base de ciudades y la geocodificación que Fotos ya guardó en tu biblioteca. Los códigos postales y las direcciones exactas se descartan a propósito.
- Las fotos ocultas y las de la papelera se excluyen.
- **Lo que generas sí contiene datos personales**: el video, el póster y los JSON de `out/` muestran tus fotos, fechas y ubicaciones (y los JSON de fotos, sus identificadores internos). Revísalos antes de publicarlos. `out/` y tu `photprint.config.json` están en `.gitignore`.

## Requisitos

- **macOS** con la app Fotos (la biblioteca local; si usas Fotos en iCloud, es la misma, ya sincronizada).
- **Node.js 24 o superior** (usa el módulo integrado `node:sqlite`).
- Fotos con ubicación: las que no tienen GPS cuentan en los totales pero no aparecen en el mapa.

No necesitas instalar ffmpeg: viene incluido vía `ffmpeg-static`.

## Instalación

```sh
git clone https://github.com/AngelOroCas/photprint.git
cd photprint
npm install
```

### Permiso para leer la biblioteca

Si al correrlo ves un error de permisos, da acceso a tu terminal en
**Ajustes del Sistema → Privacidad y seguridad → Acceso total al disco** (o "Fotos"), y vuelve a abrir la terminal.

## Generarlo con un agente de IA

Si usas un agente de código (Claude Code, Codex, Cursor…), abre una terminal en esta carpeta y pégale esto:

```text
Quiero generar mi video con photprint. Lee AGENTS.md y síguelo:
1. Comprueba los requisitos e instala las dependencias.
2. Corre el análisis en seco de <AÑO o periodo> y enséñame las paradas detectadas.
3. Pregúntame qué nombres corregir y qué estilo y nivel de detalle quiero.
4. Enséñame una previsualización antes del render final.
No subas ni compartas nada de la carpeta out/: tiene mis fotos y ubicaciones.
```

[`AGENTS.md`](AGENTS.md) le explica al agente el flujo, los errores frecuentes y las reglas de privacidad.

## Uso

```sh
node wrapped.mjs                      # el año en curso
node wrapped.mjs --year 2025
node wrapped.mjs --month 2025-07
node wrapped.mjs --week 2025-W30      # semana ISO
node wrapped.mjs --from 2025-07-01 --to 2025-07-15 --title "Verano"
```

Los archivos salen en `out/`:

| Archivo | Qué es |
| --- | --- |
| `wrapped_<periodo>.mp4` | el video |
| `wrapped_<periodo>_poster.png` | el cierre con los datos, para una publicación fija |
| `wrapped_<periodo>.json` | paradas, localidades y estadísticas |
| `wrapped_<periodo>_cover.json` | las fotos del mosaico de portada, por fila y columna |
| `wrapped_<periodo>_cards.json` | las fotos de cada parada |

El nombre incluye las variantes que uses (`_d2`, `_papel`, `_postal`, `_viaje`, ciudad…), así que no se pisan entre sí. Los dos últimos JSON sirven para [cambiar fotos concretas](#afinar-las-fotos).

### Flujo recomendado

```sh
node wrapped.mjs --year 2025 --dry                    # 1. revisa las paradas detectadas (segundos)
node wrapped.mjs --year 2025 --stills --scale 0.5     # 2. un PNG por escena para revisar el diseño
node wrapped.mjs --year 2025                          # 3. render final (unos minutos)
```

Para probar sin tocar tu biblioteca, o en otro sistema: `node wrapped.mjs --demo --stills --scale 0.5`.

## Opciones

### Periodo

| Opción | Ejemplo | |
| --- | --- | --- |
| `--year` | `2025` | año completo (por defecto, el actual) |
| `--month` | `2025-07` | un mes |
| `--week` | `2025-W30` | una semana ISO |
| `--from` / `--to` | `2025-07-01` | rango libre, inclusivo |

### Enfoque y detalle

| Opción | |
| --- | --- |
| `--city "lisboa"` | Solo una ciudad del periodo. El video baja a escala de barrios y el periodo se recorta a los días que estuviste ahí. Si el nombre no coincide, te lista las ciudades disponibles. |
| `--detail 1` | Solo paradas (por defecto). |
| `--detail 2` | Además, zoom a hasta 3 localidades en cada parada nueva con suficientes fotos. |
| `--detail 3` | Hasta 5 localidades, también en los regresos a un lugar. |

### Estilo

| `--theme` | |
| --- | --- |
| `noche` | azul noche, ámbar y crema; títulos en serif (por defecto) |
| `papel` | atlas impreso: papel, tinta, bermellón y mar azul |
| `carbon` | casi negro, con grano de película y viñeta; títulos en grotesca (Space Grotesk). El acento y el halo del globo toman el color dominante de tus fotos de cada lugar |
| `terminal` | fósforo verde, todo monoespaciado |
| `atardecer` | ciruela, coral y oro |

| `--template` | |
| --- | --- |
| `clasico` | huella + 3 fotos (por defecto) |
| `postal` | fotos grandes, sin huella |
| `datos` | sin fotos: huella panorámica |

| `--pace` | |
| --- | --- |
| `normal` | cada parada con su tiempo (por defecto) |
| `viaje` | fluye: las paradas de paso duran poco y las de muchas fotos se quedan más, la cámara sigue avanzando hacia el siguiente destino, y cada salida de casa se presenta como un viaje con su título y sus fechas |
| `rapido` | todo el recorrido a 0.65× |
| `lento` | todo el recorrido a 1.35× |

`--no-photos` quita las fotos con cualquier plantilla. `--no-wrapped` (o `"wrapped": false` en la configuración) quita la portada y los datos del inicio: el video empieza directo en el recorrido.

### Que en las fotos con gente salgas tú

```sh
node wrapped.mjs --year 2025 --me "Ana"
```

Con `--me` (o `"me"` en la configuración), una foto con personas en primer plano solo se usa si entre ellas estás tú; los paisajes y las fotos sin gente siguen entrando. El nombre es el que te pusiste en **Fotos → Personas**. Se apoya en el reconocimiento que Fotos ya hizo en tu Mac: el programa no analiza caras. La gente pequeña al fondo (caras de menos de ~5% de la imagen) no cuenta como "foto con personas".

![La misma parada en los cinco temas](docs/temas.jpg)

*De izquierda a derecha: `noche` · `papel` · `carbon` · `terminal` · `atardecer`.*

### Paradas

| Opción | Por defecto | |
| --- | --- | --- |
| `--radius <km>` | automático | radio para agrupar fotos en un "lugar" |
| `--min-photos <n>` | 3 | fotos mínimas para contar una parada |
| `--max-stops <n>` | 24 | tope de paradas con radio automático |

### Video y salida

| Opción | Por defecto | |
| --- | --- | --- |
| `--duration <seg>` | automático | duración total objetivo, con la portada y los datos incluidos (unos 17 s en un año con viajes) |
| `--fps <n>` | 30 | |
| `--scale <f>` | 1 | `0.5` = borrador rápido a media resolución |
| `--jobs <n>` | auto | hilos que dibujan cuadros en paralelo (por defecto tus núcleos menos dos, máximo 6); `1` = sin paralelismo. También `"jobs"` en la configuración |
| `--title <txt>` | el periodo | título grande |
| `--credit <txt>` | `github.com/AngelOroCas/photprint` | marca de agua del cierre y pantalla final de créditos (logo de photprint, enlace al repositorio y las marcas de GitHub y Claude); `--credit ""` quita ambas |
| `--lang es\|en` | `es` | idioma de los textos del video |
| `--out <dir>` | `./out` | |
| `--library <ruta>` | `~/Pictures/Photos Library.photoslibrary` | otra biblioteca |
| `--dry` | | solo analiza e imprime las paradas |
| `--stills` | | un PNG por escena en vez del video |
| `--frame <seg>` | | un solo cuadro |
| `--demo` | | usa una biblioteca sintética en vez de la tuya: sirve para probar temas y plantillas, y funciona en cualquier sistema |

## Configuración

Copia el ejemplo y edítalo; las opciones de la línea de comandos tienen prioridad.

```sh
cp photprint.config.example.json photprint.config.json
```

```jsonc
{
  "lang": "es",
  "theme": "noche",
  "template": "clasico",
  "detail": 1,
  "pace": "normal",
  // marca de agua del cierre y pantalla de créditos ("" para quitarlas)
  "credit": "github.com/AngelOroCas/photprint",
  // tu nombre en Fotos → Personas: las fotos con gente solo se usan si sales tú
  "me": "Ana",
  // corrige o traduce nombres de lugares (ciudades y localidades)
  "rename": { "Lisbon": "Lisboa" },
  // opcional: fija dónde es "casa" (si no, se deduce de tus últimos 12 meses de fotos)
  "home": { "lat": 0.0, "lon": 0.0 },
  // opcional: temas y plantillas propios
  "themes": { "mio": { "base": "noche", "accent": [120, 220, 255], "hot": [255, 90, 160] } },
  "templates": { "mia": { "footprint": "box", "cards": "large" } }
}
```

También puedes fijar ahí `"library"`, `"out"`, `"radius"`, `"minPhotos"`, `"maxStops"` y `"duration"`, que equivalen a las opciones del mismo nombre.

Un tema propio hereda de `base` y sobreescribe lo que quieras; las claves disponibles están en [`src/themes.mjs`](src/themes.mjs) (`bg`, `text`, `accent`, `hot`, `ocean`, `land`, `coast`, …; añade `"mono": true` para títulos monoespaciados). Una plantilla combina `footprint` (`box`, `wide`, `none`) y `cards` (`small`, `large`, `none`).

## Los datos en pantalla

Además de las paradas y los kilómetros, el video dibuja con la metadata de las propias fotos:

- **Ficha de análisis** bajo cada foto: su histograma de luz, sus cinco colores dominantes, el lente (`0.5×`, `1×`, `5×`) y una línea con la hora local, el valor de exposición (EV: 15 es sol pleno, 3 una calle de noche) y la altura del sol sobre el horizonte en ese instante y lugar.
- **Histograma cromático**: cada barra de la cabecera lleva el color dominante de la mejor foto de ese día, y en el cierre el periodo entero queda como un código de barras.
- **Reloj de cada parada**: un dial de 24 horas (medianoche arriba) con la hora a la que fotografiaste ahí.
- **Relieve de fotos**: curvas de nivel de la densidad de fotos en la huella de cada parada (y sobre el mapa cuando el encuadre está cerca), como un mapa topográfico donde las cumbres son los sitios en que más fotografiaste.
- **Torres**: sobre el globo, cada lugar visitado levanta una aguja proporcional a sus fotos.
- **Instrumentos de mapa**: grados de latitud y longitud en los bordes y una barra de escala en cada parada.
- **Orografía en curvas de nivel**: la tierra lleva isolíneas de altitud trazadas con líneas nítidas, como un mapa topográfico (cada 1000 m de lejos; cada 500, 250 y 125 m al acercarse). No busca precisión: el dato resuelve unos 11 km.
- **Nota de método** al empezar el recorrido: cuántas fotos, cuántas con GPS y el radio con el que se agrupan las paradas.

Si la biblioteca no guarda un dato (por ejemplo, fotos sin ajustes de cámara), esa pieza no se dibuja.

## Afinar las fotos

Las fotos se eligen solas, pero hay cinco formas de intervenir, de la más general a la más puntual.

### Favoritas

Las fotos se eligen con los puntajes que Fotos calcula (estética y curación; miden factura técnica, no significado). **Las favoritas tienen prioridad**: marca como favorita en Fotos la que quieras ver en una parada y vuelve a generar. Las que Fotos puntúa casi en cero (documentos, códigos, tomas fallidas) y las casi negras se dejan fuera.

### Paisajes y retratos

Si le dices quién eres (`--me` o `"me"`), las fotos se reparten mitad paisajes (sin caras) y mitad retratos tuyos de cuerpo entero o casi, alternando. Las selfies y los primeros planos solo entran si en esa parada no hay otra cosa. En el mosaico de la portada eso forma un damero de paisajes y retratos. Sin `--me` se eligen solo por puntaje. Las fotos casi negras se descartan si hay otra opción.

### Cambiar una foto de la portada

Cada render escribe `out/wrapped_<periodo>_cover.json` con las fotos del mosaico de portada (fila, columna e identificador). Para cambiar una casilla, copia su identificador a `coverExclude` en tu configuración:

```jsonc
"coverExclude": ["<uuid de la foto>"]
```

Solo cambia esa casilla: entra otra foto del mismo tipo (paisaje o retrato), del mismo lugar si la hay y de otro momento, para que no sea su gemela.

### Cambiar una foto de una parada

Cada render escribe también `out/wrapped_<periodo>_cards.json` con las fotos de cada parada. Con sus identificadores puedes hacer dos cosas en tu configuración, y en ambos casos el resto del video queda igual:

```jsonc
"cardExclude": ["<uuid>"],                 // fuera esta foto: entra otra del mismo tipo, de esa parada y de otro momento
"cardSwap": { "<uuid actual>": "<uuid>" }  // esta foto por esta otra, la que tú elijas del periodo
```

### Reglas por parada

Para afinar las fotos de una parada concreta sin afectar al resto, añade `stopRules` a tu configuración (requiere `"me"`):

```jsonc
"stopRules": [
  // en la parada de Lisboa que incluye ese día: nada de fotos en pareja, mejor las grupales
  { "place": "Lisboa", "on": "2025-07-04", "avoidPairs": true, "preferGroups": true }
]
```

| Clave | |
| --- | --- |
| `place` | nombre de la parada tal como sale en `--dry` (opcional) |
| `on` | un día dentro de esa visita, `AAAA-MM-DD` (opcional; distingue visitas repetidas al mismo lugar) |
| `avoidPairs` | descarta las fotos con exactamente dos personas |
| `avoidPortraits` | descarta las fotos en las que sales tú: esa parada se cuenta solo con paisajes |
| `preferGroups` | da prioridad a las fotos con tres o más personas en las que sales tú |
| `preferSolo` | da prioridad a las fotos en las que sales solo tú |

Las fotos preferidas se toman de momentos distintos (al menos 10 minutos entre sí) para no repetir la misma escena.

## Cómo funciona

| Archivo | Papel |
| --- | --- |
| [`wrapped.mjs`](wrapped.mjs) | CLI: lee opciones, orquesta y manda los cuadros a ffmpeg |
| [`src/extract.mjs`](src/extract.mjs) | lee `Photos.sqlite`: fecha, zona horaria, GPS, puntajes, miniaturas y la jerarquía de lugares de cada foto |
| [`src/stops.mjs`](src/stops.mjs) | agrupa fotos en lugares, arma las paradas cronológicas y sus localidades, y les pone nombre |
| [`src/period.mjs`](src/period.mjs) | periodos y formato de fechas |
| [`src/themes.mjs`](src/themes.mjs) | temas y plantillas |
| [`src/scene.mjs`](src/scene.mjs) | la escena: una función determinista `draw(t)` que pinta el cuadro del segundo `t` |
| [`src/logos.mjs`](src/logos.mjs) | los trazados de las marcas de la pantalla de créditos |
| [`data/relief.png`](data/relief.png) | elevación mundial a 0.1°, de la que salen las curvas de nivel |
| [`scripts/build-relief.mjs`](scripts/build-relief.mjs) | regenera ese archivo a partir de ETOPO |
| [`src/render.mjs`](src/render.mjs) | codifica los cuadros con ffmpeg: H.264 con color BT.709, y el `.mp4` solo aparece si el render terminó bien. Con `--jobs` mayor que 1 reparte los cuadros entre hilos |
| [`src/render-worker.mjs`](src/render-worker.mjs) | un hilo de render: arma su copia de la escena y dibuja los cuadros que le piden |
| [`src/demo.mjs`](src/demo.mjs) | la biblioteca sintética de `--demo`: fotos pintadas, lugares conocidos y ajustes de cámara inventados |
| [`src/geo.mjs`](src/geo.mjs) | geometría esférica y easing |
| [`scripts/bench.mjs`](scripts/bench.mjs) | mide ms por cuadro y saca un hash por escena, para comprobar que una optimización no cambió el dibujo |
| [`scripts/capturas.mjs`](scripts/capturas.mjs) | regenera las imágenes de `docs/` que salen en esta página |
| [`scripts/check-order.mjs`](scripts/check-order.mjs) | comprueba que un cuadro sale igual sin importar qué cuadros se dibujaron antes, que es lo que necesita el render en paralelo |

1. **Extracción.** Una consulta de solo lectura por periodo. Las horas se manejan como "hora de pared" de donde se tomó cada foto.
2. **Paradas.** Agrupación espacial por radio (automático: amplio para un año, de barrio para una ciudad) y luego rachas cronológicas. Las fotos sueltas (la ventanilla del avión) se descartan.
3. **Nombres.** Ciudad más relevante y cercana según una base offline; a escala fina, el lugar más pequeño que cubre a la mayoría de las fotos según la jerarquía que guarda Fotos.
4. **Selección de fotos.** Por parada, las mejor puntuadas de momentos distintos; con `--me`, mitad paisajes y mitad retratos de cuerpo entero.
5. **Análisis.** De cada foto elegida se mide el histograma y la paleta sobre su miniatura, y se calculan el valor de exposición y la altura del sol con sus ajustes de cámara, su hora y sus coordenadas.
6. **Render.** Proyección ortográfica con `d3-geo` sobre un canvas de Skia; las curvas de nivel se trazan cuadro a cuadro leyendo la elevación bajo cada punto de la pantalla. Cada cuadro se entrega crudo a ffmpeg. Como `draw(t)` es determinista, los cuadros se dibujan en varios hilos y se entregan en orden: el video es el mismo que con un solo hilo.

## Limitaciones conocidas

- Solo macOS y solo la biblioteca de Fotos de Apple (no carpetas sueltas ni Google Fotos).
- El esquema de `Photos.sqlite` no es público y puede cambiar entre versiones de macOS. Desarrollado y probado en una sola máquina.
- A escala de calle el mapa base solo tiene línea de costa (no calles): la forma de la ciudad la dibujan tus propias fotos y los anillos de distancia dan la escala.
- La orografía es aproximada: el dato resuelve unos 11 km, suficiente para cordilleras y valles, no para un cerro.
- "Retrato de cuerpo entero" se deduce de las proporciones que Fotos guarda de tu cara y tu cuerpo: no distingue una selfie frente a un espejo de un retrato normal. Para esos casos están `cardExclude` y `cardSwap`.
- La altura del sol usa fórmulas de baja precisión (error de fracciones de grado).
- Los nombres de localidades vienen en el idioma en que Fotos los guardó; usa `rename` para ajustarlos.
- El video no lleva audio: la música se agrega al publicar.
- Si la biblioteca tiene "Optimizar almacenamiento", funciona igual: se usan las miniaturas locales.

## Solución de problemas

| Problema | Qué hacer |
| --- | --- |
| `No pude abrir …Photos.sqlite` | Falta el permiso de Acceso total al disco para tu terminal. |
| `No encontré la base de datos de Fotos` | Tu biblioteca está en otra ruta: usa `--library`. |
| `No hay fotos con GPS en ese periodo` | Las fotos de ese rango no tienen ubicación. |
| Demasiadas o muy pocas paradas | Ajusta `--radius`, `--min-photos` o `--max-stops`. |
| No me gusta una foto concreta | Mira `out/…_cover.json` o `out/…_cards.json` y usa `coverExclude`, `cardExclude` o `cardSwap` ([Afinar las fotos](#afinar-las-fotos)). |
| Sale una foto donde no estás tú | Usa `--me "<tu nombre en Fotos>"`; si aun así aparece, esa cara no está asignada a nadie en Fotos → Personas. |
| Un lugar tiene un nombre raro | Añádelo a `rename` en tu configuración. |
| Tarda mucho | Itera con `--stills --scale 0.5`; el render final con `--detail 2` puede tomar varios minutos. Si la máquina se queda sin memoria, baja `--jobs`. |

## Créditos

- Mapas: [world-atlas](https://github.com/topojson/world-atlas) (Natural Earth, dominio público).
- Ciudades: [all-the-cities](https://github.com/zeke/all-the-cities) (datos de GeoNames, CC BY 4.0).
- Elevación: [ETOPO](https://www.ncei.noaa.gov/products/etopo-global-relief-model) de NOAA NCEI (dominio público).
- Tipografías: Instrument Serif, Space Grotesk y JetBrains Mono (SIL Open Font License), vía Fontsource.
- Iconos de la pantalla de créditos: [Simple Icons](https://simpleicons.org) (CC0).
- Render: [@napi-rs/canvas](https://github.com/Brooooooklyn/canvas), [d3-geo](https://github.com/d3/d3-geo), [ffmpeg-static](https://github.com/eugeneware/ffmpeg-static).

## Datos

La elevación de `data/relief.png` viene de [ETOPO](https://www.ncei.noaa.gov/products/etopo-global-relief-model) (NOAA NCEI), de dominio público, reducida a 0.1°. `scripts/build-relief.mjs` explica cómo regenerarla. Las costas y fronteras son de Natural Earth vía `world-atlas`.

Las marcas de GitHub y Claude de la pantalla de créditos son de GitHub, Inc. y Anthropic, PBC; se usan solo para indicar dónde vive el código y con qué se hizo (trazados de Simple Icons, CC0).

## Licencia

[MIT](LICENSE) © AngelOroCas. Los datos y tipografías de terceros conservan sus propias licencias (ver Créditos).
