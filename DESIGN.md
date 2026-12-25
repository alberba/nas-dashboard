# Diseño de hub.

Dirección visual de la interfaz: **panel de estado dentro de la identidad del hub**. Información operativa densa (tablas, franjas de estado, listas de acciones y eventos) servida con la barra lateral, la tipografía y la paleta que ya tiene la aplicación.

Referencia visual: lienzo «hub. Mantenimiento», fila «B adaptada al hub» (privado, del autor): https://claude.ai/artifact/Jj3E5Gi9UgpcjgahxyM7yR

Este documento manda sobre el lienzo cuando discrepen. Lee también `CODING_STANDARD.md` antes de tocar textos o tests.

## Principios

1. **Primero el estado, después el detalle.** Mantenimiento abre con una franja que responde «¿va todo bien?» sin desplazarse; Inicio, con «Necesita tu atención»; Recursos, con las cifras de sus tarjetas; Avisos, con las incidencias abiertas. El detalle va debajo.
2. **Filas para lo que se repite.** Un contenedor, una release, una PR o un archivo es una fila de tabla. Los paneles agrupan secciones. Excepciones: las tarjetas con gráfica de Inicio y Recursos, una por medida, con su cifra y su evolución; y las fichas de Aplicaciones, que son accesos y no datos.
3. **Cada acción, junto a lo que afecta.** Las acciones de un contenedor van en su fila; las globales, en la lista «Acciones». Nada de barras de botones sueltas.
4. **El color nunca va solo, y lo que va bien no lo gasta.** Un estado lleva siempre texto. El punto y el color se reservan para lo que pide atención; en verde solo queda el punto de cada contenedor y de cada host.
5. **Lo destructivo pide confirmación explícita.** Eliminar exige escribir el nombre; merge y rollback, passkey. Nunca se reintenta solo.
6. **Sin consola.** El hub muestra logs y ejecuta comandos fijos; jamás abre una shell.
7. **Poco ruido inicial, en todas las páginas: cifra y gráfica en reposo; el detalle al pasar, enfocar, tocar o desplegar.** Lo que se ve al pasar el ratón se alcanza también con teclado y con el dedo.

## Tokens

Los colores existen ya en `src/app/globals.css` (`:root`). No se añaden tonos nuevos salvo los neutros de esta tabla.

| Token | Valor | Uso |
| --- | --- | --- |
| `--bg` | `oklch(21.9% 0.005 75)` | Fondo de página, campos de texto |
| `--side` | `oklch(20.1% 0.005 75)` | Barra lateral |
| `--panel` | `oklch(25.1% 0.005 75)` | Paneles |
| `--panel2` | `oklch(28.7% 0.006 75)` | Elemento seleccionado, botón secundario |
| `--line` | `oklch(31.6% 0.007 75)` | Segmento o filtro activo |
| `--ctrl-line` | `oklch(39% 0.01 75)` | Bordes de controles |
| `--row-line` *(nuevo)* | `oklch(28.5% 0.006 75)` | Separador entre filas, segmentos de franja y secciones de un panel |
| `--row-hover` *(nuevo)* | `oklch(27% 0.006 75)` | Hover de fila |
| `--code-bg` *(nuevo)* | `oklch(17.5% 0.004 75)` | Visor de logs y registro |
| `--text` / `--soft` / `--muted` | existentes | Texto principal / secundario / etiquetas y metadatos |

### Semántica del color

| Token | Significa | Ejemplos |
| --- | --- | --- |
| `--accent` | Acción disponible, actualización, en curso | botón primario, pastilla `v1.104.7 · #94`, `desplegando` |
| `--gain` | Sano, correcto, completado | `sana`, `Correcta`, `Conectado`, pin de seguridad aplicado |
| `--loss` | Fallo o acción destructiva | `falla · 12 min`, `Fallida · restaurada`, Eliminar, Reiniciar NAS |
| `--peach` | Requiere atención, retenido, vigilar | `v3.0.0 retenida`, `requiere Worker`, disco `Vigilar` |
| `--lilac` | Informativo o decisión del Operador | `huérfano`, `retenido` por ti, reinicio pendiente |
| `--muted` | Detenido, sin dato | `detenido · 41 d`, `—` |

Barras de progreso y rellenos de gráficas usan el color de su serie.

## Tipografía

- **Inter** para todo, dibujada al 97 % (`size-adjust`) porque es más ancha de lo que pide la interfaz. Cuerpo en peso 500; controles 650; énfasis 700. La fuente se declara hasta 700: no hay pesos mayores.
- **Unbounded** solo para la marca `hub.`, el `h1` de página y los títulos de acceso y de diálogo. `h1`: `23px` (móvil `19px`), peso 650, `letter-spacing: -0.05em`.
- Títulos de panel (`h2`): Inter `14–15px`, peso 700.
- Cifras grandes: Inter, peso 650, `letter-spacing: -.035em`, con la unidad más pequeña y en `--muted`.
- Etiquetas: sin mayúsculas ni espaciado, en `--muted` y peso 500. Claves de la franja, `13px`; cabeceras de tabla, `12px`.
- Cifras siempre con `font-variant-numeric: tabular-nums`. Formato español: `21,8 GB`, `12,4 %`, `52 °C`.
- **Monoespaciada solo** para referencias de imagen, rutas del checkout, nombres de variables de entorno y logs. Nunca para cifras, versiones cortas ni nombres de servicio.

## Estructura de página

```
┌ sidebar 216px ┬──────────────────────────────────────────────┐
│ hub.          │ H1 Unbounded       [Buscar o ejecutar] [avisos] │
│ navegación    │ herramientas de la vista (solo si las tiene)    │
│               │ ┌ franja de estado (Mantenimiento) ───────────┐ │
│               │ └─────────────────────────────────────────────┘ │
│ NAS-HOME      │ ┌ columna principal ─────┐ ┌ columna lateral ┐ │
│ Apps          │ │ tabla(s)               │ │ Acciones        │ │
│ perfil · salir│ │                        │ │ Eventos         │ │
└───────────────┴─┴────────────────────────┴─┴─────────────────┴─┘
```

- El marco es el mismo en todas las vistas. Contenedor: `max-width: 1360px`, padding `22px` arriba, `16–36px` a los lados y `48px` abajo. Separación entre bloques: `16px`.
- Columnas: principal `flex: 999 1 620px`, lateral `flex: 1 1 288px`, ambas `min-width: 0`, dentro de un `flex-wrap`. En pantallas estrechas la lateral cae debajo sin media queries.
- Barra superior: el `h1`, el buscador y los avisos en una línea, sin borde. No hay migas, fecha ni «Última actualización».
- El chip «Sin conexión» aparece solo cuando falta la conexión; tenerla es lo normal y no se anuncia.
- Los controles propios de la vista (host, sección, periodo, raíz, categoría) van en una fila debajo de la barra superior.
- La barra lateral muestra abajo los hosts, cada uno con su punto y su estado, y después el perfil con «Cerrar sesión». Mantenimiento lleva un contador de incidencias abiertas, en `--loss` si alguna es crítica.

## Componentes

### Franja de estado
Un único panel con segmentos en fila (`flex-wrap`), separados por `--row-line`. Cada segmento: etiqueta, valor (`15px`, peso 650, con punto **solo si pide atención**) y una línea secundaria opcional (`12px`, `--muted`), que nunca explica qué es el dato. Un segmento que lleva a otra página es un enlace. Entre 5 y 8 segmentos.

### Panel
Fondo `--panel`, sin borde, radio `16px`. Cabecera de `50px` mínimo con el `h2` a la izquierda (y un contador en `--muted`) y a la derecha los controles. La cabecera no lleva línea propia. El contenido llega al borde del panel: las tablas no llevan margen propio. Un panel nunca contiene otro y no lleva frases que expliquen lo que ya se ve.

### Fila desplegable
Para el detalle que no hace falta en reposo (hardware, discos, incidencias): una línea de `46px` con nombre, valor resumen a la derecha y un chevron. El valor va en `--muted`; toma color y punto solo si pide atención. Es un `<details>`, así que funciona con teclado y con el dedo.

### Tabla
- Filas de `46px`, separadas por `--row-line`; hover `--row-hover`.
- Primera y última columna con `18px` de padding lateral para alinear con la cabecera del panel.
- Cabeceras con el estilo de etiqueta. La columna de acciones tiene cabecera solo para lectores de pantalla.
- Cifras alineadas a la derecha.
- Envuelta en una caja `overflow-x: auto` con `min-width` en la tabla: en móvil se desplaza la tabla, no la página.
- Con ratón, las acciones de la fila esperan tras un «⋯» y aparecen al pasar o enfocar. Se quedan a la vista la que está abierta (logs) y la que conviene hacer (actualizar). En táctil se ven siempre.
- Una fila puede **expandirse en línea** (release retenida): el botón de la primera celda lleva `aria-expanded`, la fila se tiñe con `--peach` muy suave y la fila siguiente ocupa todas las columnas con el detalle y su formulario.

### Punto de estado
`7px`, `currentColor`. Siempre acompañado de texto. Primera columna de las filas de contenedor.

### Pastilla de actualización
Etiqueta sin borde, fondo `--accent` al 12 % y texto `--accent`: `actualización · #PR`. Es un enlace a la PR en la sección Despliegues.

### Versión y actualización de la imagen
La columna **Versión** muestra `org.opencontainers.image.version` o, si no existe, la etiqueta de la imagen cuando no es flotante. Sin dato, `—`. En móvil la versión pasa a la línea secundaria de la fila.

Cuando el digest del registro no coincide con el local, junto a la versión aparece la etiqueta `nueva` y la acción `Actualizar` se tiñe de `--accent`. La acción abre el diálogo de acción sensible con las advertencias (reinicio del servicio, descarga de la imagen y falta de reversión automática) y exige marcar que se han leído antes de confirmar. Un resultado incierto queda pendiente y nunca se repite solo.

### Enlace al servicio
El nombre del contenedor es un enlace externo cuando el agente declara una página (`hub.url` o una regla `Host(…)` de Traefik) o cuando el catálogo de Aplicaciones lo asigna a un subdominio. Sin página conocida, el nombre queda como texto: el hub no inventa enlaces.

### Etiquetas de estado
Texto en su color semántico, sin caja: `patch`, `requiere Worker`, `Retenida`, `Fallida · restaurada`. Solo las que van junto a un nombre (`huérfano`, `nueva`) llevan fondo suave de su color y radio `6px`.

### Progreso de actualización
Seis fases con etiquetas compactas en este orden fijo: **PR · Merge · CI en main · Release · Desplegando · Salud**. Hechos en `--soft`, actual en `--accent`, fallo en `--loss`, pendientes en `--muted`. Cada fase lleva nombre y detalle visibles. El registro de despliegue no certifica salud actual: mientras el contrato no exponga vigencia y cobertura de la muestra, la fase de salud completada se presenta como «Sin confirmar», sin verde de éxito. Los fallos y estados de arranque siguen mostrándose.

### Lista de acciones
Panel con filas-botón de `44px`: etiqueta y, a la derecha, atajo de teclado (`kbd`). Sin iconos. Las destructivas, en `--loss`. Orden: desplegar, comprobar salud, reconectar apps, copia, limpiar, reiniciar NAS.

### Feed de eventos
Hora y texto, filas separadas por `--row-line`; el texto toma color solo si falló o está pendiente. Solo eventos del día.

### Controles segmentados y filtros
- Segmentados (sección, host, raíz, periodo): contenedor `--panel` sin borde, radio `12px`; opción activa `--line`, radio `9px`; `aria-pressed` o `aria-current`.
- Filtros: solo texto en `--muted`; el activo, con fondo `--line`. Muestran el recuento.

### Botones
- Primario: `--accent` con texto `--side`, peso 700. Uno por zona como máximo.
- Secundario: `--panel2` sin borde. Fantasma: sin fondo.
- Todos: `36px` de alto y radio `9px`; con el dedo, `44px`. El acceso conserva sus botones de `44px`.
- Botón de icono: `44×44px`, radio `12px`, `aria-label` con verbo y objeto (`Reiniciar bazarr`).

### Buscador global
En la barra superior, campo de `270px` con icono de lupa, «Buscar o ejecutar» y `Ctrl K`; en móvil queda solo el icono. Busca contenedores y ejecuta acciones de la lista.

### Visor de logs y registro
Fondo `--code-bg`, monoespaciada `12px`, interlineado `1.75`, `role="log"`. Hora en `--muted`; nivel o mensaje coloreado por gravedad (`ERROR` `--loss`, `WARN` `--peach`). Controles: filtrar, número de líneas, en vivo (`aria-pressed`), pausar (solo en vivo), actualizar y descargar. Las líneas largas se desplazan dentro del visor; nunca ensanchan la tabla.

### Formularios de ajustes
Etiqueta con el nombre de la variable en monoespaciada, campo de `44–46px`, ayuda debajo. Los secretos son `type="password"` y llevan la nota «se escribe en .env y no se vuelve a mostrar». Si hay pasos manuales, casilla «He leído los pasos manuales» antes del botón primario.

### Diálogos de confirmación
Icono en su color, título en Unbounded `21px`, lista de consecuencias con iconos (✓ `--gain`, ⚠ `--peach`), y botones a la derecha: Cancelar (fantasma) y la acción.
- **Merge y desplegar, rollback**: botón «Confirmar con passkey».
- **Eliminar**: escribir el nombre exacto habilita el botón destructivo.
- **Rollback**: avisa de que no deshace migraciones de base de datos.

### Gráficas
Estilo Beszel sobre los tokens del hub: curvas suaves, escala automática con ticks «bonitos» etiquetados a la izquierda (4–5 líneas guía en `--line`) y 3–7 marcas temporales abajo, según el ancho, en `--muted`. El área se rellena con un degradado de su serie hacia el fondo, con línea de `2px`. Al pasar el ratón —o con ←/→ sobre la gráfica enfocada— aparecen la línea guía, un punto por serie y una tarjeta oscura anclada a la posición: fecha, filas ordenadas de mayor a menor con pastilla de color, nombre y valor, y una fila `Total` separada si la gráfica es apilada. El apilado (capas al 34 % con línea de `1,4px`, la serie mayor abajo) se usa solo cuando las series suman un total: contenedores, red entrada+salida y disco lectura+escritura. Con más de seis series —los contenedores— la paleta es espectral `hsl` por rango (la mayor en rojo, barriendo el espectro); el color nunca va solo porque la tarjeta siempre nombra cada serie. Sin datos en el periodo no se dibuja escala. Selector de periodo `1h · 6h · 24h · 7d · 30d`. `role="img"` con una descripción de lo que muestra.

### Tarjetas con gráfica de Recursos
Una por medida: título, cifra actual y su historial con ejes. Si la medida tiene varias series, cada una lleva su punto, su nombre y su valor junto a la cifra, y hace de leyenda. La media y el pico aparecen al pasar o enfocar (en táctil, siempre). Sin conexión, las cifras pasan a `--muted`: son la última muestra, no el presente.

### Tarjetas con gráfica de Inicio
En reposo, solo título, cifra y gráfica: sin ejes, leyenda ni media. La gráfica llega a los bordes de la tarjeta. El área se rellena con un degradado de su propia serie hacia el fondo y la línea puede llevar un halo de ese color; los halos solo se permiten aquí. **Lo habitual** (la banda del rango usual a esa hora) se dibuja solo en CPU y Memoria: Red y Discos van a ráfagas y una banda ahí no dice nada.

## Vocabulario de estados

Usar siempre estas palabras para que todas las páginas digan lo mismo:

| Objeto | Estados |
| --- | --- |
| Contenedor | `Activo`, `Detenido`, `sana`, `falla · N min`, `huérfano`, `protegido`, `desplegando vX` |
| Release | `Instalada`, `Retenida`, `Correcta`, `Fallida · restaurada`, `Sin reinicios` |
| PR de Renovate | `patch` / `minor` / `major`, `automerge`, `requiere Worker`, `esperando merge` |
| Automatismos | `Activo`, `Pausado`, `hace N min`, `próxima en N min` |
| Disco (SMART) | `Correcto`, `Vigilar`, `Fallo` |
| Pin de seguridad | `pin · CVE HIGH`, `retenido`, `revisar` |

## Páginas

| Página | Franja | Columna principal | Columna lateral |
| --- | --- | --- | --- |
| Inicio | Sin franja | Necesita tu atención · Almacenamiento · Recursos (CPU, Memoria, Red, Discos) · Cambios en una semana · Disponibilidad | — |
| Recursos | — | A ancho completo: tarjetas de CPU, Memoria, Red, Discos, Carga, Latencia y Almacenamiento · Contenedores. Debajo: Volúmenes · Hardware (procesador, memoria, red, discos, RAID y sistema, desplegables) | Temperaturas |
| Mantenimiento · Estado | Release, seguidor, seguridad, copia, VPN, reinicio, Docker | Contenedores (filtros: Todos, Actualizaciones, Problemas, Detenidos) | Acciones · Eventos de hoy · Discos |
| Mantenimiento · Despliegues | Plantilla registrada, despliegue automático, releases bloqueadas, comparaciones de seguridad, versiones fijadas | Candidatos de seguridad: lista y detalle · Actividad expandible (propuestas del repositorio, progreso, releases y registro) · Versiones fijadas expandibles | El detalle de la comparación ocupa la columna principal; no hay una columna secundaria de seguridad |
| Archivos | — | Ruta + contenido de la carpeta | Papelera |
| Aplicaciones | — | Fichas de acceso con filtro por categoría; el estado del servicio, solo si no funciona | — |
| Ajustes | — | Cuándo avisarte (una fila por umbral; «Guardar» se activa al cambiar algo) | Passkeys · Avisos en este dispositivo |
| Avisos | — | Abiertas (gravedad, detalle, tiempo y acciones) · Resueltas (una línea cada una, 10 y «Ver más») | Acciones recientes · Resumen diario |

Mantenimiento lleva bajo la barra superior el selector de host (`NAS-HOME` / `Apps`): todo el contenido de la página es del host elegido.

**Estado** no repite el detalle de las automatizaciones ni los pins: la franja ya responde si el host está sano y el detalle vive en Despliegues. Si una unidad del sistema falla, aparece un aviso plegable entre la franja y los contenedores; las unidades que funcionan no ocupan espacio. La tabla de contenedores muestra nombre, estado, versión y acciones: la imagen y el consumo de CPU/RAM pertenecen a Recursos.

**Avisos** guarda las entregas, el inventario y los episodios inhibidos dentro de cada incidencia. La que llega por un enlace se abre sola y recibe el foco.

**Despliegues** muestra el panel de bloqueos solo cuando hay un bloqueo; sin él, la franja del seguidor lo dice en una línea. Cada PR de Renovate es una fila con tipo, servicios, estado y su acción de fusionar, que solo aparece cuando el CI es correcto.

## Móvil

- La marca, el perfil y «Cerrar sesión» quedan en una fila; debajo, la navegación principal con desplazamiento horizontal. Los hosts no se muestran.
- Los segmentados ocupan todo el ancho (rejilla de columnas iguales).
- La franja de estado se convierte en una rejilla de 2 columnas.
- Las tablas se convierten en **filas compactas** de `56px`: punto, nombre, línea secundaria (versión o estado) y, al final, la pastilla de actualización o un chevron.
- La lista de acciones mantiene su formato y pierde los atajos de teclado.

## Accesibilidad

- Objetivos táctiles de `44px` como mínimo, también los botones de icono de las filas.
- Contraste de texto ≥ 4,5:1 sobre `--panel`, incluidas las etiquetas pequeñas.
- `aria-current` en navegación, `aria-pressed` en segmentados y filtros, `aria-expanded` en filas expandibles, `role="log"` en logs.
- Los estados de los componentes que comprueban los tests se exponen con atributos (`data-*`, `aria-*`), según `CODING_STANDARD.md`.

## Qué no hacer

- Tarjetas con un solo dato o elemento, salvo las de gráfica y las fichas de Aplicaciones.
- Bordes alrededor de paneles, botones secundarios o filtros.
- Frases que explican lo que el panel ya muestra.
- Degradados fuera de las gráficas, halos fuera de las de Inicio, sombras decorativas, emojis.
- Bordes laterales de color, salvo el fallo principal de «Necesita tu atención».
- Monoespaciada para cifras o como estética general.
- Colores nuevos fuera de los tokens.
- Más de un botón primario por zona.

## Despliegues · lista y detalle (opción B)

Decisión del usuario: 14 de noviembre de 2026. Fuente primaria del prototipo: rama local `prototype/maintenance-clarity`, commit `def04e6`, archivo `src/components/views/deployments.prototype.html`. La implementación conserva la identidad visual de este documento.

- Un panel reúne la lista de contenedores y el detalle seleccionado. En móvil se apilan. La lista tiene desplazamiento propio para mantener el detalle al alcance.
- Cada contenedor aparece una vez, con su comparación pendiente más reciente. El contador mide contenedores con candidatas.
- El detalle muestra las versiones, las CVE graves corregidas, las nuevas o agravadas y el motivo de revisión. La fecha y el motivo técnico original se pueden consultar en «Detalles del análisis».
- Versiones fijadas y revisiones pendientes son secciones diferentes. Los errores, datos anteriores y lecturas parciales se explican; un cero no significa «sin vulnerabilidades».
- Los bloqueos operativos se muestran antes de la revisión. La actividad se abre inicialmente si hay releases retenidas, conservando sus formularios y confirmaciones existentes. Las acciones de PR se identifican como operaciones del repositorio.
- No se añaden aprobaciones, forzados ni retiradas de pins que el backend no soporte.
