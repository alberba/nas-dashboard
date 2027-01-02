# hub.

Dashboard personal para supervisar y administrar un NAS desde otro servidor. Interfaz en español, adaptable a móvil, con aplicación web instalable.

## Funciones

- CPU total y por núcleo, carga, memoria y swap, red por interfaz, actividad y latencia de discos, RAID, temperaturas, capacidad y contenedores con datos reales.
- Varios hosts con estado de conexión independiente: el NAS y el Servidor de apps. Mantenimiento cambia de host sin perder el resto del panel.
- Recogida cada 5 segundos con alguna pestaña visible y cada 30 segundos en segundo plano; historial de 30 días.
- Cuenta personal con Better Auth: correo/contraseña y passkeys. Registro público cerrado después del alta inicial.
- Inicio, parada y reinicio de contenedores; enlace a la página de cada servicio, versión de su imagen y actualización con aviso previo; reinicio del NAS con confirmación explícita.
- Aviso crítico si el RAID pierde un disco.
- Avisos internos y Web Push al móvil, con un mensaje por incidencia y umbrales editables.
- Buscador para abrir aplicaciones, páginas y contenedores o lanzar acciones, y registro de lo que ha pasado por días.

## Stack

TypeScript 7, React 19, Next.js 16 App Router, Effect 4, PostgreSQL 18, Drizzle, Zod, Tailwind CSS 4, Better Auth, Vitest y Playwright. El agente del NAS usa Python 3.15 y la API de Docker. Las fuentes Inter y Unbounded se sirven desde la propia aplicación. bun instala los paquetes y lanza los scripts; el runtime es Node.

Effect gestiona los errores tipados, la cancelación y los tiempos de espera de la comunicación con el NAS. Las acciones de administración no se reintentan automáticamente.

## Arquitectura

```mermaid
flowchart LR
  Browser[Navegador / PWA] --> Proxy[Nginx Proxy Manager en NAS]
  Proxy --> App[Next.js en servidor remoto]
  Private[Entrada HTTPS privada] --> App
  App --> DB[(PostgreSQL)]
  Worker[Recolector] --> DB
  Worker --> Agent[Agente privado en NAS]
  Worker --> AppsAgent[Agente privado en Servidor de apps]
  App --> Agent
  App --> AppsAgent
  Agent --> Docker[Docker / recursos / carpetas permitidas]
  AppsAgent --> AppsDocker[Docker / recursos del Servidor de apps]
  Worker --> Push[Web Push]
```

Conecta ambos servidores mediante una red privada, por ejemplo Tailscale. El agente valida un token y una lista explícita de IP de origen. No publiques su puerto en Internet. El navegador solo se comunica con Next.js.

El hub lee la lista de agentes de `NAS_HOSTS`: identificador, nombre, rol (`instance` o `apps-server`), URL y token. Cada host tiene su propio historial, avisos, operaciones y umbrales. Las instalaciones de un solo agente siguen funcionando con `NAS_AGENT_URL` y `AGENT_TOKEN`; en ese caso el host se llama `nas-home`. Conserva ese identificador en el NAS para que la migración encuentre el historial existente.

## Configuración y despliegue

Requiere Docker y Compose en ambos servidores. El agente del NAS necesita Linux, acceso al socket de Docker y montajes de las dos carpetas autorizadas; el del Servidor de apps solo necesita el socket y los recursos del sistema. Estos permisos permiten administrar los servidores: conserva los tokens exclusivamente en ellos.

```sh
bun install --frozen-lockfile
node scripts/configure.mjs \
  --url https://hub.example.com \
  --nas NAS_TAILSCALE_IP \
  --bind APP_SERVER_TAILSCALE_IP \
  --media /path/to/media \
  --torrents /path/to/torrents \
  --apps-url http://hub-agent-apps:9450
```

Se generan `.env`, `agent/.env` y `agent/.env.apps` con permisos 0600. No los subas a Git. Omite `--apps-url` para un único host. Puedes configurar un PostgreSQL externo cambiando `DATABASE_URL` y adaptando la dependencia del servicio `db` en Compose.

En el NAS, copia `agent/` y su `.env` y ejecuta:

```sh
cd agent
docker compose up -d --build
```

En el servidor de la aplicación, copia el proyecto y el `.env` de la aplicación:

```sh
docker compose up -d --build
```

El agente del Servidor de apps comparte máquina con el hub. Usa su propio `.env.apps`, se une a la red privada `nas-dashboard_default` y no publica puertos. No monta las carpetas multimedia, no permite reiniciar la máquina y protege los contenedores del hub:

```sh
cd agent
docker compose --env-file .env.apps -f compose.apps.yaml up -d --build
```

La instantánea de Mantenimiento monta en solo lectura el checkout y el estado de media-stack. Configura `MEDIA_STACK_CHECKOUT_PATH` y `MEDIA_STACK_APPDATA_PATH` en el NAS; en el Servidor de apps usa `--apps-stack-path` y `--apps-appdata-path` al generar la configuración. La imagen del agente incluye `smartctl` y lee los discos del host a través del contenedor auxiliar, sin instalar nada en el NAS ni ejecutar acciones sobre los discos. El contrato completo está en `agent/MAINTENANCE.md`; las métricas nativas y sus unidades, en `agent/METRICS.md`.

El agente del NAS también escribe los ajustes que faltan de una release retenida. Para hacerlo sin montar el checkout con escritura, el `.env` real vive en un directorio dedicado (`MEDIA_STACK_ENV_PATH`, `/volume2/media-stack-env` por defecto) y el checkout lo enlaza:

```sh
sudo install -d -m 0700 /volume2/media-stack-env
sudo mv /volume2/media-stack/.env /volume2/media-stack-env/.env
sudo ln -s /volume2/media-stack-env/.env /volume2/media-stack/.env
```

El agente monta solo ese directorio con `:rw`, donde crea la copia previa y reemplaza el `.env` con `rename` atómico. El Servidor de apps no monta este directorio y rechaza la escritura.

Compose aplica las migraciones antes de iniciar la aplicación y el recolector. PostgreSQL utiliza un volumen persistente y no publica su puerto. La aplicación escucha en la IP configurada, puerto 4323, y en `127.0.0.1:4324` para una entrada HTTPS privada alternativa. Mantén una sola réplica web y un solo recolector; un bloqueo de PostgreSQL impide recolectores simultáneos. La migración de varios hosts asigna las muestras, avisos, operaciones y ajustes existentes al host `nas-home`.

Configura Nginx Proxy Manager para dirigir el dominio HTTPS a `APP_SERVER_TAILSCALE_IP:4323`. Conserva la ruta anterior para poder revertir el cambio. Cambiar la ruta no requiere borrar el hub anterior.

Para el alta inicial, abre el dominio con `/#setup=VALOR_DE_SETUP_TOKEN`. El navegador retira el fragmento al cargarlo y el token deja de permitir altas tras crear la primera cuenta. Introduce tu correo y contraseña en la interfaz; después añade las passkeys desde Ajustes.

### Validación de configuración al arrancar

`bun run start` ejecuta `scripts/check-runtime-config.ts` antes de `next start`. El preflight carga el mismo entorno que usa Next en producción mediante `@next/env`: primero el entorno del proceso y después `.env.production.local`, `.env.local`, `.env.production` y `.env`, en ese orden. Si falta una variable obligatoria, se conserva un valor de ejemplo o un grupo opcional queda incompleto, el proceso termina con error y `next start` no llega a ejecutarse. `bun run build` no ejecuta esta comprobación: la imagen se compila con un secreto de build separado y el secreto real solo se exige al arrancar. La sonda de Compose sigue consultando `/api/setup`; el preflight no la sustituye.

Variables obligatorias: `DATABASE_URL` (PostgreSQL, con usuario, contraseña y base), `BETTER_AUTH_SECRET` y `SETUP_TOKEN` (mínimo 32 caracteres y distintos de los valores de ejemplo), `BETTER_AUTH_URL` (HTTPS, o HTTP solo en loopback para desarrollo, sin usuario, contraseña, ruta, consulta ni fragmento) y `NAS_HOSTS` o la pareja `NAS_AGENT_URL`/`AGENT_TOKEN`. `TRUSTED_ORIGINS` es opcional; si se define, cada origen se valida con las mismas reglas.

Telegram es opcional: define `TELEGRAM_BOT_TOKEN` y `TELEGRAM_CHAT_ID` juntos o deja ambos sin definir. El chat debe ser numérico (admite signo negativo para supergrupos). El botón de acción del aviso nunca ejecuta: solo abre el handoff en el hub, donde la acción se confirma con la sesión y, si el manifiesto lo exige, con una verificación reciente. La ejecución directa desde el chat no está disponible, y `TELEGRAM_DIRECT_ACTIONS` solo admite `0` o estar sin definir: cualquier otro valor impide arrancar. `PUSH_WARNINGS` solo acepta `true` o `false` y vale `false` por omisión; si se activa, `VAPID_PUBLIC_KEY` y `VAPID_PRIVATE_KEY` son obligatorias y deben formar un par coherente. Los diagnósticos nombran la variable y un motivo finito, nunca su valor.

### Despliegue automático

Telegram solo suena cuando hay algo que atender. Las peticiones de Seerr y el resumen diario llegan sin sonido; de 23:00 a 08:00 (Europe/Madrid) solo suenan el host caído, el RAID, los discos y los servicios importantes. La temperatura avisa tras cinco minutos por encima del umbral. Si una condición recae en menos de seis horas, la temperatura y Seerr actualizan el mensaje que ya está en el chat; las demás envían uno nuevo y borran el anterior. Cada recaída sigue siendo un episodio propio en Avisos.

Cada aviso empieza por su gravedad, el servidor y lo que pasa. Debajo van el arreglo, si la condición tiene uno, y «Abrir», «Silenciar 24 h» y «Más…», que guarda «Visto», «Silenciar 1 h» y «¿Por qué?». Al resolverse, el mensaje se queda en dos líneas con el enlace.

El resumen diario lista por servidor lo que sigue abierto y no avisó por su cuenta, con los días que lleva. Si no hay nada pendiente, no se envía.

Un servicio parado sale en el resumen diario. Si lo marcas en Ajustes, dentro de «Avisar si se para», avisa a los cinco minutos; pararlo desde el hub no avisa. También avisan un volumen al 97 % y una copia con más de 36 horas.

Cada push a `main` que pasa los checks se despliega en `/opt/nas-dashboard`. El servidor construye la imagen, guarda una copia de la base, aplica las migraciones y solo entonces sustituye la aplicación y el recolector. Si falla cualquiera de los tres primeros pasos, el despliegue se detiene y la versión anterior sigue en marcha. En ese caso no ejecutes `docker compose up` a mano: pararía esa versión para arrancar la nueva.

Durante unos segundos la versión anterior funciona con el esquema nuevo, así que las migraciones deben ser compatibles con ella. Para renombrar o borrar tablas o columnas en uso, detén antes `app` y `worker`.

Las copias se guardan en `~/backups/nas-dashboard/hub-FECHA.dump` (hora UTC, permisos 0600). Se conservan las 7 últimas y no se toca ningún otro archivo de la carpeta. Están en el mismo servidor, por lo que no sustituyen a una copia externa.

### Restaurar una copia

Se pierde todo lo guardado después de la copia. Estos comandos la cargan en una base nueva y conservan la actual hasta el final:

```sh
cd /opt/nas-dashboard
ls ~/backups/nas-dashboard
copia=~/backups/nas-dashboard/hub-AAAAMMDDTHHMMSSZ.dump
docker compose exec -T db createdb -U hub hub_restaurada
docker compose exec -T db pg_restore -U hub -d hub_restaurada --single-transaction < "$copia"
```

Si `pg_restore` termina sin errores, cambia una base por otra:

```sh
docker compose stop app worker
docker compose exec -T db psql -U hub -d postgres -v ON_ERROR_STOP=1 \
  -c 'ALTER DATABASE hub RENAME TO hub_anterior' \
  -c 'ALTER DATABASE hub_restaurada RENAME TO hub'
```

Para seguir con la versión instalada, ejecuta `docker compose up -d`, que vuelve a aplicar las migraciones posteriores a la copia. Para volver a la versión anterior, publícala en `main` y deja que el despliegue la arranque. Cuando compruebes que todo está bien, borra la base sustituida:

```sh
docker compose exec -T db dropdb -U hub hub_anterior
```

### Reversa de migraciones

Las reversas disponibles se ejecutan de la más reciente a la más antigua: `0014_memory_total_history.sql`, `0013_jellyfin_library.sql`, `0012_jellyfin_plays.sql`, `0011_storage_history.sql`, `0010_history_rollups.sql` y `0009_ingest_events.sql`. Cada una deshace solo su migración y aborta si no es la última aplicada. No hay reversas de 0005 a 0008, así que para volver a una versión anterior a 0009 hay que [restaurar una copia](#restaurar-una-copia) completa de la base.

1. Detén la aplicación y el recolector, y guarda una copia:

   ```sh
   docker compose stop app worker
   docker compose exec -T db pg_dump -U hub -Fc hub > ~/hub.dump
   ```

   Guárdala fuera de la carpeta del hub: el despliegue la vacía.

2. Ejecuta las reversas que necesites, en orden:

   ```sh
   docker compose exec -T db psql -U hub -d hub -v ON_ERROR_STOP=1 < scripts/rollback/0014_memory_total_history.sql
   ```

3. Arranca la versión anterior a la última migración revertida. La versión actual volvería a aplicarla.

Revertir 0010 borra el historial agregado. Las muestras crudas solo se conservan 48 horas, por lo que la versión anterior mostrará los rangos de 7 y 30 días casi vacíos; la copia es lo único que conserva esos datos. Revertir 0012 borra el historial de reproducciones de Jellyfin, que tampoco se puede reconstruir.

### Ingest de avisos de media-stack

`media-stack` ya no avisa a Telegram por su cuenta: la copia (`backup-failed`) e issue-automator publican en `POST /api/notifications/ingest`, que el hub verifica con HMAC-SHA256 y convierte en incidencias por el mismo camino que el resto. Define `NOTIFY_INGEST_SECRET` (mínimo 32 caracteres, el mismo valor en el `.env` de `media-stack`) y, solo durante una rotación, `NOTIFY_INGEST_SECRET_PREVIOUS`; el hub acepta ambos hasta que se retire el anterior. Mientras no haya secreto, el ingest responde 503 y el hub arranca igual.

`scripts/ingest-test-event.sh` firma y envía un evento de prueba desde cualquier equipo con `curl`, `openssl` y `jq`; lee el secreto de `NOTIFY_INGEST_SECRET` y nunca de un argumento. El orden del cutover y su verificación están en [`docs/media-stack-cutover.md`](docs/media-stack-cutover.md), y la rotación conjunta del token del bot y del secreto, en [`docs/rotacion-token-y-secreto.md`](docs/rotacion-token-y-secreto.md).

Duplicado aceptado: si el hub estaba caído o tardó en confirmar, la copia envía un aviso directo a Telegram y, al volver el hub, el evento reintentado puede abrir la misma incidencia. Es un comportamiento conocido y aceptado, no un defecto.

## Entrada privada alternativa

Puedes publicar `127.0.0.1:4324` mediante Tailscale Serve. Añade la URL HTTPS resultante a `TRUSTED_ORIGINS`, separada por una coma, y recrea la aplicación. Better Auth admite los dominios exactos configurados. Las passkeys pertenecen al dominio principal; en el dominio alternativo utiliza correo y contraseña.

```sh
sudo tailscale serve --bg --https=443 http://127.0.0.1:4324
```

Si el NAS está caído, la entrada privada permite consultar el historial en el servidor remoto. Los datos muestran su antigüedad y los controles se desactivan. El NAS puede tardar hasta 75 segundos en aparecer desconectado.

### Factor de verificación por entrada

El servidor decide el factor de verificación (passkey o contraseña) por la cabecera `Host` que fija el proxy, nunca por `Origin`, que elige el cliente. El nombre de host de `BETTER_AUTH_URL` exige passkey; cualquier otro nombre de host que llegue a la aplicación se trata como entrada alternativa y acepta la contraseña. Se compara el nombre sin el puerto.

Cae a passkey todo lo que no se puede atribuir con certeza a la entrada alternativa: un `Origin` cuyo host no coincide con el `Host` de la conexión (o que no se lee, como el literal `null`), un `Host` con varias entradas, vacío o ilegible y la ausencia de dominio principal configurado. La aplicación no lee la cabecera de host reenviado ni la de protocolo reenviado. Así, quien tiene la contraseña no puede obtener una verificación por contraseña en el dominio principal falsificando el `Origin` del origen alternativo.

Añadir o borrar una passkey exige también una verificación reciente. Si la cuenta ya tiene alguna, solo sirve la passkey, también por la entrada alternativa. Si no tiene ninguna, se pide la contraseña; en el dominio principal esa verificación solo permite dar de alta la primera passkey.

Contrato del despliegue:

- Cada proxy debe reenviar el `Host` original. Nginx Proxy Manager lo hace con su configuración por defecto. Tailscale Serve no lo documenta, así que se comprueba con el paso de abajo. Si la entrada alternativa deja de ofrecer contraseña, el proxy no reenvía el `Host` original; el fallo es seguro, porque el resultado cae a passkey.
- El proxy del dominio principal solo debe enrutar sus propios nombres.
- El puerto de la aplicación solo se publica donde un cliente no pueda hablarle sin proxy. `compose.yaml` lo publica en loopback por defecto: quien alcance el puerto directamente elige el `Host`, lo que equivale a la entrada alternativa.

Comprobación manual, con una sesión iniciada por contraseña (`SESSION_COOKIE` es la cabecera `Cookie` de esa sesión). La cuenta debe tener ya una passkey. Ambas peticiones van al dominio principal y deben devolver 403 con `code` `password_not_allowed`:

```sh
curl -si -X POST https://hub.example.com/api/verification/password \
  -H "Cookie: $SESSION_COOKIE" \
  -H "Origin: https://hub-alternativo.tailnet.example" \
  -H "Content-Type: application/json" \
  -d '{"password":"contraseña-de-prueba"}'

curl -si -X POST https://hub.example.com/api/verification/password \
  -H "Cookie: $SESSION_COOKIE" \
  -H "Origin: https://hub-alternativo.tailnet.example" \
  -H "X-Forwarded-Host: hub-alternativo.tailnet.example" \
  -H "Content-Type: application/json" \
  -d '{"password":"contraseña-de-prueba"}'
```

Por la entrada alternativa (`https://hub-alternativo.tailnet.example`), la verificación con contraseña del diálogo debe funcionar.

## Cabeceras de seguridad

HSTS lo emite la propia aplicación, no el proxy. Toda respuesta lleva `Strict-Transport-Security: max-age=15552000` (180 días), sin `includeSubDomains` ni `preload`: el dominio principal comparte nombre con otros servicios del NAS, incluir subdominios los afectaría a todos y `preload` es prácticamente irreversible. Al emitirse en la aplicación, la cabecera cubre por igual el dominio principal (Nginx Proxy Manager) y la entrada alternativa de Tailscale Serve, sin configurar dos veces el mismo valor.

Deja apagado el interruptor «HSTS Enabled» de Nginx Proxy Manager. Si el proxy también emite la cabecera, el navegador recibe dos y solo respeta la primera; la aplicación ya la envía y duplicarla no aporta nada.

HSTS solo tiene efecto sobre HTTPS: los navegadores ignoran la cabecera servida por HTTP, así que verla en `http://localhost` durante el desarrollo es inocuo. Para comprobar la respuesta de cada dominio:

```sh
curl -sI https://hub.example.com | grep -i strict-transport-security
curl -sI https://hub-alternativo.tailnet.example | grep -i strict-transport-security
```

Cada uno debe devolver una sola línea con `max-age=15552000` y sin `includeSubDomains` ni `preload`.

La CSP se aplica en dos capas. Los documentos (login, panel y 404) reciben desde `src/proxy.ts` una política con un nonce nuevo por petición y `'strict-dynamic'`, sin `'unsafe-inline'` en `script-src`, con `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `connect-src 'self'` y `frame-ancestors 'none'`. Las respuestas de la API llevan su propia política mínima, `default-src 'none'; frame-ancestors 'none'`, declarada en `next.config.ts`; los documentos no la reciben. Para revertir la CSP de documentos basta con borrar `src/proxy.ts`; el HSTS y la CSP de la API seguirían declarados en `next.config.ts`. La política conserva `style-src 'unsafe-inline'` porque el panel serializa atributos `style` con anchos dependientes de datos.

## Límites de cuerpo y de respuesta

**Cuerpo de las mutaciones.** El hub lee el cuerpo de cada mutación con un lector acotado que corta en streaming, sin fiarse solo de `Content-Length`. El tope es de 16 KiB por defecto, de 64 KiB en los ajustes de despliegue y de 32 KiB en las rutas de autenticación (`POST /api/auth/*`). Un cuerpo mayor responde `413` y no deja operación, incidencia ni línea de log.

**Respuesta del agente.** Todo lo que el hub lee de un agente pasa por un único lector acotado en `nasEffectForHost` (`src/lib/nas.ts`). Si la respuesta declara un `Content-Length` por encima del tope de su camino no se lee; si no lo declara se lee en streaming y se corta al pasar el tope. Los topes están en `AGENT_RESPONSE_LIMITS`:

| Camino | Tope |
| --- | --- |
| `/metrics` | 2 MiB |
| `/maintenance` | 1 MiB |
| `/deployments` | 2 MiB |
| `/logs` | 8 MiB |
| Respuesta a un `POST` | 256 KiB |
| Cualquier otro | 1 MiB |

Al superar el tope la ruta responde `502` con `code: "agent_response_too_large"` y un mensaje fijo, nunca datos parciales. La vista conserva el último dato válido y muestra el error (el estado de mantenimiento queda marcado como obsoleto). El colector lo trata como un contrato roto: no escribe muestra, no resuelve incidencias y no cuenta como desconexión. Si un `POST` ya ejecutado devuelve una respuesta demasiado grande, el resultado queda pendiente de verificar, igual que una respuesta ilegible.

Los valores de los topes son suposiciones sin medir; se revisan con los tamaños reales de `/metrics` y `/logs` en producción, y bajar el tope de 64 MiB de los logs del agente es una tarea posterior.

**Acciones protegidas.** La lista de acciones, comandos y rutas que exigen una verificación reciente vive en `src/lib/sensitive-actions.ts` y es la única que leen el servidor y la interfaz. La ventana de verificación es de 5 minutos. Una acción, comando o ruta nuevos deben declararse allí: una prueba falla si no lo están.

## Móvil y notificaciones

Añade hub. a la pantalla de inicio. En Ajustes, activa los avisos y envía una prueba. El permiso debe concederse en cada dispositivo. En iPhone se requiere una aplicación añadida a la pantalla de inicio; en Android depende del navegador y sus permisos.

Las claves VAPID se generan con la configuración inicial. La PWA no almacena páginas autenticadas ni respuestas de la API en caché.

## Archivos y operaciones

El hub no gestiona archivos: se usa Filebrowser. El agente del NAS solo lee las carpetas de `NAS_MEDIA_PATH` y `NAS_TORRENTS_PATH` para medir su espacio, y elimina cada hora y al arrancar lo que caduque en las papeleras `.hub-trash` que dejó la antigua sección Archivos; por eso se montan con escritura. El agente del Servidor de apps se configura con `FILES_ENABLED=false`: no tiene esas carpetas.

No se permiten comandos arbitrarios. NPM, Tailscale y los agentes están protegidos frente a paradas desde la interfaz. Añade nombres de contenedores a `PROTECTED_CONTAINERS` si quieres bloquear otros servicios.

Si se pierde una respuesta durante una operación, queda pendiente de verificar. Comprueba el estado antes de repetirla. El reinicio del NAS utiliza un contenedor auxiliar privilegiado con un comando fijo; no se expone una consola remota.

## PR de Renovate

El hub muestra las PR abiertas de Renovate en `alberba/media-stack` y permite fusionarlas. El servidor guarda un token *fine-grained* limitado a ese repositorio con *Pull requests* y *Checks* en lectura y *Contents* en lectura y escritura, que es el permiso que exige GitHub para fusionar. Con *Contents* en solo lectura el hub sigue mostrando las PR, pero GitHub rechaza fusionarlas. El token nunca llega al navegador ni a los agentes. Configúralo en el `.env` del servidor:

```sh
GITHUB_TOKEN=github_pat_...
GITHUB_REPOSITORY=alberba/media-stack
```

Si falta `GITHUB_TOKEN`, la sección de Renovate se desactiva sin llamar a GitHub y sin mostrar errores. Solo se listan PR de autor Renovate en ramas `renovate/*` que cambian imágenes de Compose. Cada actualización se relaciona con los contenedores por las etiquetas `com.docker.compose.project` y `com.docker.compose.service` que envía el agente, no por la cadena de la imagen: los pins de seguridad, las versiones retenidas, las imágenes locales y las imágenes sin etiqueta siguen apuntando a su servicio. Las PR agrupadas de Tdarr incluyen el nodo del Worker y se marcan como «requiere Worker».

## Jellyfin

La sección «Jellyfin» muestra lo que se está viendo y las novedades. Es de solo consulta: el hub únicamente hace peticiones `GET`. Para activarla:

1. En Jellyfin, entra con una cuenta de administrador y abre **Panel de control → Claves de API**.
2. Crea una clave con el nombre `hub` y cópiala.
3. Añade las dos variables al `.env` del hub. La dirección es la de la red privada, no la pública:

   ```sh
   JELLYFIN_URL=http://NAS_TAILSCALE_IP:8096
   JELLYFIN_API_KEY=...
   ```

4. Aplica el cambio con `docker compose up -d`.

Las claves de API de Jellyfin son siempre de administrador. Por eso la clave se queda en el servidor: no llega al navegador, a los logs ni a los errores, y las carátulas pasan por el hub. Si se filtra, bórrala en esa misma página y crea otra.

El recolector resume la biblioteca una vez al día, a las 5:00 de Madrid, y la primera vez al arrancar. Si Jellyfin falla, conserva el último resumen y lo reintenta a los 15 minutos, 1, 3 y 6 horas.

Las dos variables van juntas. Con una sola, o con un valor no válido, el arranque falla y nombra la variable. Sin ninguna, la sección no aparece.

### Descargas, peticiones y estrenos

El bloque «En camino» lee las colas y los calendarios de Radarr y Sonarr, y las peticiones sin aprobar de Seerr. También es de solo consulta. Cada aplicación es opcional y tiene su dirección privada y su clave:

| Aplicación | Variables | Dónde está la clave |
| --- | --- | --- |
| Seerr | `SEERR_URL`, `SEERR_API_KEY` | Ajustes → General → Clave API |
| Radarr | `RADARR_URL`, `RADARR_API_KEY` | Settings → General → Security → API Key |
| Radarr VO | `RADARR_VO_URL`, `RADARR_VO_API_KEY` | Igual, en la instancia VO |
| Sonarr | `SONARR_URL`, `SONARR_API_KEY` | Settings → General → Security → API Key |
| Sonarr VO | `SONARR_VO_URL`, `SONARR_VO_API_KEY` | Igual, en la instancia VO |

Si una aplicación usa una ruta base, inclúyela en la dirección: `http://NAS_TAILSCALE_IP:7878/radarr`. Con una sola de las dos variables, el arranque falla y nombra la que falta. Sin ninguna aplicación, el bloque no aparece.

Estas claves permiten administrar cada aplicación. Se envían solo en una cabecera y no llegan al navegador ni a los logs. Las carátulas pasan por el hub, que las pide a Radarr y Sonarr y, para las peticiones, a `image.tmdb.org`: el servidor necesita salida a internet para mostrar estas últimas.

## Desarrollo y pruebas

Crea `.env.local` con un PostgreSQL local y las variables del ejemplo. Usa `BETTER_AUTH_URL=http://localhost:3000` y el mismo valor en `TRUSTED_ORIGINS`. Puedes configurar `NAS_HOSTS` con uno o varios agentes, o mantener `NAS_AGENT_URL` y `AGENT_TOKEN` para un único NAS.

```sh
bun run db:migrate
bun run dev
# En otro terminal:
bun run worker

bun run typecheck
bun run lint
bun run test
bun run test:agent
bun run test:audit
bun run audit:noise --export "/ruta/absoluta/al/messages.html"
bun run build
bunx playwright install chromium
bun run test:e2e
bun run test:e2e:parallel
```

`bun run test:e2e:parallel [grupos]` reparte las pruebas de navegador en tres grupos por defecto, cada uno con su servidor, su puerto y una base temporal en el PostgreSQL local de `DATABASE_URL`. `bun run demo` abre la web con datos inventados y `bun run shots` la captura ([detalles](docs/agents/ui.md)).

En CI, Checks reparte esas mismas pruebas entre varias máquinas (`bun run test:e2e:parallel 3 1/10` ejecuta la primera de diez partes) para tardar menos de un minuto. El reparto usa los tiempos de `tests/e2e/durations.json`; si una parte tarda mucho más que las demás, renuévalos con `bun run test:e2e:parallel --record`. Un fichero con `test.describe.configure({ mode: "parallel" })` puede partirse en dos, así que sus pruebas no deben depender unas de otras.

`bun run test:perf` mide el overview de 30 días con 500 000 muestras sembradas en una base local: tarda varios minutos y ocupa del orden de 1 GB, por eso no corre en CI ni con `bun run test`. El presupuesto es un p95 menor de 150 ms, con el plan comprobado para que la consulta no lea `samples`. Las muestras crudas se conservan 48 horas, solo se borran cuando su cubo de 15 minutos ya está agregado y siempre queda la última de cada host; los rollups y los eventos de ingest se conservan 30 días.

`tests/notification-senders.test.ts` es una guarda estática: falla si un módulo de `src/` distinto de `notification-dispatch.ts` y `digest-runs.ts` (más las definiciones `telegram.ts` y `push.ts`) envía a Telegram o por Web Push, de modo que ningún aviso se salta la política.

Playwright usa una base de datos de desarrollo/pruebas, crea una cuenta de prueba cuando está vacía y comprueba acceso, registro cerrado, origen de peticiones, navegación, móvil y passkeys con un autenticador virtual. No apuntes estas pruebas a producción. Los tests del agente utilizan archivos temporales; las operaciones `renameat2` requieren Linux.

La auditoría del ruido de Telegram (`scripts/audit/`) usa solo la biblioteca estándar de Python 3: no instala dependencias ni toca `bun.lock`. `bun run audit:noise --export` recibe la ruta absoluta al `messages.html` exportado, que vive fuera del repositorio y no se copia aquí; el NDJSON normalizado se escribe en `/tmp/noise-audit/messages.ndjson` y el JSON de agregados de la fase en `.planning/phases/01-auditor-a-del-ruido/01-AUDIT.json`.

TypeScript 7 compila la aplicación. ESLint todavía requiere la API JavaScript de TypeScript 6, instalada mediante el alias `typescript-api` y cargada solo en el proceso de lint. Se puede retirar ese adaptador cuando typescript-eslint admita TypeScript 7.

Dependabot revisa paquetes, Docker y GitHub Actions semanalmente. CI ejecuta tipos, lint, tests (incluidos los del agente y la auditoría), migraciones, build y Playwright en cada PR y en cada push a `main`.

## Copias y recuperación

Haz copias del PostgreSQL, del `.env` de ambos servidores y de las carpetas del NAS. La papelera no sustituye a una copia de seguridad. Para recuperar el acceso si pierdes contraseña y passkeys, accede por SSH al servidor y ejecuta esto en la carpeta del hub. Pide la contraseña nueva (de 12 a 128 caracteres) sin mostrarla ni guardarla en el historial:

```sh
read -rs P; printf '%s' "$P" | docker compose exec -T app node --import tsx scripts/reset-password.ts; unset P
```

Las sesiones existentes se revocan y las passkeys registradas se conservan.

Si solo has perdido las passkeys, bórralas todas desde el servidor y da de alta una nueva en Ajustes con tu contraseña:

```sh
docker compose exec -T db psql -U hub -d hub -c 'DELETE FROM passkey'
```

Las pruebas Python del agente necesitan `python -m pip install -r agent/requirements.txt` en un entorno virtual. Docker y CI usan ese mismo archivo.
