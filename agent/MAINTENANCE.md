# Instantánea de mantenimiento del agente

Contrato backend de los tickets #17, #18, #19, #20, #23, #24 y #25 para la franja
**Mantenimiento · Estado**, la tabla de **Automatismos**, el panel **Discos**, las acciones
de host y mantenimiento, el panel **Despliegues**, los avisos y eventos de hoy y el
formulario de **ajustes de una release retenida** de `DESIGN.md`. El hub lo consume con
`GET /api/maintenance?host=<id>`, `GET /api/deployments?host=<id>`,
`GET /api/events?host=<id>` y `POST /api/deployments/settings?host=<id>`; el agente
publica `GET /maintenance`, `GET /deployments` y `POST /deployments/settings`.

## Configuración y montajes

Las lecturas del agente son de solo lectura: no escribe en el checkout ni en el estado de
media-stack. Incluye Git de solo lectura y la consulta del journal a través del auxiliar
privilegiado. Las únicas acciones son los comandos cerrados de «Comandos de host» y
«Acciones de mantenimiento», y la escritura de ajustes ausentes de una release retenida,
que solo existe en la Instancia.

| Variable del agente | Efecto | Valor del NAS |
| --- | --- | --- |
| `MEDIA_STACK_CHECKOUT_PATH` | Montaje de solo lectura del checkout en `/media-stack` | `/volume2/media-stack` |
| `MEDIA_STACK_APPDATA_PATH` | Montaje de solo lectura del estado en `/media-stack-appdata` | `/volume2/media-stack-appdata` |
| `MEDIA_STACK_ENV_PATH` | Directorio dedicado del `.env`, montado con escritura en `/media-stack-env` | `/volume2/media-stack-env` |
| `MEDIA_STACK_ENV_FILE` | Fichero que el agente lee y reemplaza; por defecto, el `.env` del rol | `/media-stack-env/.env` |
| `HOST_ROLE` | `instance` o `apps-server`; decide las unidades por defecto | `instance` |
| `MAINTENANCE_UNITS` | Lista de unidades base separadas por comas; opcional | ver abajo |
| `MAINTENANCE_CACHE_SECONDS` | Vida de la caché en segundos desde el final de la lectura; por defecto `60` | `60` |
| `MAINTENANCE_STACK_PREFIX` | Prefijo para separar unidades del stack de las ajenas | `media-stack` |
| `DEPLOYMENTS_CACHE_SECONDS` | Vida de la caché de Despliegues en segundos; por defecto `30` | `30` |

`agent/compose.yaml` y `agent/compose.apps.yaml` montan el checkout y el estado con `:ro`
y fijan dentro del contenedor `MEDIA_STACK_ROOT=/media-stack` y
`APPDATA_ROOT=/media-stack-appdata`. Solo `agent/compose.yaml` (Instancia) monta además
`MEDIA_STACK_ENV_PATH` con `:rw` y fija `MEDIA_STACK_ENV_FILE=/media-stack-env/.env`.
`scripts/configure.mjs` escribe las rutas del host (`--stack-path`, `--appdata-path`,
`--env-path`, `--apps-stack-path`, `--apps-appdata-path`).

Un montaje de fichero suelto no permite `rename`, así que el `.env` real se mueve a un
directorio dedicado y el checkout lo enlaza. El montaje con escritura no alcanza ni al
checkout ni a APPDATA:

```sh
sudo install -d -m 0700 /volume2/media-stack-env
sudo mv /volume2/media-stack/.env /volume2/media-stack-env/.env
sudo ln -s /volume2/media-stack-env/.env /volume2/media-stack/.env
```

El seguidor sigue leyendo el mismo fichero a través del enlace; el agente lo reemplaza en
el directorio dedicado y el siguiente ciclo ya ve los valores nuevos.

Unidades por defecto:

- `instance`: `media-stack-merged-updates`, `media-stack-security-updates`,
  `media-stack-evidence`, `media-stack-tdarr-hardlinks`, `media-stack-backup`.
- `apps-server`: `media-stack-apps-merged-updates`,
  `media-stack-apps-security-updates`.

Cada nombre se consulta como servicio y como temporizador. Si una unidad no existe, se
omite. Los nombres de `MAINTENANCE_UNITS` se validan: nunca llegan a la línea de órdenes
como opciones ni como argumentos libres.

## Formatos reales que se leen

No se inventan formatos: son los que escribe `media-stack`.

| Ruta (bajo `APPDATA_ROOT`) | Formato real | Uso |
| --- | --- | --- |
| `security-monitor/merged-releases/installed.json` | `{ "release": "v2.4.1", "commit": "<sha>", "bootstrap": false }` | Release instalada y `installedAt` (mtime) |
| `security-monitor/merged-releases/pending.json` | Transacción del seguidor: `release`, `status`, `previous_installed.release`, `changed`, `folder`, `environment`, `snapshots`… | Solo se publica `release`, `status`, `previousRelease`, `changed` y `since` |
| `security-monitor/merged-releases/failed-release.json` | `{ "release": "v2.5.0", "configuration": "<sha256>", "attempts": { "v2.5.0": "<sha256>" } }` | Último intento fallido y configuración del último fallo por release. Del último intento se publica solo `release` y `since`. |
| `security-monitor/images.compose.json` | `{ "services": { "radarr": { "image": "ref@sha256:…" } } }` | Pins de seguridad |
| `security-monitor/active-update.json` | Transacción del actualizador (`service`, `status`, `candidate_ref`, `before_pins`, `snapshots`…) | Actualización pendiente; solo se publican campos seguros |
| `security-monitor/comparisons/*.json` | Plan del escáner con `names`, `local_id`, `local_ref`, `remote_ref`, `candidate_id`, `pinned_ref`, `semver_diff`, `fixed`, `new_severe`, `verified_at` | Correcciones verificadas para revisión (`cves` es el número de CVEs corregidas) |
| `security-monitor/attempted-updates.json` | `{ "<hash>": { "service", "candidate", "result" } }` | Da el `reason` de las actualizaciones manuales |
| `backup/last-status` | `ok <ISO>` o `failed <ISO>` | Última copia |

Los JSON ausentes, ilegibles o mal formados no rompen la instantánea: su sección queda en
el valor vacío documentado y `degraded` puede indicar el fallo de lectura.

## Respuesta

```json
{
  "host": { "id": "nas-home", "name": "NAS-HOME", "role": "instance" },
  "snapshot": {
    "timestamp": 1763040000,
    "role": "instance",
    "follower": {
      "available": true,
      "state": "idle",
      "installed": {
        "release": "v2.4.1",
        "commit": "0123456789abcdef0123456789abcdef01234567",
        "bootstrap": false,
        "installedAt": "2026-11-13T03:04:49Z"
      },
      "pending": null,
      "failed": null
    },
    "security": {
      "pins": [
        {
          "service": "radarr",
          "image": "lscr.io/linuxserver/radarr:5.27.0-ls325@sha256:…",
          "version": "5.27.0-ls325",
          "digest": "sha256:…",
          "reason": { "from": "5.27.0-ls324", "cves": 1, "critical": 0, "since": "2026-11-05T05:10:00Z" }
        }
      ],
      "pending": null,
      "review": []
    },
    "backup": { "status": "ok", "at": "2026-11-13T03:04:49Z" },
    "disks": {
      "available": true,
      "devices": [
        {
          "device": "sda",
          "model": "WDC WD40EFRX-68N32N0",
          "serial": "WD-WCC7K0AAAAAA",
          "kind": "sata",
          "size": 4000787030016,
          "temperature": 34,
          "reallocatedSectors": 0,
          "pendingSectors": 0,
          "pendingSectorsBefore": null,
          "uncorrectableSectors": 0,
          "selfTest": "passed",
          "wear": null,
          "status": "ok",
          "issues": []
        },
        {
          "device": "nvme0n1",
          "model": "Samsung SSD 970 EVO Plus 2TB",
          "serial": "S4EWNX0R000001",
          "kind": "nvme",
          "size": 2000398934016,
          "temperature": 41,
          "reallocatedSectors": null,
          "pendingSectors": null,
          "pendingSectorsBefore": null,
          "uncorrectableSectors": null,
          "selfTest": null,
          "wear": 3,
          "status": "ok",
          "issues": []
        }
      ]
    },
    "units": [
      {
        "name": "media-stack-merged-updates",
        "kind": "follower",
        "service": "media-stack-merged-updates.service",
        "timer": "media-stack-merged-updates.timer",
        "activeState": "active",
        "subState": "waiting",
        "unitFileState": "enabled",
        "result": "success",
        "state": "active",
        "paused": false,
        "lastRun": "2026-11-13T17:01:00Z",
        "nextRun": "2026-11-13T17:06:00Z"
      }
    ],
    "failedUnits": {
      "stack": [{ "name": "media-stack-upgrade.service", "description": "…" }],
      "other": [{ "name": "logrotate.service", "description": "…" }]
    },
    "reboot": { "available": false, "required": null },
    "docker": {
      "available": true,
      "images": { "count": 42, "size": 42000000000, "reclaimable": 30000000000 },
      "containers": { "count": 17, "size": 1200000 },
      "volumes": { "count": 3, "size": 9000000 },
      "buildCache": { "count": 0, "size": 0 },
      "measuredAt": "2026-11-13T13:20:01Z",
      "total": 42012000000,
      "reclaimable": 30000000000
    },
    "containers": {
      "available": true,
      "items": [
        {
          "id": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
          "name": "jellyfin",
          "image": "lscr.io/linuxserver/jellyfin:latest",
          "version": "10.10.7-ls279",
          "tag": "latest",
          "url": "https://jellyfin.example.com",
          "canUpdate": true,
          "updateAvailable": true,
          "checkedAt": 1763040000
        }
      ]
    },
    "degraded": []
  }
}
```

`timestamp` es la hora de generación en segundos Unix. Las fechas son ISO 8601 en UTC.
Los tamaños de Docker son bytes y salen de `GET /system/df`; `reclaimable` es una
estimación (imágenes sin contenedor y caché no usada), no un borrado implícito.

`docker.measuredAt` es el instante de esa lectura. Si `GET /system/df` falla, el agente no
reintenta: conserva la última lectura buena hasta 24 horas, con su `measuredAt` original y
sin marcar `docker` en `degraded`, y escribe en el log el tipo de error y el estado HTTP,
nunca el mensaje. Pasadas 24 horas, o si no hay una lectura anterior, `available` es
`false`. La última lectura se guarda en memoria y se pierde al reiniciar el agente.
Mantenimiento muestra la antigüedad cuando la lectura es más de un minuto anterior a la
instantánea. Los agentes anteriores no envían el campo y un hub anterior lo ignora.

### Contenedores, versiones y actualizaciones

Cada elemento de `containers.items` sale de `GET /containers/json?all=1` y de la
inspección de su imagen (`GET /images/{id}/json`). `version` es la etiqueta
`org.opencontainers.image.version` (o `org.label-schema.version`, `version`,
`build_version`), y si no existe, una etiqueta de imagen que no sea flotante
(`latest`, `stable`, …). `tag` es siempre la etiqueta de la referencia.

`url` solo se rellena con hechos: la etiqueta `hub.url` o el primer `Host(…)` de las
reglas de Traefik del contenedor. El hub añade después los enlaces de su catálogo de
aplicaciones; el agente no inventa subdominios.

`canUpdate` exige un contenedor en ejecución, no protegido, de un solo uso falso, con
etiquetas de Compose y una imagen con `RepoDigests`. También es `false` si otro contenedor,
aunque esté parado, usa su red (`NetworkMode` `container:<id o nombre>`, como los que salen
por la VPN): recrearlo los dejaría sin conexión. `updateAvailable` compara los digests
locales de ese repositorio con el manifiesto del registro
(`GET /distribution/{name}/json`); `true` significa que el del registro no está entre
ellos, `false` que sí y `null` que no se pudo comprobar. Las
consultas al registro se cachean tres horas por referencia y digest local (cinco minutos
si fallan) y se descartan tras una actualización. Una imagen local nueva se comprueba de
nuevo en la siguiente lectura. `checkedAt` es la hora Unix de la última comprobación.

La actualización es la acción `POST /action` con
`{ "action": "update-container", "id": "<64 hex>" }`. El agente valida el contenedor y
su plan de Compose, ejecuta `docker compose … pull <servicio>` y después
`docker compose … up -d --no-deps <servicio>` en el host. No acepta rutas, servicios
ni opciones del cliente: salen de las etiquetas del propio contenedor. Un fallo al
descargar responde 400 sin tocar nada; un fallo al recrear responde 502 porque el
servicio puede haber quedado a medias. Nunca se reintenta solo.

Mientras dura, `start`, `stop`, `restart` y `remove-container` sobre cualquier contenedor
de ese mismo servicio de Compose responden 409 sin enviar nada a Docker; los demás
contenedores siguen aceptándolas. El bloqueo termina con la actualización, también si
falla o caduca. Si al empezar hay otra acción en curso, la actualización la espera cinco
segundos y, si no acaba, responde 400.

### Franja de Mantenimiento · Estado

| Celda de `DESIGN.md` | Campo | Regla de presentación |
| --- | --- | --- |
| Release | `follower.installed.release` | Si es `null`, «Sin datos». `installedAt` permite «desde …». |
| Seguidor | `units` con `kind === "follower"` | `state`: `active` → Activo, `paused` → Pausado, `failed` → Fallo, `inactive` → Detenido. Mostrar `lastRun` y `nextRun`. |
| Seguridad | `security.pins`, `security.pending`, `security.review` | Pins activos con su motivo, actualización en curso y correcciones por revisar. El motivo sale de `x-security-pin` en `images.compose.json`; en pins anteriores, de la comparación que propuso esa imagen, y si no hay ninguna es `null`. La lista conserva la última comparación pendiente por contenedor. Si Docker responde, se descartan los contenedores que ya no existen en el host. Si da el ID en ejecución, también las candidatas ya instaladas y los análisis cuyo `local_id` corresponde a otra imagen. `reason` explica las actualizaciones manuales. |
| Copia | `backup.status`, `backup.at` | `ok`/`failed`/`unknown`; `at` es la última ejecución. |
| VPN | Fuera de esta instantánea | La aporta «Comprobar salud» (otro ticket). |
| Reinicio | `reboot` | `available: false` → «No disponible»; `required: true` → «Pendiente»; `required: false` → «No hace falta». Sin la marca, solo se da por bueno si el host tiene `update-notifier-common` o `unattended-upgrades`. |
| Docker | `docker` | Mostrar `images.size` y `reclaimable`; `available: false` → «No disponible». |

### Automatismos

`units` es la tabla completa de automatismos del rol, en el orden configurado. `kind`
identifica las filas especiales:

- `follower`: seguidor de merges.
- `security`: actualizador de seguridad.
- `backup`: copia, si existe como unidad.
- `automation`: resto (`media-stack-evidence`, `media-stack-tdarr-hardlinks`, …).

`state` solo usa `active`, `paused`, `inactive` o `failed`. `paused` es cierto cuando la
unidad está deshabilitada. `lastRun` es el último arranque del servicio o disparo del
temporizador; `nextRun` es la próxima ejecución del temporizador, incluidos los
temporizadores monotónicos. Ambos pueden ser `null`.

`failedUnits.stack` contiene las unidades fallidas cuyo nombre empieza por
`MAINTENANCE_STACK_PREFIX`; `failedUnits.other` contiene el resto. Nunca se mezclan en la
misma lista. Los nombres llegan como los escribe systemd, con sus escapes
(`mnt-usb\x2dbackup.mount`).

### Discos (SMART)

`disks.devices` son los discos físicos que devuelve `smartctl --scan-open --json` en el
host: los tres WD Red de 4 TB y los dos NVMe del NAS aparecen automáticamente, sin que el
agente codifique modelos, cantidades ni nombres de dispositivo. La imagen `hub-agent`
incluye `smartmontools`; cada lectura se ejecuta dentro de esa imagen en un contenedor
auxiliar privilegiado con `/dev` y `/sys` montados en solo lectura. No se usa `nsenter`
para SMART y no se instala nada en el host. Solo se aceptan rutas `/dev/sdX`,
`/dev/nvmeX` y `/dev/nvmeXnY` (el escaneo real puede devolver el espacio de nombres
broadcast), con un tipo de dispositivo de una lista cerrada.

Las dos únicas órdenes son, con argumentos fijos:

```text
smartctl --scan-open --json
smartctl --json --all [-d <ata|sat|scsi|nvme>] <dispositivo>
```

Nunca se ejecutan autotests, ni `-t`, ni `-s`, ni operaciones de offline/guardado: la
lectura es estrictamente pasiva. No hay un endpoint para lanzar comandos SMART.

| Campo | Significado |
| --- | --- |
| `device` | Nombre corto del dispositivo (`sda`, `nvme0n1`). |
| `model`, `serial` | Modelo y número de serie; `null` si smartctl no los dio. |
| `kind` | `sata`, `nvme` u `other`. |
| `size` | Capacidad en bytes (`user_capacity.bytes`). |
| `temperature` | Grados Celsius (`temperature.current`, el log NVMe o el atributo 194). |
| `reallocatedSectors` | Raw del atributo ATA 5; `null` en NVMe. |
| `pendingSectors` | Raw del atributo ATA 197: sectores que el disco no consigue leer; `null` en NVMe. |
| `pendingSectorsBefore` | Pendientes antes de la subida de las últimas 24 horas; `null` si no han subido. |
| `uncorrectableSectors` | Raw del atributo ATA 198; `null` en NVMe. |
| `selfTest` | Último autotest ATA terminado: `passed`, `failed` o `null`. Los abortados o en curso no cuentan. |
| `wear` | `percentage_used` del log NVMe; `null` en SATA. |
| `status` | `ok`, `watch`, `fail` o `unknown`. |
| `issues` | Claves estables que explican el estado; la UI las traduce. |

Clasificación:

- `unknown`: no hay estado SMART, atributos ni log NVMe, o falla la lectura de ese disco.
  El disco sigue en la lista con los campos que se hayan podido leer y el panel no se
  rompe. `issues` contiene `smart_unavailable` o `read_failed`.
- `fail`: `smart_status.passed` es `false`, hay `critical_warning` NVMe, la temperatura
  alcanza 65 °C en SATA u 85 °C en NVMe, o el desgaste llega al 100 %.
- `watch`: la temperatura alcanza 50 °C en SATA o 75 °C en NVMe; el desgaste llega al
  90 %; los sectores reasignados superan el umbral (0 por defecto) o aumentan respecto de
  la lectura anterior; hay sectores pendientes o incorregibles; o el último autotest falló.
  Las claves son `temperature`, `wear`, `reallocated_threshold`, `reallocated_increase`,
  `pending_sectors`, `pending_increase`, `uncorrectable_sectors` y `self_test_failed`.
- `ok`: ninguna de las condiciones anteriores.

La lectura anterior se guarda en memoria por número de serie (o por dispositivo si no lo
hay). Se actualiza en cada refresco de la instantánea; tras reiniciar el agente no existe
una base anterior y la primera lectura solo aplica el umbral. No se escribe ningún estado
en disco.

Los pendientes se comparan con su máximo, no con la lectura anterior: un disco que oscila
entre 2 y 3 no avisa cada vez. La subida se mantiene 24 horas desde el último aumento. El
máximo vuelve a cero cuando el disco queda sin pendientes, y una lectura fallida no lo borra.
Una subida que coincide con un reinicio del agente no se detecta.

El escaneo y las lecturas comparten 15 segundos, porque el hub espera 25 por toda la
instantánea. Los discos se leen en paralelo; el que no responde a tiempo queda como
`unknown` con `read_failed`, que no abre ni resuelve incidencias.

`disks.available` es `false` solo si falla el escaneo completo; entonces la sección queda
vacía y `disks` aparece en `degraded`. Un fallo de un disco concreto no oculta los demás.

## Comandos de host (ticket #19)

El panel Acciones de Mantenimiento · Estado solo puede ejecutar una lista cerrada de
comandos. Cada comando se identifica por su nombre; la petición nunca lleva unidades,
opciones ni argumentos libres.

| Comando | Efecto | Instancia | Servidor de apps |
| --- | --- | --- | --- |
| `deploy-now` | Lanza el seguidor sin esperar al timer | `systemctl start --no-block media-stack-merged-updates.service` | `systemctl start --no-block media-stack-apps-merged-updates.service` |
| `pause-follower` | Desactiva y para el timer del seguidor | `systemctl disable --now media-stack-merged-updates.timer` | `systemctl disable --now media-stack-apps-merged-updates.timer` |
| `resume-follower` | Activa y arranca el timer del seguidor | `systemctl enable --now media-stack-merged-updates.timer` | `systemctl enable --now media-stack-apps-merged-updates.timer` |
| `run-security` | Lanza el actualizador de seguridad | `systemctl start --no-block media-stack-security-updates.service` | `systemctl start --no-block media-stack-apps-security-updates.service` |

Los nombres salen de `HOST_ROLE` y de `MAINTENANCE_UNITS`: el agente toma la primera
unidad cuyo nombre contiene `merged-updates` o `security-updates`. Si el rol configurado
no tiene esa unidad, el comando se rechaza sin ejecutar nada. Los nombres se validan con
el mismo patrón que las lecturas y nunca se interpolan en una shell.

### Contrato HTTP

Agente: `POST /command` con `Authorization: Bearer <AGENT_TOKEN>` y cuerpo estricto
`{"command": "<nombre>"}`. Responde `200 {"command": "<nombre>", "status": "success"}`.
Un nombre desconocido, una unidad no configurada o un cuerpo con campos extra responde
`400`. Un fallo no confirmado del auxiliar responde `502`.

Hub: `POST /api/host-command?host=<id>` con `Idempotency-Key: <uuid>` y cuerpo
`{"command": "<nombre>"}`. Mantiene la comprobación de origen y de sesión actual. La
respuesta correcta es:

```json
{
  "ok": true,
  "status": "success",
  "operation": { "id": "…", "action": "pause-follower", "target": "NAS-HOME", "status": "success" },
  "result": { "command": "pause-follower", "status": "success" }
}
```

Reglas:

- Cada acción inserta una fila en `operations` con estado `pending` antes de llamar al
  agente y la actualiza a `success` o `failed`.
- La clave de idempotencia es por host: repetirla devuelve la operación existente sin
  ejecutar el comando; usarla en otro host responde `409`.
- Si el host no está conectado, responde `503` y no crea operación ni llama al agente.
- Si la respuesta se pierde o el agente responde `5xx`, la operación queda `pending` y
  se responde `502`. El hub no reintenta nunca; el Operador comprueba la franja antes de
  repetir con una clave nueva.
- Tras ejecutar (o intentar) un comando, el agente invalida su caché de instantánea. La
  siguiente lectura de `/maintenance` refleja la pausa o reanudación sin esperar los 60 s.
- Las respuestas, los errores y el registro de operaciones no contienen el token del
  agente, rutas del host ni la salida del auxiliar.

El auxiliar de los comandos es el mismo contenedor privilegiado con `nsenter` que usan
las lecturas de systemd: recibe un `argv` fijo y no hay endpoint para comandos
arbitrarios. SMART usa su propio contenedor de solo lectura, sin comandos de escritura.
El contrato de tipos y la lista cerrada para la interfaz están en
`src/lib/host-command-contract.ts`; la lista de Python, en `agent/host_commands.py`.

## Acciones de mantenimiento (ticket #20)

Las cuatro acciones nuevas usan el mismo `POST /command` del agente y la misma ruta
`POST /api/host-command` del hub: el cuerpo solo lleva el nombre de la acción, el hub
mantiene origen, sesión, host, `Idempotency-Key`, fila en `operations` y la regla de no
reintentar nunca una respuesta incierta. `agent/maintenance_actions.py` contiene las
líneas de órdenes fijas; no hay argumentos libres.

| Acción | Efecto | Rol |
| --- | --- | --- |
| `backup-now` | Ejecuta `media-backup run` con un `exec` fijo en el contenedor `backup` | Ambos |
| `clean-images` | Borra una a una las imágenes sin contenedor que no sean de rollback | Ambos |
| `check-health` | Lee la salud de la VPN y de las apps del proyecto Compose del rol | Ambos |
| `reconnect-apps` | Relanza la Wiring con el comando documentado | Solo `instance` |

### Copia ahora

No usa el auxiliar privilegiado: crea un `exec` de Docker con
`Cmd: ["media-backup", "run"]` en el contenedor de nombre fijo `backup` y lo arranca
sin adjuntarse. El contenedor debe existir y estar en ejecución. La respuesta incluye
`backup.started` y el `last-status` vigente, leído del mismo formato real que la
instantánea (`ok <ISO>` o `failed <ISO>`); la copia sigue en segundo plano y el estado
definitivo aparece en la siguiente instantánea.

### Limpiar imágenes

Antes de tocar Docker lee y valida **todo** el estado de rollback. Si falta un dato
obligatorio o un JSON no se puede leer, la acción falla con `400` y no borra ninguna
imagen (fail closed). Fuentes reales que se conservan:

| Ruta | Qué se conserva |
| --- | --- |
| `security-monitor/images.compose.json` | Todos los `services.*.image` (pins activos) |
| `security-monitor/active-update.json` | `old_id`, `old_pin` y todos los `before_pins.services.*.image` |
| `security-monitor/merged-releases/pending.json` | Todos los `images.*.id` y `images.*.reference` del seguidor |

También se conserva cualquier imagen usada por un contenedor, incluidos los detenidos
(`/containers/json?all=1`), y las que Docker marca con contenedores. Las imágenes
restantes se borran **por identificador** (`DELETE /images/<id>?force=0&noprune=1`),
nunca con `docker image prune` ni con un filtro global. Se ordenan de más reciente a
más antigua para que las capas hijas se borren antes que sus padres; un borrado
rechazado se cuenta en `imagesFailed` y no se reintenta.

```json
{
  "command": "clean-images",
  "status": "success",
  "cleanup": {
    "reclaimedBytes": 30000000000,
    "imagesRemoved": 12,
    "imagesPreserved": 4,
    "imagesFailed": 0
  }
}
```

`reclaimedBytes` suma el `Size` de las imágenes borradas, igual que la estimación de
`docker system df`; no es una promesa de bloques liberados. La validación de los ~30 GB
del NAS se hace en despliegue, nunca en los tests.

### Comprobar salud

Lee la lista de contenedores y su `State` con la API de Docker, limitada al proyecto
Compose del rol (`media-stack` en `instance`, `media-stack-apps` en `apps-server`):

- `vpn`: en `instance` busca el servicio `gluetun`; `connected` es cierto solo si está
  en ejecución y su healthcheck propio está `healthy`. En `apps-server` no aplica y
  `connected` es `null`. Si en `instance` falta gluetun, `connected` es `false`.
- `apps`: todos los servicios del proyecto menos `gluetun`, `wire` y `wire-seed`
  (los dos últimos son one-shot). Cada app lleva `name`, `service`, `state`, `health`
  y `healthy`; una app está sana si está en ejecución y su salud es `healthy` o no
  declara healthcheck. `healthy` global es cierto si lo están todas y la VPN no falla.

```json
{
  "command": "check-health",
  "status": "success",
  "health": {
    "vpn": { "applicable": true, "connected": true, "state": "running", "health": "healthy" },
    "apps": [
      { "name": "jellyfin", "service": "jellyfin", "state": "running", "health": "healthy", "healthy": true }
    ],
    "healthy": true
  }
}
```

### Reconectar apps

En `instance` ejecuta el comando documentado por media-stack, con la ruta del checkout
tomada de `MEDIA_STACK_CHECKOUT_PATH` y sin argumentos de la petición:

```text
docker compose --project-directory <checkout> --env-file <checkout>/.env up -d --no-deps wire
```

Se ejecuta en el auxiliar privilegiado con `argv` fijo y no se reintenta. En
`apps-server` no hay Wiring: la acción responde `400` sin ejecutar nada. Una salida
distinta de cero responde `502` y deja la operación pendiente de verificar.

```json
{ "command": "reconnect-apps", "status": "success", "wiring": { "started": true } }
```

## Fallos, caché y seguridad

- La instantánea se cachea `MAINTENANCE_CACHE_SECONDS` (60 s por defecto). Varias
  peticiones seguidas devuelven el mismo `timestamp` y no repiten las lecturas.
- Las lecturas de systemd, Docker, SMART y del estado se hacen en paralelo. La
  revisión de seguridad espera al inventario de contenedores. Si esa lectura falla,
  los avisos siguen pendientes. Cuando falla una sección, se publica su valor vacío
  y su nombre aparece en `degraded`; también si `systemctl` termina con error o no
  devuelve ninguna unidad. Un fallo de lectura SMART de un solo disco se
  limita a ese disco.
- Los informes del escáner identifican los contenedores por nombre. Si un
  contenedor cambia de nombre, el aviso anterior queda pendiente.
- `404 Host no configurado` lo produce el hub antes de llamar al agente. Si el agente no
  responde o rechaza, el hub devuelve `503`. Las lecturas nunca se reintentan desde el
  hub.
- No se publican tokens, URLs de agentes, rutas del host, `.env`, `before_pins`,
  `snapshots` ni el contenido de `folder`/`environment` de una transacción.
- Las lecturas de systemd, unidades fallidas y reinicio usan un contenedor auxiliar
  privilegiado con `nsenter` y una línea de órdenes fija. SMART usa otro contenedor de la
  misma imagen con `/dev` y `/sys` en solo lectura y `smartctl` como entrada. No hay
  endpoint para comandos arbitrarios ni argumentos libres.
- El número de serie y el modelo son identificadores del hardware, no secretos; no se
  publican rutas completas del host ni el contenido de los comandos ejecutados.

## Pruebas

- `agent/test_smart.py`: JSON realistas de smartctl para SATA WD Red y NVMe, tres WD Red y
  dos NVMe en el mismo escaneo, umbrales de temperatura/desgaste, aumento de sectores
  reasignados entre lecturas, disco sin datos SMART, fallo de un disco aislado y lista
  cerrada de comandos de solo lectura.
- `agent/test_maintenance.py`: directorios temporales con los JSON reales, unidades y
  Docker inyectados, comprobación de caché, degradación, sección `disks`, separación de
  unidades fallidas, reinicio disponible/no disponible, lista cerrada de unidades,
  ejecutor `nsenter` y ejecutor SMART con `/dev` read-only.
- `agent/test_host_commands.py`: nombres de unidad por rol, `argv` fijo para cada
  comando, rechazo de nombres y argumentos libres, código de salida del auxiliar, caché
  invalidada tras la acción y rutas HTTP del agente.
- `agent/test_maintenance_actions.py`: Docker y ejecutor falsos, archivos de estado
  temporales. Comprueba el `exec` fijo de la copia sin auxiliar, el borrado selectivo de
  imágenes sin contenedor, la conservación de todos los pins de rollback, el fallo
  cerrado ante JSON ilegible, la salud de VPN/apps por rol y el comando fijo de la
  Wiring con rechazo en `apps-server`.
- `agent/test_deployments.py`: repositorio Git temporal con etiquetas y manifiestos,
  estado real del seguidor, checkout sucio con rename, bloqueos, configuración ausente,
  release fallida, servicios previstos, journal y caché.
- `agent/test_env_settings.py`: catálogo y release temporales, faltantes, rechazos,
  secretos write-only, pasos manuales, symlinks, concurrencia, copia previa, escritura
  atómica, caché de Despliegues invalidada y ruta HTTP del agente.
- `tests/api-maintenance.test.ts`: agente HTTP falso por host, selección de host, extensión
  `disks` del contrato, ausencia de credenciales en la respuesta y no reintento cuando el
  agente falla.
- `tests/api-host-commands.test.ts`: comandos permitidos por host, origen, idempotencia,
  `operations`, resultado estructurado de las cuatro acciones nuevas, rechazo del agente
  y resultado incierto sin reintento.
- `tests/api-deployments.test.ts`: agente HTTP falso, host seleccionado, cola del journal,
  validación de `lines`, host desconocido y ausencia de reintentos.
- `tests/api-deployment-settings.test.ts`: verificación reciente, origen, idempotencia,
  operaciones sin valores, rechazo e incertidumbre sin reintento y cuerpo estricto.

## Despliegues (#23)

Contrato de lectura para **Mantenimiento · Despliegues**. El hub lo consume con
`GET /api/deployments?host=<id>&lines=<1..500>`; el agente lo publica en
`GET /deployments?lines=<1..500>`. Por defecto devuelve las últimas 100 líneas del
registro. La escritura de los ajustes que faltan en una release retenida se documenta en
la sección final «Ajustes de una release retenida (#24)».

La instantánea se cachea `DEPLOYMENTS_CACHE_SECONDS` (30 s por defecto), porque cada
petición ejecuta Git y lee el journal. Un fallo aislado deja su sección vacía y añade
el nombre a `degraded`; no oculta el resto. Un tiempo agotado de Git añade `git` y no
inventa un motivo de retención; un `journalctl` con error añade `journal`.

### Respuesta

```json
{
  "timestamp": 1763040000,
  "role": "instance",
  "available": true,
  "follower": {
    "available": true,
    "state": "idle",
    "installed": {
      "release": "v2.4.1",
      "commit": "0123456789abcdef0123456789abcdef01234567",
      "bootstrap": false,
      "installedAt": "2026-11-13T03:04:49Z"
    },
    "pending": null,
    "failed": null
  },
  "blocker": {
    "code": "dirty-checkout",
    "release": null,
    "files": [
      { "status": "M", "path": "stacks/wire/compose.yaml", "from": null }
    ],
    "missingSettings": []
  },
  "history": [
    {
      "release": "v2.4.1",
      "outcome": "success",
      "at": "2026-11-13T03:04:49Z",
      "previousRelease": "v2.4.0",
      "services": ["radarr", "sonarr"]
    }
  ],
  "retained": [
    {
      "release": "v2.5.0",
      "reason": "missing-configuration",
      "blockedBy": null,
      "breaking": false,
      "manualSteps": ["Fill NEW_SETTING in .env."],
      "missingSettings": ["NEW_SETTING"],
      "secretSettings": [],
      "services": ["radarr"],
      "sourceCommit": "0123456789abcdef0123456789abcdef01234567",
      "at": "2026-11-12T02:00:00Z"
    }
  ],
  "journal": {
    "entries": [
      {
        "at": "2026-11-13T17:01:00Z",
        "unit": "media-stack-merged-updates.service",
        "priority": 6,
        "level": "info",
        "message": "v2.4.1: radarr, sonarr"
      }
    ]
  },
  "degraded": []
}
```

`follower` usa el mismo contrato que #17. `blocker` puede ser `null`. Los códigos son
estables para la interfaz; los textos visibles se escriben en el hub. La celda
**Seguridad** de la franja se lee de la instantánea #17 (`GET /api/maintenance`); este
contrato no duplica pins, actualización pendiente ni revisión. El **último fallo** es
`follower.failed`.

### Historia del seguidor

| Origen real | Campo | Regla |
| --- | --- | --- |
| `security-monitor/merged-releases/<uuid>/result.json` | `history[]` | Una entrada por transacción terminada |
| `status: "updated"` | `outcome` | `success` |
| `status: "rolled_back"` | `outcome` | `rolled-back` |
| mtime de `result.json` | `at` | Fecha ISO 8601 en UTC |
| `changed` | `services` | Servicios recreados por el seguidor |
| `previous_installed.release` | `previousRelease` | Release anterior |

`follower` reutiliza la sección ya documentada de #17 (`installed`, `pending`,
`failed`). Nunca se publican `folder`, `environment`, `snapshots`, `pins` ni
`previous_commit`. Las entradas se ordenan de más reciente a más antigua y se limitan
a 20.

### Bloqueo y releases retenidas

`blocker` explica por qué el seguidor no puede desplegar ahora. Se elige por este
orden: transacción pendiente, recuperación de seguridad pendiente, checkout no
disponible, checkout sucio y, por último, ajuste que falta en la siguiente release.
`files` solo se rellena con el checkout sucio: cada entrada lleva `status`, `path` y
`from` (ruta original de un rename/copia). Los archivos se listan con
`git status --porcelain=v1 -z --untracked-files=all`, hasta 200.

Cada release posterior a la instalada que no puede aplicarse aparece en `retained`:

| `reason` | Cuándo | Campos útiles |
| --- | --- | --- |
| `release-recovery-pending` | Existe `pending.json` | `follower.pending` |
| `security-recovery-pending` | Existe `security-monitor/active-update.json` | — |
| `checkout-unavailable` | No se puede leer el checkout | `available: false` |
| `dirty-checkout` | `git status` no está limpio | `blocker.files` |
| `missing-manifest` | La etiqueta no tiene `docs/releases/<tag>.deploy.json` o no autoriza este rol | `sourceCommit: null` |
| `invalid-manifest` | El `source_commit` no es ancestro de la etiqueta, o la etiqueta queda fuera de `origin/main` | `sourceCommit: null` |
| `missing-configuration` | Claves de `.env.example` de la release ausentes en el `.env`, salvo las que el catálogo declara opcionales sin condición | `missingSettings` |
| `previously-failed` | `failed-release.json` coincide con release y configuración actual | — |
| `blocked-by-previous-release` | Una release anterior necesita ajustes o tiene un manifiesto inválido | `blockedBy` |

El manifiesto se considera válido con `schema: 1`, `approved_merge: true`, el rol del
host en `roles` y un `source_commit` SHA-1 de 40 hex. Si existe
`refs/remotes/origin/main`, la etiqueta debe estar dentro de esa rama; además, el
`source_commit` debe ser ancestro de la etiqueta. El seguidor repite estas mismas
comprobaciones al aplicar.

`manualSteps` son los bullets de `## Manual steps` de
`docs/releases/<tag>.md`; los placeholders `None` de las releases automáticas se
descartan. `breaking` refleja `Breaking changes: yes`.

`missingSettings` son solo nombres de variables, nunca valores. Para la Instancia se
lee `.env`; para el servidor de apps, `apps-server/.env`. La lista respeta el orden de
`.env.example`. `secretSettings` es el subconjunto de `missingSettings` que
`env/catalog.json` marca con `"secret": true` para ese rol; la interfaz lo usa para
pintar el campo como contraseña.

`services` son los servicios que la release recreará. Si una transacción ya intentó esa
release, se usa su `changed` real. Si no, se comparan las definiciones efectivas de
Compose entre el commit instalado y la etiqueta: se excluyen los perfiles no activos en
`COMPOSE_PROFILES` y los servicios con `restart: "no"`, y se añaden los consumidores de
un espacio de red (`network_mode: service:<gateway>`) cuando cambia su gateway. Es una
previsión para la fila expandible; el seguidor confirma la lista al aplicar.

### Registro

`journal.entries` solo puede contener unidades del rol cuyo tipo sea `follower`,
`security` o `backup` (los mismos nombres por defecto o `MAINTENANCE_UNITS` de #17),
tanto `.service` como `.timer`. Se leen con una orden fija en el auxiliar privilegiado:

```
journalctl --no-pager --output=json --utc --lines <N> --unit=<permitida>...
```

`unit` sale de `_SYSTEMD_UNIT`. Si quien escribe es el propio systemd (`_PID` 1), sale de
`UNIT`: así aparecen sus avisos de fallo o de tiempo agotado. La lista de unidades
permitidas se aplica igual en los dos casos.

No hay parámetro para elegir unidad ni argumentos libres. Cada entrada publica solo
`at`, `unit`, `priority`, `level` (`error`, `warning`, `info`, `debug`) y `message`.
Se eliminan códigos ANSI y caracteres de control, se limita el tamaño y se redactan
valores tras `token`, `password`, `secret`, `api_key`, `authorization` o `Bearer`.
Los mensajes del journal nunca se copian a `operations` ni a los logs del hub.

### Lectura de Git

`GitReader` ejecuta una lista cerrada de órdenes sin shell (`status`, `tag`, `show`,
`diff`, `ls-tree`, `log`, `rev-parse`, `merge-base`), siempre con
`--no-optional-locks`, `safe.directory=<checkout>`, `core.hooksPath=/dev/null`,
`GIT_CONFIG_NOSYSTEM=1`, `GIT_OPTIONAL_LOCKS=0` y un tiempo máximo. Las revisiones se
validan contra un patrón cerrado y las rutas son constantes del contrato. El checkout
se monta en solo lectura; esta lectura no crea worktrees, índices ni etiquetas.

### Pruebas

`agent/test_deployments.py`: repositorio Git temporal con etiquetas y manifiestos,
estado real del seguidor, checkout sucio con rename y archivos sin seguimiento,
bloqueos pendientes, configuración ausente, release fallida con la misma configuración,
servicios por definición y por espacio de red, journal simulado con unidades ajenas y
secretos, degradación y caché. La ruta `/deployments` se prueba con un agente HTTP real
y un doble del módulo.

`tests/api-deployments.test.ts`: agente HTTP falso, host seleccionado, cola del journal,
validación de `lines`, host desconocido y ausencia de reintentos.

## Ajustes de una release retenida (#24)

Formulario de la fila expandible de una release `missing-configuration`. Solo la
Instancia escribe: el Servidor de apps rechaza la petición. La autoridad es el agente,
que relee el catálogo, la release y el `.env` en el momento de guardar.

### Catálogo y nombres permitidos

Un nombre se acepta solo si cumple las tres condiciones a la vez:

1. Está en `env/catalog.json` de la etiqueta con un `scopes.instance`.
2. Aparece como asignación activa en `.env.example` de la etiqueta (es decir, la release
   lo pide).
3. No existe ya en el `.env` actual: una clave presente nunca se sobrescribe, ni siquiera
   con el mismo valor.

La lista se recalcula dentro del bloqueo justo antes de escribir, así que una petición
concurrente o un `.env` cambiado entre la lectura de la instantánea y el guardado no
permite pisar una clave. La release debe seguir en `retained`; si no, se rechaza. Se
validan además `pattern`, `choices` y `required` del catálogo, el tamaño y los caracteres
de control del valor. Un cuerpo con campos extra, más de 64 ajustes, nombres fuera de
`[A-Z_][A-Z0-9_]*`, valores de más de 4096 caracteres o `acknowledgedManualSteps` no
booleano se rechaza entero sin escribir nada. Si `retained[].manualSteps` no está vacío,
el cuerpo debe traer `"acknowledgedManualSteps": true`.

### Escritura atómica, copia previa y secretos

`env_settings.py` abre el directorio dedicado, crea o reutiliza `.env.lock` y toma un
`flock` exclusivo. Rechaza symlinks (`O_NOFOLLOW`) y exige que `.env` sea un fichero
regular. Con el bloqueo tomado:

1. Lee el `.env` actual y recalcula los nombres que faltan.
2. Crea `.env.tmp-<pid>-<aleatorio>` con `O_EXCL|O_NOFOLLOW`, conserva modo y propietario,
   escribe y hace `fsync`.
3. Crea `.env.backup-<UTC>-<aleatorio>` con los bytes originales, `O_EXCL|O_NOFOLLOW` y
   `fsync`. El nombre es único; nunca se sobrescribe una copia anterior.
4. Comprueba que el `.env` sigue siendo el mismo inodo y tiene los mismos bytes que se
   leyeron; si cambió, aborta sin reemplazar.
5. `os.replace` mueve el temporal sobre `.env` en el mismo directorio y hace `fsync` del
   directorio. Un fallo deja intacto el `.env` anterior y limpia el temporal.

Los valores se escriben con la sintaxis de `scripts/env_contract.py` de media-stack
(comillas simples, o dobles escapando `\`, `"` y `$`). Nunca se devuelven, registran ni
copian a una fila de `operations`: las respuestas solo contienen nombres. Los mensajes de
error hablan del nombre de la variable, jamás de su valor.

### Contrato HTTP

Agente: `POST /deployments/settings` con `Authorization: Bearer <AGENT_TOKEN>` y cuerpo
estricto:

```json
{
  "release": "v2.5.0",
  "values": { "NEW_SETTING": "value", "SECRET_SETTING": "write-only" },
  "acknowledgedManualSteps": true
}
```

Respuesta `200`:

```json
{
  "release": "v2.5.0",
  "saved": ["NEW_SETTING", "SECRET_SETTING"],
  "missingSettings": ["ANOTHER_SETTING"]
}
```

Un nombre, valor o release inválidos, una clave existente, una release no retenida o la
falta del reconocimiento de pasos manuales responden `400` con un texto que no contiene
valores. Un fallo de disco no confirmado responde `502`; el hub no reintenta.

Hub: `POST /api/deployments/settings?host=<id>` con `Idempotency-Key: <uuid>` y el mismo
cuerpo. Mantiene la comprobación de origen y de sesión y exige una verificación reciente
(passkey en el dominio principal, contraseña en el alternativo). Reglas:

- Solo acepta hosts con rol `instance`; en `apps-server` responde `400` sin llamar al
  agente.
- Crea una fila `operations` con `action: "deployment-settings"` y estado `pending` antes
  de llamar al agente.
- La clave de idempotencia es por host: repetirla devuelve la operación existente sin
  volver a escribir; usarla en otro host responde `409`.
- Si el host no está conectado, responde `503` sin crear operación.
- Un rechazo del agente queda `failed` y responde `400`; el mensaje del agente no se
  reenvía, para que ni una versión futura pueda convertir un valor en respuesta.
- Si la respuesta se pierde o el agente responde `5xx`, la operación queda `pending` y se
  responde `502`. No hay reintento automático.
- La respuesta correcta es
  `{ "ok": true, "status": "success", "operation": {…}, "result": { "release", "saved", "missingSettings" } }`.
  `saved` solo contiene nombres de la petición; un nombre ajeno en la respuesta del
  agente se descarta.

Tras el reemplazo, el agente invalida la caché de `/deployments`. La siguiente lectura
recalcula `retained` y ya no muestra `missing-configuration` para esa release, por lo que
el siguiente ciclo del seguidor encuentra el `.env` completo. El agente no lanza el
seguidor ni modifica el checkout.

### Pruebas

`agent/test_env_settings.py`: catálogo realista y repositorio Git temporal, aceptación
solo de faltantes, rechazo de desconocidos/existentes/no pedidos, valores inválidos sin
filtrarlos, pasos manuales, rol de apps, symlinks, escrituras concurrentes, copia previa,
modo del fichero, comillas, caché invalidada y ruta HTTP con secreto que no aparece en la
respuesta.

`tests/api-deployment-settings.test.ts`: sesión, origen, verificación reciente, host
`instance`, idempotencia, operaciones sin valores, rechazo del agente, respuesta incierta
sin reintento, host desconectado, respuestas incompletas y cuerpo estricto.

## Avisos y eventos de hoy (#25)

Esta sección es del hub: no añade endpoints al agente. El recolector sigue leyendo
`/metrics` como hasta ahora y, como máximo una vez por minuto y host, amplía la
evaluación con `GET /maintenance` y `GET /deployments?lines=1`. Un fallo de cualquiera de
las dos instantáneas no cierra avisos: la sección afectada se omite hasta que vuelva a
leerse.

### Avisos

Cada tipo tiene una clave estable y una única fila abierta por host (`alerts.hostId` +
`alerts.key`). Se abre cuando la condición aparece, se resuelve cuando desaparece y
`notify()` se llama exactamente una vez en cada transición; las recogidas repetidas con
el mismo estado no crean otra fila ni otro push. El `tag` del push es
`<hostId>:<key>` al abrir y `<hostId>:<key>-resolved` al recuperar.

| Clave | Origen | Se abre cuando | Se resuelve cuando | Gravedad |
| --- | --- | --- | --- | --- |
| `release-retained` | `deployments.retained` | Hay alguna release retenida | La lista queda vacía | `warning` |
| `deploy-failed` | `deployments.history` y `follower.failed` | El último despliegue es `rolled-back`, o queda un fallo sin un éxito posterior | Hay un éxito posterior o una release instalada estrictamente más nueva | `critical` |
| `backup-failed` | `maintenance.backup` | `status: "failed"` | `status: "ok"` | `critical` |
| `disk-health` | `maintenance.disks.devices` | Algún disco está `fail`, o `watch` por algo más que sectores pendientes, incorregibles o autotest | Ningún disco cumple lo anterior | `warning` / `critical` si hay `fail` |
| `disk-pending-increase` | `maintenance.disks.devices` | Algún disco trae `pendingSectorsBefore` | Ninguno lo trae y no hay discos `unknown` (salvo NVMe) | `critical` |
| `reboot-pending` | `maintenance.reboot` | `available` y `required: true` | `required: false` | `warning` |
| `stack-unit-failed` | `maintenance.failedUnits.stack` | Hay alguna unidad fallida del stack | La lista del stack queda vacía | `critical` |

Reglas de lectura:

- `failedUnits.other` nunca se usa: una unidad ajena al stack no abre
  `stack-unit-failed` ni aparece en su detalle.
- `release-retained` no se evalúa si el checkout no está disponible
  (`available: false`) o `degraded` incluye `git`, `checkout` o `follower`.
- `deploy-failed` no se evalúa si `follower` está degradado o no disponible. El archivo
  `failed-release.json` que `media-stack` conserva tras recuperarse no mantiene el aviso
  abierto: lo resuelve la historia o una instalada más nueva.
- `backup-failed` no se evalúa con `status: "unknown"` ni con `degraded` incluyendo
  `backup`; `disk-health` y `disk-pending-increase`, con `disks.available: false` o `degraded` incluyendo `disks`;
  `reboot-pending`, con `reboot.available: false`; `stack-unit-failed`, con `degraded`
  incluyendo `failedUnits`.
- Una instantánea ausente o inválida no produce señales: los avisos abiertos siguen
  abiertos, sin churn de push.

El hub devuelve los avisos por host en `GET /api/overview?host=<id>` (`alerts`, últimas
100 filas) y el contador autoritativo de abiertos en `openAlerts`. Ese número cuenta las
filas con `resolvedAt: null` del host seleccionado y es el que usa la barra lateral.

### Feed «Eventos de hoy»

`GET /api/events?host=<id>` devuelve el día natural de **Europe/Madrid** que contiene el
instante de la petición, no el día UTC. En el cambio de hora, el día dura 23 o 25 horas.

```json
{
  "host": { "id": "nas-home", "name": "NAS-HOME", "role": "instance" },
  "day": "2026-11-13",
  "timeZone": "Europe/Madrid",
  "events": [
    {
      "id": "deploy:v2.5.0:1763020800000",
      "kind": "deploy",
      "at": "2026-11-13T08:00:00.000Z",
      "status": "ok",
      "release": "v2.5.0",
      "action": null,
      "unit": null,
      "reason": null
    }
  ],
  "degraded": []
}
```

`kind` solo usa `deploy`, `health`, `retention`, `backup` o `security`; `status`, `ok`,
`failed`, `pending` o `info`. Las fuentes son:

| `kind` | Fuente | Campos |
| --- | --- | --- |
| `deploy` | `deployments.history[]` del día | `release`, `status` (`success` → `ok`, `rolled-back` → `failed`) |
| `deploy` | `operations` con acción `deploy-now`, `pause-follower` o `resume-follower` | `action`, `status` de la operación |
| `health` | `operations` con acción `check-health` (alias `health-check`, `health`) | `action`, `status` |
| `retention` | `deployments.retained[]` con `at` del día | `release`, `reason` |
| `backup` | `maintenance.backup` del día | `status` |
| `backup` | `operations` con acción `backup-now` (alias `backup`, `run-backup`) | `action`, `status` |
| `security` | `maintenance.units[]` con `kind: "security"` y `lastRun` del día | `unit`, `status` desde `result`/`state` |
| `security` | `operations` con acción `run-security` | `action`, `status` |

Las acciones de contenedor (`start`, `stop`, `restart`, `reboot`…) no entran en el feed.
Si una instantánea no responde, el feed sigue devolviendo las acciones del hub y añade
`maintenance` o `deployments` a `degraded`; una sección degradada se publica como
`maintenance:<sección>` o `deployments:<sección>`. Los eventos se ordenan del más
reciente al más antiguo y `id` es único en la respuesta.

### Pruebas

`tests/maintenance-alerts.test.ts`: las seis transiciones, unidades ajenas, instantáneas
ausentes/degradadas, release fallida recuperada por historia o por instalada más nueva.
`tests/collector-alerts.test.ts`: recolector contra PostgreSQL efímero y dos agentes
falsos, apertura/resolución única, repetición sin duplicados, dos hosts independientes,
degradación sin churn y push simulado (nunca real).
`tests/madrid-day.test.ts` y `tests/events.test.ts`: límites del día Europe/Madrid,
cambio de hora, mezcla de fuentes, orden y degradación parcial.
`tests/api-events.test.ts`: `GET /api/events`, host desconocido y `openAlerts` coherente
con los avisos abiertos del host.
