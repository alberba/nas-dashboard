# Diseño de hub.

Dirección visual de la interfaz: **panel de estado dentro de la identidad del hub**. Información operativa densa (tablas, franjas de estado, listas de acciones y eventos) servida con la barra lateral, la tipografía y la paleta que ya tiene la aplicación.

Referencia visual: lienzo «hub. Mantenimiento», fila «B adaptada al hub» (privado, del autor): https://claude.ai/artifact/Jj3E5Gi9UgpcjgahxyM7yR

Este documento manda sobre el lienzo cuando discrepen. Lee también `CODING_STANDARD.md` antes de tocar textos o tests.

## Principios

1. **Primero el estado, después el detalle.** Mantenimiento abre con una franja que responde «¿va todo bien?» sin desplazarse; Actualizaciones, con la versión instalada y lo que espera una decisión; Inicio, con «Necesita tu atención»; Recursos, con las cifras de cada medida; Actividad, con las incidencias abiertas; Jellyfin, con «Ahora mismo» o, si no responde, con su aviso. El detalle va debajo.
2. **Filas para lo que se repite.** Un contenedor, una release o una PR es una fila. Los paneles agrupan secciones. Excepciones: las tarjetas con gráfica de Inicio, una por medida, con su cifra y su evolución; la estantería de carátulas de Jellyfin; y las fichas del buscador, que son accesos y no datos.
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
│ hub.          │ H1 Unbounded       [Buscar o abrir] [actividad] │
│ navegación    │ herramientas de la vista (solo si las tiene)    │
│               │ ┌ franja de estado (Mantenimiento) ───────────┐ │
│               │ └─────────────────────────────────────────────┘ │
│ NAS-HOME      │ ┌ columna principal ─────┐ ┌ columna lateral ┐ │
│ Apps          │ │ tabla(s)               │ │ Acciones        │ │
│ perfil · salir│ │                        │ │                 │ │
└───────────────┴─┴────────────────────────┴─┴─────────────────┴─┘
```

- El marco es el mismo en todas las vistas. Contenedor: `max-width: 1360px`, padding `22px` arriba, `16–36px` a los lados y `48px` abajo. Separación entre bloques: `16px`.
- Columnas: principal `flex: 999 1 620px`, lateral `flex: 1 1 288px`, ambas `min-width: 0`, dentro de un `flex-wrap`. En pantallas estrechas la lateral cae debajo sin media queries.
- Barra superior: el `h1`, el buscador y la campana de Actividad en una línea, sin borde. No hay migas, fecha ni «Última actualización».
- El chip «Sin conexión» aparece solo cuando falta la conexión; tenerla es lo normal y no se anuncia.
- Los controles propios de la vista (host, sección) van en una fila debajo de la barra superior.
- La barra lateral muestra abajo los hosts, cada uno con su punto y su estado, y después el perfil con «Cerrar sesión». El menú tiene Inicio, Recursos, Jellyfin (solo si está configurado) y Mantenimiento. Mantenimiento lleva el número de servicios con una imagen nueva. La campana lleva el de incidencias abiertas y abre Actividad; el perfil abre Ajustes.

## Componentes

### Franja de estado
Un único panel con segmentos en fila (`flex-wrap`), separados por `--row-line`. Cada segmento: etiqueta, valor (`15px`, peso 650, con punto **solo si pide atención**) y una línea secundaria opcional (`12px`, `--muted`), que nunca explica qué es el dato. Un segmento que lleva a otra página es un enlace. Entre 4 y 6 segmentos.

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

### Fila de actualización
Un `<details>` con chevron, nombre, versiones y, a la derecha, el estado. Sirve para una release retenida, una PR, un candidato de seguridad y una actualización en camino. Como mucho lleva un botón, fuera del desplegable, y solo si la acción se puede hacer ya. El detalle contiene los pasos, el formulario, la casilla «Desplegar al fusionar» y el enlace a la PR. En móvil el estado baja a su propia línea.

### Punto de estado
`7px`, `currentColor`. Siempre acompañado de texto. Primera columna de las filas de contenedor.

### Pastilla de actualización
Etiqueta sin borde, fondo `--accent` al 12 % y texto `--accent`: `actualización · #PR`. Es un enlace a Mantenimiento · Actualizaciones.

### Versión y actualización de la imagen
La columna **Versión** muestra `org.opencontainers.image.version` o, si no existe, la etiqueta de la imagen cuando no es flotante. Sin dato, `—`. En móvil la versión pasa a la línea secundaria de la fila.

Cuando el digest del registro no coincide con el local, junto a la versión aparece la etiqueta `nueva` y la acción `Actualizar` se tiñe de `--accent`. La acción abre el diálogo de acción sensible con las advertencias (reinicio del servicio, descarga de la imagen y falta de reversión automática) y exige marcar que se han leído antes de confirmar. Un resultado incierto queda pendiente y nunca se repite solo.

### Enlace al servicio
El nombre del contenedor es un enlace externo cuando el agente declara una página (`hub.url` o una regla `Host(…)` de Traefik) o cuando el catálogo de aplicaciones lo asigna a un subdominio. Sin página conocida, el nombre queda como texto: el hub no inventa enlaces.

### Etiquetas de estado
Texto en su color semántico, sin caja: `patch`, `requiere Worker`, `Retenida`, `Fallida · restaurada`. Solo las que van junto a un nombre (`huérfano`, `nueva`) llevan fondo suave de su color y radio `6px`.

### Progreso de actualización
Seis barras cortas en este orden fijo: **PR · Merge · CI en main · Release · Despliegue · Salud**. Hechas en `--gain`, la actual en `--accent`, un fallo en `--loss` y las pendientes en `--line`. Al lado, el nombre de la fase actual; al abrir la fila, las seis con su detalle. Una actualización terminada sale de la lista: pasa al historial.

### Lista de acciones
Panel con filas-botón de `44px`: etiqueta y, a la derecha, atajo de teclado (`kbd`). Sin iconos. Las destructivas, en `--loss`. Orden: comprobar salud, reconectar apps, copia, limpiar, reiniciar NAS. Desplegar está en Actualizaciones, y también en el buscador.

### Lista por días
Lo que ya ha pasado, agrupado por día: hora, icono, título y detalle. El color aparece solo si algo falló o está sin verificar. Junta incidencias cerradas, acciones y eventos del sistema, con un filtro para cada tipo; empieza con 14 entradas y «Ver más».

### Controles segmentados y filtros
- Segmentados (sección, host, periodo): contenedor `--panel` sin borde, radio `12px`; opción activa `--line`, radio `9px`; `aria-pressed` o `aria-current`.
- Filtros: solo texto en `--muted`; el activo, con fondo `--line`. Muestran el recuento.

### Botones
- Primario: `--accent` con texto `--side`, peso 700. Uno por zona como máximo.
- Secundario: `--panel2` sin borde. Fantasma: sin fondo.
- Todos: `36px` de alto y radio `9px`; con el dedo, `44px`. El acceso conserva sus botones de `44px`.
- Botón de icono: `44×44px`, radio `12px`, `aria-label` con verbo y objeto (`Reiniciar bazarr`).

### Buscador global
En la barra superior, campo de `270px` con icono de lupa, «Buscar o abrir» y `Ctrl K`; en móvil queda solo el icono. Al abrirlo muestra las aplicaciones como fichas; al escribir, busca aplicaciones, páginas, contenedores y acciones. Se maneja con ratón, con el dedo o con flechas e Intro.

### Visor de logs y registro
Fondo `--code-bg`, monoespaciada `12px`, interlineado `1.75`, `role="log"`. Hora en `--muted`; nivel o mensaje coloreado por gravedad (`ERROR` `--loss`, `WARN` `--peach`). Controles: filtrar, número de líneas, en vivo (`aria-pressed`), pausar (solo en vivo), actualizar y descargar. Las líneas largas se desplazan dentro del visor; nunca ensanchan la tabla.

### Formularios de ajustes
Etiqueta con el nombre de la variable en monoespaciada, campo de `44–46px`, ayuda debajo. Los secretos son `type="password"` y llevan la nota «se escribe en .env y no se vuelve a mostrar». Si hay pasos manuales, casilla «He leído los pasos manuales» antes del botón primario.

### Diálogos de confirmación
Icono en su color, título en Unbounded `21px`, lista de consecuencias con iconos (✓ `--gain`, ⚠ `--peach`), y botones a la derecha: Cancelar (fantasma) y la acción.
- **Merge y desplegar, rollback**: botón «Confirmar con passkey».
- **Eliminar**: escribir el nombre exacto habilita el botón destructivo.
- **Rollback**: avisa de que no deshace migraciones de base de datos.
- **Reiniciar, detener o actualizar Jellyfin, o reiniciar el NAS que lo aloja**: sobre las consecuencias, una línea en `--soft` dice cuántas personas distintas están viendo algo y debajo va una fila por reproducción (carátula, título, persona y dispositivo, tiempo restante). También dice si no hay nadie o si no se puede saber. El diálogo se abre sin esperarlo, se puede confirmar mientras consulta y el texto se anuncia sin mover el foco. Sin Jellyfin configurado o con el contenedor detenido, no aparece.

### Gráficas
Líneas con curvas suaves de color propio y un degradado hacia el fondo; sin datos se corta la línea. No hay eje vertical, líneas guía, leyenda ni tarjeta flotante con filas: el dato se lee en la cifra.

Son `role="slider"` con `aria-valuetext`. Se recorren con el ratón, el dedo o ←/→, y mientras se lee un punto la cifra es la de ese momento; en Inicio y en Recursos el cursor mueve a la vez las cuatro medidas. Vuelven al presente con Escape, al perder el foco, al salir con el ratón o al tocar fuera. Tras un toque la lectura se queda.

### Gráfica de Recursos
Una sola gráfica grande para la medida elegida. Las cuatro medidas (CPU, Memoria, Red y Discos) son botones con su cifra actual, y eligen qué se dibuja. Junto a ella (debajo en pantallas estrechas), «Quién» muestra qué contenedores usan esa medida; en Discos, «Reparto» separa lectura y escritura. La línea lleva un halo de su color, el pico que destaca se nombra sobre ella y abajo van las horas o los días, en `--muted`. Mientras se lee un punto, su hora aparece sobre la gráfica. El periodo (`1h · 6h · 24h · 7d · 30d`) está en la barra superior. Sin conexión, las cifras pasan a `--muted`: son la última muestra, no el presente.

### Tarjetas con gráfica de Inicio
En reposo, solo título, cifra y gráfica: sin ejes, leyenda ni media. La gráfica llega a los bordes de la tarjeta. El área se rellena con un degradado de su propia serie hacia el fondo y la línea lleva un halo de ese color; los halos solo se permiten aquí y en la gráfica de Recursos. Al leer un punto, una pastilla junto a él dice la hora y un detalle. **Lo habitual** (la banda del rango usual a esa hora) se dibuja solo en CPU y Memoria: Red y Discos van a ráfagas y una banda ahí no dice nada.

### Barras de uso de Jellyfin
Una barra por día (30) o por hora (24) con la cifra grande encima; abajo, cuatro o cinco marcas en `--muted`, sin eje vertical ni guías. Lo visto va en `--accent` y la parte convertida, encima, en `--lilac`. Un cero conocido es una línea de `2px`; sin datos no se dibuja nada y se lee `Sin datos`. `role="slider"`: la barra elegida (ratón, toque o flechas) mantiene su color, las demás bajan al 35 % y su dato sustituye a la cifra; no hay tarjeta flotante. Se cierra igual que las demás gráficas.

### Carátulas
Solo en Jellyfin y en lo que hable de sus títulos. Marco fijo de `2:3`, radio `7px` (`4px` en filas) y borde interior al 10 % de `--text`; la imagen lo rellena y se recorta. Sin imagen, el marco se queda en `--panel2` con el icono de claqueta: nada cambia de sitio. Son decorativas (`alt=""`): el título va siempre escrito al lado o debajo. Se piden al hub, nunca a otro servidor.

| Dónde | Ancho |
| --- | --- |
| Ahora mismo | `68px`; móvil `52px` |
| Estantería | de `112px` a `140px`; móvil `104px` |
| Filas | `30px` |

La estantería es una sola fila con desplazamiento propio. Cada carátula es un botón con `aria-expanded`; la elegida lleva contorno `--text` y su detalle aparece debajo de la fila.

### Selector dentro de un bloque
En la cabecera de los bloques de Jellyfin: fondo `--bg`, radio `10px`, sin borde; opción activa `--panel2` y `aria-pressed`. Botones de `32px` que responden en `44px`.

### Barra de reparto
Solo en «Biblioteca»: `54px` de alto, trozos de mayor a menor («Otros» al final) en `--gain`, cada vez más mezclado con `--panel`. Los tres primeros llevan texto `--side`; los demás, `--text`. El nombre y el tamaño van dentro del trozo si caben; si no, debajo de la barra con su muestra de color. Ningún nombre se corta ni se esconde.

## Vocabulario de estados

Usar siempre estas palabras para que todas las páginas digan lo mismo:

| Objeto | Estados |
| --- | --- |
| Contenedor | `Activo`, `Detenido`, `sana`, `falla · N min`, `huérfano`, `protegido`, `desplegando vX` |
| Release | `Faltan ajustes` y los demás motivos de una retenida, `Falló, se volvió a vX`, `sin reinicios` |
| PR de Renovate | `Lista`, `Probándose`, `No pasa las pruebas`, `Pide revisar el Worker`, `Se fusiona sola`, `Borrador` |
| Despliegue automático | `próxima comprobación en N min`, `instalando vX`, `vX falló`, `en pausa`, `detenido` |
| Disco (SMART) | `Correcto`, `Vigilar`, `Fallo` |
| RAID | Solo aparece si falla: `le falta un disco`, `no funciona` |
| Pin de seguridad | `pin · CVE HIGH`, `retenido`, `revisar` |

## Páginas

| Página | Franja | Columna principal | Columna lateral |
| --- | --- | --- | --- |
| Inicio | Sin franja | Necesita tu atención · Almacenamiento · Recursos (CPU, Memoria, Red, Discos) · Cambios en una semana · Disponibilidad | — |
| Recursos | — | Medidas con su cifra · gráfica grande · Quién. Debajo: Volúmenes · Discos (SMART, y el RAID solo si falla) | — |
| Jellyfin | — | Ahora mismo · En camino · Errores (solo si hay) · Novedades o Lo más visto · Uso · Sin ver · Biblioteca | — |
| Mantenimiento · Estado | Copia, reinicio, Docker, limpieza, VPN | Contenedores (filtros: Todos, Actualizaciones, Problemas, Detenidos) | Acciones |
| Mantenimiento · Actualizaciones | — | Versión instalada, con «Desplegar ahora» y el bloqueo si lo hay · Por decidir · En camino · Historial, con el registro · Versiones fijadas | — |
| Ajustes | — | Cuándo avisarte (una fila por umbral; «Guardar» se activa al cambiar algo) | Passkeys · Avisos en este dispositivo |
| Actividad | — | Abiertas (gravedad, detalle, tiempo y acciones) · Lo que ha pasado, por días | — |

Mantenimiento lleva bajo la barra superior el selector de host (`NAS-HOME` / `Apps`): todo el contenido de la página es del host elegido. Actividad lleva el mismo selector.

**Jellyfin** lleva junto al título el enlace para abrirlo, y solo aparece en la navegación y en el buscador si está configurado. En «Ahora mismo» cada reproducción es una fila alta que se despliega; la barra va en `--accent`, o en `--muted` en pausa, y `Convierte` en `--lilac`. En pausa no hay hora de fin. Si Jellyfin no responde, un aviso en `--loss` con «Ver logs» ocupa el sitio de «Ahora mismo» y el resto se mantiene. En pantallas anchas los bloques pueden ir de dos en dos (1,75 : 1); el que no tiene pareja ocupa todo el ancho.

**En camino** va junto a «Ahora mismo», con el selector `Bajando` / `Pedido` / `Estrenos` y el número de filas en cada opción; solo se ofrecen las que alguna app configurada puede llenar y, sin ninguna app, el bloque no existe. La barra de una descarga va en `--gain`; con problema pasa a `--muted`, sube al principio y dice `Atascada` (`--peach`) o `Error` (`--loss`) con su mensaje debajo. Se ven 5 filas y «Ver los N» despliega el resto. Una app que no responde se nombra bajo la lista, y no se dice que no hay nada. El pie enlaza a la app del apartado.

**Sin ver** y **Biblioteca** salen del mismo resumen diario. Si el último intento falló, ambos llevan junto al título «Datos del…» con su fecha; si aún no hay resumen, lo dicen, sin cifras a cero. «Sin ver» enseña los tres títulos que más ocupan y «Ver los N» abre la lista completa en un diálogo con la cabecera fija. Solo consulta.

**Errores** solo aparece si hay alguno o si no se pudieron leer; con Jellyfin caído basta el aviso de arriba. Cada fila lleva el triángulo en `--peach` y se despliega con `aria-expanded` para leer el mensaje, siempre como texto. Los accesos fallidos son una sola fila.

En «Uso» lo primero son los totales de la semana; las horas de cada persona solo aparecen al elegir «Personas». Recién instalado, «Uso» dice que no hay nada registrado, sin gráfica ni selector. «Novedades» y «Lo más visto» comparten la estantería; las carátulas de «Lo más visto» no se abren.

**Estado** no repite el detalle de las automatizaciones ni los pins: la franja ya responde si el host está sano y lo que se instala vive en Actualizaciones. Si una unidad del sistema falla, aparece un aviso plegable entre la franja y los contenedores; las unidades que funcionan no ocupan espacio. La tabla de contenedores muestra nombre, estado, versión y acciones: la imagen y el consumo de CPU/RAM pertenecen a Recursos.

No hay página de archivos: para eso está Filebrowser, en el buscador. Las aplicaciones también se abren desde el buscador.

**Actividad** guarda las entregas, el inventario y los episodios inhibidos dentro de cada incidencia. La que llega por un enlace se abre sola y recibe el foco.

**Actualizaciones** separa lo que espera a una persona de lo que avanza solo. En «Por decidir» están las releases retenidas, las PR que no se fusionan solas o que fallan y los candidatos de seguridad. Una PR que solo toca contenedores del otro host no sale en este; si no se sabe a cuál toca, sale en los dos. «Nada por decidir» solo aparece cuando se han leído bien todas las fuentes; si falta alguna, se dice cuál. Cada contenedor aparece una vez, con su comparación de seguridad más reciente. No se ofrecen aprobaciones, forzados ni retiradas de pins que el servidor no soporte.

## Móvil

- La marca, el perfil y «Cerrar sesión» quedan en una fila arriba. Las entradas del menú son una barra fija al borde inferior de la pantalla, sobre `--side`, en columnas iguales salvo Mantenimiento, que es algo más ancha; respeta el área segura del teléfono y los avisos flotantes salen por encima. Los hosts no se muestran. Entre `36rem` y `60rem` el menú sigue arriba, bajo la marca.
- Los segmentados ocupan todo el ancho (rejilla de columnas iguales).
- La franja de estado se convierte en una rejilla de 2 columnas.
- Las tablas se convierten en **filas compactas** de `56px`: punto, nombre, línea secundaria (versión o estado) y, al final, la pastilla de actualización o un chevron.
- La lista de acciones mantiene su formato y pierde los atajos de teclado.

## Accesibilidad

- Objetivos táctiles de `44px` como mínimo, también los botones de icono de las filas.
- Contraste de texto ≥ 4,5:1 sobre `--panel`, incluidas las etiquetas pequeñas.
- `aria-current` en navegación, `aria-pressed` en segmentados y filtros, `<details>` en filas expandibles, `role="log"` en logs.
- Los estados de los componentes que comprueban los tests se exponen con atributos (`data-*`, `aria-*`), según `CODING_STANDARD.md`.

## Qué no hacer

- Tarjetas con un solo dato o elemento, salvo las de gráfica y las fichas del buscador.
- Bordes alrededor de paneles, botones secundarios o filtros.
- Frases que explican lo que el panel ya muestra.
- Degradados fuera de las gráficas, halos fuera de las de Inicio y Recursos, sombras decorativas, emojis.
- Bordes laterales de color, salvo el fallo principal de «Necesita tu atención».
- Monoespaciada para cifras o como estética general.
- Colores nuevos fuera de los tokens.
- Más de un botón primario por zona.
