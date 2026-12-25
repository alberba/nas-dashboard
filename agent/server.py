"""Private NAS agent. Only the Oracle server may call the authenticated API."""
import concurrent.futures
import contextlib
import hmac
import http.client
import ipaddress
import json
import math
import os
from pathlib import Path
import re
import shutil
import socket
import stat
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs, urlencode

import deployments
import env_settings
import helper_cleanup
import host_commands
import host_metrics
import lifecycle
import logs
import maintenance
import maintenance_actions
import updates


def configured_roots(enabled, media, torrents):
    if str(enabled).strip().lower() in ("0", "false", "no", "off"):
        return {}
    return {"media": Path(media), "torrents": Path(torrents)}


def allowed_networks(value):
    networks = []
    for entry in value.split(","):
        entry = entry.strip()
        if not entry:
            continue
        try:
            networks.append(ipaddress.ip_network(entry, strict=False))
        except ValueError:
            continue
    return networks


def allowed(address):
    try:
        client = ipaddress.ip_address(address)
    except ValueError:
        return False
    return any(client in network for network in ALLOWED_NETWORKS)


ROOTS = configured_roots(
    os.getenv("FILES_ENABLED", "true"),
    os.getenv("MEDIA_ROOT", "/nas/media"),
    os.getenv("TORRENTS_ROOT", "/nas/torrents"),
)
PROC = Path(os.getenv("HOST_PROC", "/host/proc"))
SYS = Path(os.getenv("HOST_SYS", "/host/sys"))
HOST_ROOT = Path(os.getenv("HOST_ROOT", "/host/root"))
TOKEN = os.getenv("AGENT_TOKEN", "")
# Agent token values published in the .env examples of the agent and the hub.
EXAMPLE_TOKENS = frozenset(
    {
        "replace-with-a-random-secret-of-at-least-32-characters",
        "replace-with-another-random-secret-of-at-least-32-characters",
        "the-same-secret-as-the-nas-agent",
    }
)
ALLOWED_NETWORKS = allowed_networks(os.getenv("ALLOWED_IPS", "127.0.0.1"))
PROTECTED = updates.protected_names(os.getenv("PROTECTED_CONTAINERS", ""))
ALLOW_REBOOT = os.getenv("ALLOW_REBOOT", "true").strip().lower() not in (
    "0",
    "false",
    "no",
    "off",
)
MAINTENANCE = maintenance.Maintenance.from_env(protected=PROTECTED)
COMMANDS = host_commands.HostCommands(
    role=MAINTENANCE.role,
    unit_names=MAINTENANCE.unit_names,
    executor=maintenance.HostExecutor(),
)
ACTIONS = maintenance_actions.MaintenanceActions.from_env()
DEPLOYMENTS = deployments.Deployments.from_env()
ENV_SETTINGS = env_settings.EnvSettings(DEPLOYMENTS)
LOCK = threading.RLock()
# Serialises Docker and host actions, which can take a minute, without making
# metrics, logs and the health mark wait for LOCK. Taken before LOCK.
ACTION_LOCK = threading.Lock()
# The hub gives up on an answer after 45 s: an action that queued for longer
# would run once the user was told that it could not be confirmed.
ACTION_WAIT_SECONDS = 5
UPDATE_LOCK = threading.Lock()
# (Compose project, service) being updated. Compose recreates every container of
# the service, so the mark is not one id. Set while holding ACTION_LOCK.
updating_service = None


class ActionConflict(ValueError):
    """The action was rejected, before sending anything, by one in progress."""


# Progress mark of the serve loop. It lives in the container tmpfs and only the
# probe of this same container reads it; the Docker healthcheck never reaches
# the network, the Docker socket or the host.
#
# Tolerance: the image probes every 30 s with 3 retries, so 90 s covers three
# missed probes and ordinary protected operations (bounded metrics and logs).
# Writes are rate-limited to one per 2 s.
HEALTH_FILE = Path(os.getenv("AGENT_HEALTH_FILE", "/tmp/hub-agent-health.json"))
HEALTH_STALE_SECONDS = 90
HEALTH_WRITE_SECONDS = 2
HEALTH_FUTURE_TOLERANCE_SECONDS = 5
HEALTH_MAX_BYTES = 512


def process_start_identity(pid=None, proc=Path("/proc")):
    """Boot identity (field 22 of /proc/<pid>/stat) of a live PID."""
    pid = os.getpid() if pid is None else pid
    try:
        raw = (Path(proc) / str(pid) / "stat").read_text()
    except OSError:
        return None
    end = raw.rfind(")")
    if end < 0:
        return None
    fields = raw[end + 1:].split()
    # fields[0] is field 3 (state): starttime is field 22, index 19.
    if len(fields) <= 19 or not fields[19].isdigit():
        return None
    return fields[19]


def write_health_mark(path, mark):
    """Atomically replaces a small private mark: 0600, never a symlink target."""
    payload = json.dumps(mark).encode()
    if len(payload) > HEALTH_MAX_BYTES:
        raise ValueError("La marca de salud es demasiado grande")
    path = Path(path)
    temporary = path.with_name("%s.%d.tmp" % (path.name, os.getpid()))
    descriptor = None
    for attempt in (0, 1):
        try:
            descriptor = os.open(
                temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600
            )
            break
        except FileExistsError:
            if attempt:
                raise
            try:
                os.unlink(temporary)
            except OSError:
                pass
    try:
        with os.fdopen(descriptor, "wb") as handle:
            handle.write(payload)
        os.replace(temporary, path)
    except Exception:
        try:
            os.unlink(temporary)
        except OSError:
            pass
        raise


class HealthMark:
    """Writer bounded by its own write interval; it never runs on a timer."""

    def __init__(
        self,
        path=None,
        now=None,
        pid=None,
        proc=None,
        minimum_interval=HEALTH_WRITE_SECONDS,
    ):
        self.path = Path(path) if path is not None else HEALTH_FILE
        self.now = now or time.time
        self.pid = os.getpid() if pid is None else pid
        self.proc = Path(proc) if proc is not None else Path("/proc")
        self.minimum_interval = max(0.0, float(minimum_interval))
        self.last = 0.0

    def invalidate(self):
        try:
            self.path.unlink()
        except OSError:
            pass

    def refresh(self):
        current = self.now()
        if self.last and current - self.last < self.minimum_interval:
            return False
        identity = process_start_identity(self.pid, self.proc)
        if identity is None:
            return False
        try:
            write_health_mark(
                self.path,
                {
                    "progressAt": current,
                    "pid": self.pid,
                    "startedAt": identity,
                },
            )
        except (OSError, ValueError):
            return False
        self.last = current
        return True


HEALTH = HealthMark()


class HealthServer(ThreadingHTTPServer):
    """Publishes progress from the serve loop only while the request LOCK is free."""

    health = HEALTH

    def service_actions(self):
        if not LOCK.acquire(blocking=False):
            return
        try:
            self.health.refresh()
        finally:
            LOCK.release()


def read_health_check(path=None, now=None, proc=None):
    """Read-only probe: never starts the server, its threads or host work."""
    path = Path(path) if path is not None else HEALTH_FILE
    now = time.time() if now is None else now
    proc = Path(proc) if proc is not None else Path("/proc")
    try:
        info = path.lstat()
    except FileNotFoundError:
        return False, "missing"
    except OSError:
        return False, "unreadable"
    if stat.S_ISLNK(info.st_mode):
        return False, "unsafe"
    if not stat.S_ISREG(info.st_mode):
        return False, "unreadable"
    if info.st_mode & 0o077:
        return False, "unsafe"
    if info.st_size > HEALTH_MAX_BYTES:
        return False, "malformed"
    try:
        raw = path.read_text()
    except OSError:
        return False, "unreadable"
    try:
        value = json.loads(raw)
    except ValueError:
        return False, "malformed"
    if not isinstance(value, dict):
        return False, "malformed"
    progress = value.get("progressAt")
    pid = value.get("pid")
    started = value.get("startedAt")
    if (
        isinstance(progress, bool)
        or not isinstance(progress, (int, float))
        # json.loads accepts the non-standard NaN token: it is neither future
        # nor stale, so it would pin health forever. The Node probe of the
        # worker rejects it too.
        or not math.isfinite(progress)
        or isinstance(pid, bool)
        or not isinstance(pid, int)
        or pid <= 0
        or not isinstance(started, str)
        or not re.fullmatch(r"\d{1,24}", started)
    ):
        return False, "malformed"
    if progress > now + HEALTH_FUTURE_TOLERANCE_SECONDS:
        return False, "future"
    if now - progress > HEALTH_STALE_SECONDS:
        return False, "stale"
    if not (proc / str(pid)).is_dir():
        return False, "dead_pid"
    identity = process_start_identity(pid, proc)
    if identity is None:
        return False, "identity_unreadable"
    if identity != started:
        return False, "wrong_start"
    return True, "ok"


def run_health_check(path=None, now=None, proc=None):
    ok, reason = read_health_check(path=path, now=now, proc=proc)
    if not ok:
        print(
            "Marca de salud del agente no válida (%s)" % reason,
            file=sys.stderr,
            flush=True,
        )
    return 0 if ok else 1



UPDATE_DOCKER = maintenance.DockerSocket(timeout=15)
UPDATE_EXECUTOR = maintenance.HostExecutor()
HELPERS = helper_cleanup.shared_registry()
HELPER_REAPER = helper_cleanup.HelperReaper(
    docker=maintenance.DockerSocket(timeout=8),
    registry=HELPERS,
)


class UnixHTTP(http.client.HTTPConnection):
    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.sock.settimeout(self.timeout)
        self.sock.connect("/var/run/docker.sock")


def docker(method, path, body=None, timeout=8):
    with contextlib.closing(UnixHTTP("localhost", timeout=timeout)) as conn:
        conn.request(method, "/v1.45" + path, json.dumps(body) if body is not None else None,
                     {"Content-Type": "application/json"})
        response = conn.getresponse()
        data = response.read()
        if response.status >= 400:
            raise ValueError("Docker no pudo completar la operación (%s)" % response.status)
        return json.loads(data) if data else None


def docker_logs(ident, since, lines):
    """Read one bounded snapshot of a container's logs. Never follows."""
    query = [("stdout", "1"), ("stderr", "1"), ("timestamps", "1"), ("tail", str(lines))]
    if since:
        query.append(("since", since))
    with contextlib.closing(UnixHTTP("localhost", timeout=15)) as conn:
        conn.request("GET", "/v1.45/containers/" + ident + "/logs?" + urlencode(query))
        response = conn.getresponse()
        data = response.read(logs.MAX_PAYLOAD + 1)
        if response.status >= 400:
            raise ValueError("Docker no pudo leer los registros (%s)" % response.status)
        if len(data) > logs.MAX_PAYLOAD:
            raise ValueError("Los registros superan el tamaño permitido")
        return data


def container_logs(ident, lines, since):
    if not isinstance(ident, str) or not re.fullmatch(r"[a-f0-9]{64}", ident):
        raise ValueError("Contenedor no válido")
    limit = logs.parse_line_count(lines)
    mark = logs.parse_since(since)
    # Docker's tail keeps the newest lines: after a mark it would drop the ones
    # that follow it, so format_lines applies the limit going forward instead.
    payload = docker_logs(ident, mark.unix if mark else "",
                          logs.MAX_LINES if mark else limit)
    entries, truncated, cursor = logs.format_lines(payload, mark, limit)
    return {"id": ident, "lines": entries, "truncated": truncated,
            "cursor": cursor or (since or None)}


def trash_expired(box):
    """An unusable record never expires: its content is kept."""
    try:
        return json.loads((box / "record.json").read_text())["expiresAt"] <= time.time()
    except (OSError, ValueError, KeyError, TypeError):
        return False


# Nothing enters the trash any more: remove this purge, and the write access of its mounts, once no .hub-trash is left.
def purge_expired_trash():
    """One pass, without LOCK: a large delete can take hours.

    The record goes last, so an interrupted delete is retried. Earlier agents
    renamed a box to ``<id>.purge`` before deleting it: those are finished too.
    """
    for root in ROOTS.values():
        base = root / ".hub-trash"
        if base.is_symlink() or not base.is_dir():
            continue
        for box in list(base.iterdir()):
            if box.is_symlink() or not re.fullmatch(r"[a-f0-9-]{36}(\.purge)?", box.name):
                continue
            if box.suffix != ".purge" and not trash_expired(box):
                continue
            data = box / "data"
            try:
                if data.is_dir() and not data.is_symlink():
                    shutil.rmtree(data, ignore_errors=True)
                else:
                    data.unlink(missing_ok=True)
                if os.path.lexists(data):
                    raise OSError("No se pudo borrar todo el contenido")
                shutil.rmtree(box)
            except OSError:
                print("No se pudo borrar un elemento de la papelera", flush=True)


HOST = host_metrics.HostSampler()
container_cache = (0, [])
container_previous = {}


def configured_extra_filesystems():
    entries = []
    appdata = os.getenv("APPDATA_ROOT")
    if appdata:
        entries.append(("Datos de apps", appdata))
    entries.extend(
        host_metrics.parse_extra_filesystems(os.getenv("EXTRA_FILESYSTEMS", ""))
    )
    return entries


EXTRA_FILESYSTEMS = configured_extra_filesystems()


unhealthy_observed_since = {}


def container_stat(item, active=None, protected=None, now=None):
    result = lifecycle.classify_one(
        item,
        active if active is not None else set(),
        protected if protected is not None else PROTECTED,
    )
    ident = result["id"]
    if result["state"] == "running" and "(unhealthy)" in item.get("Status", ""):
        unhealthy_observed_since.setdefault(ident, time.time())
    else:
        unhealthy_observed_since.pop(ident, None)
    result["healthObservedSince"] = unhealthy_observed_since.get(ident)
    project = result["composeProject"]
    service = result["composeService"]
    result.update({
        "image": item["Image"],
        "status": item["Status"],
        "cpu": None,
        "memory": None,
        "network": None,
        "compose": {"project": project, "service": service} if project and service else None,
    })
    if result["state"] != "running":
        container_previous.pop(ident, None)
        return result
    ident = result["id"]
    try:
        st = docker("GET", "/containers/" + ident + "/stats?stream=false&one-shot=true")
        cpu = st["cpu_stats"]
        total, system = cpu["cpu_usage"]["total_usage"], cpu.get("system_cpu_usage", 0)
        previous = container_previous.get(ident)
        if previous and system > previous[1]:
            result["cpu"] = round((total - previous[0]) / (system - previous[1]) * cpu.get("online_cpus", 1) * 100, 1)
        mem = st.get("memory_stats", {})
        result["memory"] = max(0, mem.get("usage", 0) - mem.get("stats", {}).get("inactive_file", 0))
        received = sent = 0
        for network in (st.get("networks") or {}).values():
            received += network.get("rx_bytes", 0)
            sent += network.get("tx_bytes", 0)
        timestamp = time.time() if now is None else now
        result["network"] = {"rx": None, "tx": None}
        if previous and timestamp > previous[4]:
            elapsed = timestamp - previous[4]
            if received >= previous[2]:
                result["network"]["rx"] = max(0.0, (received - previous[2]) / elapsed)
            if sent >= previous[3]:
                result["network"]["tx"] = max(0.0, (sent - previous[3]) / elapsed)
        container_previous[ident] = (total, system, received, sent, timestamp)
    except Exception:
        pass
    return result


def metrics():
    global container_cache
    sample = HOST.sample(PROC, SYS, ROOTS, EXTRA_FILESYSTEMS, HOST_ROOT)
    now = sample["timestamp"]
    if now - container_cache[0] > 10:
        items = docker("GET", "/containers/json?all=true")
        # The watch inventory never enrols the agent's own transient helpers;
        # the reaper reads the unfiltered Docker list separately.
        items = [
            item for item in items if not helper_cleanup.is_agent_helper(item)
        ]
        active = lifecycle.active_projects(items, PROTECTED)
        with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
            container_cache = (
                now,
                list(
                    pool.map(
                        lambda item: container_stat(item, active, now=now), items
                    )
                ),
            )
    result = {
        **sample,
        "hostname": os.getenv("NAS_NAME", "NAS"),
        "containers": container_cache[1],
    }
    # The date comes from the cached Docker list, not from this sample. A
    # repeated cache keeps the same mark so the hub never treats a copy as new
    # evidence; agents before this field simply omit it.
    if container_cache[0]:
        result["containersObservedAt"] = container_cache[0]
    return result


def forget_containers():
    """Waits for a sample in progress, so it cannot store a list older than the action."""
    global container_cache
    with LOCK:
        container_cache = (0, [])


def update_container(body):
    """One Compose pull+up, outside the short request lock, never in parallel."""
    global updating_service
    ident = body.get("id", "")
    if not lifecycle.valid_id(ident):
        raise ValueError("Contenedor no válido")
    if not UPDATE_LOCK.acquire(blocking=False):
        raise ValueError("Ya hay una actualización en curso en este host")
    try:
        # The slot lets an action already sent finish: run_update() then sees its result.
        with action_slot():
            item = docker("GET", "/containers/" + ident + "/json")
            updating_service = (lifecycle.project_of(item), lifecycle.service_of(item))
        result = updates.run_update(
            UPDATE_DOCKER,
            UPDATE_EXECUTOR,
            ident,
            role=MAINTENANCE.role,
            stack_path=os.getenv("MEDIA_STACK_CHECKOUT_PATH"),
            protected=PROTECTED,
        )
    finally:
        updating_service = None
        UPDATE_LOCK.release()
    forget_containers()
    MAINTENANCE.invalidate_container(result.get("image"))
    return result


@contextlib.contextmanager
def action_slot():
    """Holds ACTION_LOCK, or rejects the action before anything was sent."""
    if not ACTION_LOCK.acquire(timeout=ACTION_WAIT_SECONDS):
        raise ValueError("Hay otra operación en curso en este host")
    try:
        yield
    finally:
        ACTION_LOCK.release()


def reject_while_updating(item):
    service = lifecycle.service_of(item)
    if service and (lifecycle.project_of(item), service) == updating_service:
        raise ActionConflict("El contenedor se está actualizando; espera a que termine")


def execute(body):
    action = body.get("action")
    if action in ("start", "stop", "restart"):
        ident = body.get("id", "")
        if not re.fullmatch(r"[a-f0-9]{64}", ident):
            raise ValueError("Contenedor no válido")
        item = docker("GET", "/containers/" + ident + "/json")
        if item["Name"].lstrip("/") in PROTECTED:
            raise ValueError("Servicio de infraestructura protegido")
        reject_while_updating(item)
        # Docker waits up to t before killing the service: outlast it, within
        # the 45 s that the hub allows for an action.
        docker("POST", "/containers/" + ident + "/" + action + "?t=15", timeout=25)
        forget_containers()
        state = docker("GET", "/containers/" + ident + "/json")["State"]["Status"]
        if (action == "stop" and state == "running") or (action != "stop" and state != "running"):
            raise ValueError("La operación no alcanzó el estado esperado")
        return {"state": state}
    if action == "remove-container":
        ident = body.get("id", "")
        if not lifecycle.valid_id(ident):
            raise ValueError("Contenedor no válido")
        item = docker("GET", "/containers/" + ident + "/json")
        reject_while_updating(item)
        name = lifecycle.require_removable(item, body.get("confirmation"), PROTECTED)
        items = docker("GET", "/containers/json?all=true")
        result = lifecycle.removal_result(item, items, PROTECTED, name)
        # Never pass v=1: named and anonymous volumes stay on the host.
        docker("DELETE", "/containers/" + ident + "?v=0")
        forget_containers()
        return result
    if action == "reboot":
        if not ALLOW_REBOOT:
            raise ValueError("Reinicio no permitido en este host")
        helper = docker("POST", "/containers/create", {
            "Image": "hub-agent:1", "Entrypoint": ["nsenter"],
            "Cmd": ["-t", "1", "-m", "-u", "-i", "-n", "-p", "--", "/sbin/reboot"],
            "Labels": HELPERS.labels("reboot"),
            "HostConfig": {"Privileged": True, "PidMode": "host", "AutoRemove": True}})
        ident = helper["Id"]
        HELPERS.enrol(ident, "reboot")
        try:
            docker("POST", "/containers/" + ident + "/start")
        except Exception:
            # The start failed; the sweep may collect it once the grace expires.
            HELPERS.release(ident)
            raise
        # The command is running. Keep it out of the reaper: AutoRemove owns it.
        HELPERS.protect(ident)
        return {"state": "requested"}
    raise ValueError("Acción no permitida")


class Handler(BaseHTTPRequestHandler):
    # Socket inactivity limit: a peer that vanished must not keep its thread.
    timeout = 30

    def log_message(self, fmt, *args):
        # Never log query strings or bearer credentials.
        pass

    def respond(self, status, data):
        raw = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def read_json(self, limit):
        """Reads the request body; never call it while holding a lock."""
        size = int(self.headers.get("Content-Length", 0))
        if not 0 < size <= limit:
            raise ValueError("Solicitud no válida")
        try:
            raw = self.rfile.read(size)
        except TimeoutError:
            raise ValueError("Solicitud incompleta") from None
        return json.loads(raw)

    def handle_request(self):
        if not allowed(self.client_address[0]) or not TOKEN or not hmac.compare_digest(self.headers.get("Authorization", ""), "Bearer " + TOKEN):
            self.respond(401, {"error": "No autorizado"})
            return
        route = urlparse(self.path)
        try:
            if self.command == "GET" and route.path == "/maintenance":
                # Snapshot reads run outside the global lock so metrics and actions
                # are not blocked by the slower host/Docker queries.
                self.respond(200, MAINTENANCE.snapshot())
                return
            if self.command == "GET" and route.path == "/deployments":
                query = parse_qs(route.query)
                lines = deployments.parse_line_count(
                    query.get(
                        "lines", [str(deployments.DEFAULT_JOURNAL_LINES)]
                    )[0]
                )
                self.respond(200, DEPLOYMENTS.snapshot(lines))
                return
            if self.command == "POST" and route.path == "/deployments/settings":
                body = self.read_json(env_settings.MAX_REQUEST_BYTES)
                self.respond(200, ENV_SETTINGS.save(body))
                return
            if self.command == "POST" and route.path == "/action":
                body = self.read_json(8192)
                if not isinstance(body, dict):
                    raise ValueError("Solicitud no válida")
                if body.get("action") == "update-container":
                    # Pulling can take minutes: keep /metrics and /logs free.
                    self.respond(200, update_container(body))
                    return
                with action_slot():
                    result = execute(body)
                self.respond(200, result)
                return
            if self.command == "POST" and route.path == "/command":
                body = self.read_json(2048)
                if not isinstance(body, dict) or set(body) != {"command"}:
                    raise ValueError("Solicitud no válida")
                try:
                    command = body["command"]
                    if not isinstance(command, str):
                        raise ValueError("Comando de host no permitido")
                    if command in host_commands.COMMAND_NAMES:
                        with action_slot():
                            result = COMMANDS.execute(command)
                    elif command in maintenance_actions.COMMAND_NAMES:
                        with action_slot():
                            result = ACTIONS.execute(command)
                    else:
                        raise ValueError("Comando de host no permitido")
                finally:
                    # It waits for a snapshot in progress, so it runs unlocked.
                    MAINTENANCE.invalidate()
                self.respond(200, result)
                return
            with LOCK:
                if self.command == "GET" and route.path == "/metrics":
                    result = metrics()
                elif self.command == "GET" and route.path == "/logs":
                    query = parse_qs(route.query)
                    result = container_logs(query.get("id", [""])[0],
                                            query.get("lines", [str(logs.DEFAULT_LINES)])[0],
                                            query.get("since", [""])[0])
                else:
                    self.respond(404, {"error": "No encontrado"})
                    return
            self.respond(200, result)
        except ActionConflict as exc:
            self.respond(409, {"error": str(exc)})
        except (ValueError, KeyError) as exc:
            self.respond(400, {"error": str(exc) if isinstance(exc, ValueError) else "Solicitud no válida"})
        except (OSError, http.client.HTTPException):
            status = 502 if self.command == "POST" else 503
            self.respond(status, {"error": "No se pudo confirmar el resultado; comprueba el estado antes de repetir la operación"})

    do_GET = do_POST = handle_request


def cleanup_loop():
    while True:
        try:
            purge_expired_trash()
        except Exception:
            print("No se pudo completar la limpieza de la papelera", flush=True)
        time.sleep(3600)


def helper_cleanup_loop():
    """Reaps stopped owned helpers without holding the HTTP request lock."""
    while True:
        try:
            HELPER_REAPER.sweep()
        except Exception:
            HELPERS.mark_indeterminate()
            print("No se pudo completar la recogida de ayudantes", flush=True)
        time.sleep(helper_cleanup.SWEEP_SECONDS)


if __name__ == "__main__":
    if "--health-check" in sys.argv:
        raise SystemExit(run_health_check())
    if len(TOKEN) < 32:
        raise SystemExit("AGENT_TOKEN debe tener al menos 32 caracteres")
    if TOKEN in EXAMPLE_TOKENS:
        raise SystemExit("AGENT_TOKEN conserva el valor de ejemplo; genera uno propio")
    # A mark left by a previous process in the same tmpfs never means health.
    HEALTH.invalidate()
    threading.Thread(target=cleanup_loop, daemon=True).start()
    threading.Thread(target=helper_cleanup_loop, daemon=True).start()
    httpd = HealthServer((os.getenv("BIND_IP", "127.0.0.1"), 9450), Handler)
    try:
        httpd.serve_forever()
    finally:
        HEALTH.invalidate()
