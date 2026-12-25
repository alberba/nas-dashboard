import hashlib
import http.client
import json
import os
import socket
import tempfile
import threading
import time
import unittest
from unittest import mock

import lifecycle
import server


def container_id(name):
    return hashlib.sha256(name.encode()).hexdigest()


def listed(name, state="exited", exit_code=0, project=None, service=None, status=None):
    labels = {}
    if project:
        labels["com.docker.compose.project"] = project
    if service:
        labels["com.docker.compose.service"] = service
    if status is None:
        status = "Up 2 hours" if state == "running" else "Exited (%s) 3 days ago" % exit_code
    return {
        "Id": container_id(name),
        "Names": ["/" + name],
        "Image": "example/" + name + ":1",
        "State": state,
        "Status": status,
        "Labels": labels,
    }


def inspected(name, running=False, labels=None):
    return {
        "Id": container_id(name),
        "Name": "/" + name,
        "State": {
            "Status": "running" if running else "exited",
            "Running": running,
            "Paused": False,
            "Restarting": False,
            "ExitCode": 0,
        },
        "Config": {"Labels": labels or {}},
    }


MEDIA = "media-stack"


class FakeDocker:
    def __init__(self, target, running=True):
        self.target = target
        self.running = running
        self.calls = []

    def __call__(self, method, path, body=None):
        self.calls.append((method, path, body))
        if method == "GET" and path == "/containers/" + self.target["Id"] + "/json":
            return self.target
        if method == "GET" and path == "/containers/json?all=true":
            if not self.running:
                return [self.target]
            return [
                listed("jellyfin", state="running", project=MEDIA, service="jellyfin"),
                self.target,
            ]
        if method == "DELETE":
            return None
        raise AssertionError("unexpected Docker call: %s %s" % (method, path))


class ContainerClassification(unittest.TestCase):
    def classify(self, items, protected=()):
        return {item["name"]: item for item in lifecycle.classify(items, protected)}

    def test_stopped_previews_outside_the_active_compose_project_are_orphans(self):
        items = [
            listed("jellyfin", state="running", project=MEDIA, service="jellyfin"),
            listed("homarr-v2-native-preview", project="homarr-preview", service="preview"),
            listed("homarr-v2-native-preview-mock"),
        ]
        records = self.classify(items)

        self.assertTrue(records["homarr-v2-native-preview"]["orphan"])
        self.assertTrue(records["homarr-v2-native-preview-mock"]["orphan"])
        self.assertFalse(records["homarr-v2-native-preview"]["recreateOnCompose"])

    def test_wire_and_wire_seed_that_completed_successfully_are_not_orphans(self):
        items = [
            listed("jellyfin", state="running", project=MEDIA, service="jellyfin"),
            listed("wire", project=MEDIA, service="wire", exit_code=0),
            listed("wire-seed", project=MEDIA, service="wire-seed", exit_code=0),
        ]
        records = self.classify(items)

        for name in ("wire", "wire-seed"):
            self.assertFalse(records[name]["orphan"])
            self.assertTrue(records[name]["oneShot"])
            self.assertEqual(records[name]["exitCode"], 0)

    def test_a_failed_one_shot_is_not_an_orphan_but_exposes_its_failure(self):
        items = [
            listed("jellyfin", state="running", project=MEDIA, service="jellyfin"),
            listed("wire", project=MEDIA, service="wire", exit_code=1),
        ]
        wire = self.classify(items)["wire"]

        self.assertFalse(wire["orphan"])
        self.assertTrue(wire["oneShot"])
        self.assertEqual(wire["exitCode"], 1)

    def test_a_stopped_service_of_the_active_project_warns_that_compose_recreates_it(self):
        items = [
            listed("jellyfin", state="running", project=MEDIA, service="jellyfin"),
            listed("sonarr", project=MEDIA, service="sonarr", exit_code=137),
        ]
        sonarr = self.classify(items)["sonarr"]

        self.assertFalse(sonarr["orphan"])
        self.assertTrue(sonarr["recreateOnCompose"])

    def test_running_and_protected_containers_are_never_orphans(self):
        items = [
            listed("standalone-preview", state="running"),
            listed("tailscale", project=MEDIA, service="tailscale"),
        ]
        records = self.classify(items, protected={"tailscale"})

        self.assertFalse(records["standalone-preview"]["orphan"])
        self.assertFalse(records["tailscale"]["orphan"])
        self.assertTrue(records["tailscale"]["protected"])


class ContainerRemoval(unittest.TestCase):
    def setUp(self):
        self.previous = server.docker
        self.previous_cache = server.container_cache
        self.name = "homarr-v2-native-preview"
        self.target = inspected(self.name)

    def tearDown(self):
        server.docker = self.previous
        server.container_cache = self.previous_cache

    def remove(self, confirmation=None, target=None):
        fake = FakeDocker(target or self.target)
        server.docker = fake
        try:
            result = server.execute(
                {
                    "action": "remove-container",
                    "id": (target or self.target)["Id"],
                    "confirmation": confirmation if confirmation is not None else self.name,
                }
            )
        except Exception:
            return fake, None
        return fake, result

    def test_removes_a_stopped_container_without_touching_volumes(self):
        fake, result = self.remove()

        deletes = [call for call in fake.calls if call[0] == "DELETE"]
        self.assertEqual(deletes, [("DELETE", "/containers/" + self.target["Id"] + "?v=0", None)])
        self.assertFalse(any("v=1" in call[1] for call in fake.calls))
        self.assertEqual(result["state"], "removed")
        self.assertEqual(result["name"], self.name)
        self.assertFalse(result["volumesRemoved"])

    def test_rejects_a_running_container_without_deleting_it(self):
        fake, result = self.remove(
            target=inspected(self.name, running=True)
        )

        self.assertIsNone(result)
        self.assertFalse(any(call[0] == "DELETE" for call in fake.calls))

    def test_rejects_a_protected_container_without_deleting_it(self):
        previous = server.PROTECTED
        server.PROTECTED = set(previous) | {self.name}
        try:
            fake, result = self.remove()
        finally:
            server.PROTECTED = previous

        self.assertIsNone(result)
        self.assertFalse(any(call[0] == "DELETE" for call in fake.calls))

    def test_rejects_an_inexact_confirmation_without_deleting_it(self):
        for confirmation in ("", "homarr-v2-native-preview ", "Homarr-v2-native-preview"):
            with self.subTest(confirmation=confirmation):
                fake, result = self.remove(confirmation=confirmation)
                self.assertIsNone(result)
                self.assertFalse(any(call[0] == "DELETE" for call in fake.calls))

    def test_rejects_an_invalid_identifier_before_calling_docker(self):
        fake = FakeDocker(self.target)
        server.docker = fake
        with self.assertRaises(ValueError):
            server.execute(
                {
                    "action": "remove-container",
                    "id": "bad;reboot",
                    "confirmation": self.name,
                }
            )
        self.assertEqual(fake.calls, [])

    def test_warns_when_the_active_project_will_recreate_the_container(self):
        labels = {
            "com.docker.compose.project": MEDIA,
            "com.docker.compose.service": "sonarr",
        }
        target = inspected("sonarr", labels=labels)
        fake, result = self.remove(confirmation="sonarr", target=target)

        self.assertTrue(result["recreateOnCompose"])
        self.assertEqual(result["composeService"], "sonarr")
        self.assertFalse(result["volumesRemoved"])



class SlowStop(unittest.TestCase):
    """A Unix socket daemon that needs longer than a normal call to stop."""

    SCALE = 0.05

    def setUp(self):
        self.state = "running"
        self.temp = tempfile.TemporaryDirectory()
        self.path = os.path.join(self.temp.name, "docker.sock")
        self.listener = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        self.listener.bind(self.path)
        self.listener.listen()
        self.thread = threading.Thread(target=self.serve, daemon=True)
        self.thread.start()

    def tearDown(self):
        # shutdown() wakes the accept() that close() alone would leave waiting.
        self.listener.shutdown(socket.SHUT_RDWR)
        self.listener.close()
        self.thread.join(timeout=5)
        self.temp.cleanup()

    def serve(self):
        while True:
            try:
                connection, _ = self.listener.accept()
            except OSError:
                return
            with connection:
                request = b""
                while b"\r\n\r\n" not in request:
                    request += connection.recv(4096)
                if request.startswith(b"POST"):
                    time.sleep(16 * self.SCALE)
                    self.state = "running" if b"/restart" in request else "exited"
                body = json.dumps(
                    {"Name": "/slow", "State": {"Status": self.state}}
                ).encode()
                try:
                    connection.sendall(
                        b"HTTP/1.1 200 OK\r\nContent-Length: %d\r\n\r\n%s" % (len(body), body)
                    )
                except OSError:
                    pass

    def test_stop_and_restart_outlast_the_grace_that_docker_gives_the_service(self):
        path, scale = self.path, self.SCALE

        class ScaledHTTP(server.UnixHTTP):
            """The real connect(), with this socket path and scaled timeouts."""

            def connect(self):
                class Scaled(socket.socket):
                    def settimeout(self, value):
                        super().settimeout(value * scale)

                    def connect(self, _):
                        super().connect(path)

                with mock.patch("server.socket.socket", Scaled):
                    super().connect()

        with mock.patch.object(server, "UnixHTTP", ScaledHTTP):
            for action, state in (("stop", "exited"), ("restart", "running")):
                with self.subTest(action=action):
                    self.assertEqual(
                        server.execute({"action": action, "id": "a" * 64}),
                        {"state": state},
                    )


class ActionsDuringUpdate(unittest.TestCase):
    """The real HTTP handler and update, with Docker and Compose simulated."""

    ACTIONS = ("start", "stop", "restart", "remove-container")

    def setUp(self):
        def service(name, service, project=MEDIA):
            return inspected(
                name,
                running=True,
                labels={
                    "com.docker.compose.project": project,
                    "com.docker.compose.service": service,
                    "com.docker.compose.project.working_dir": "/srv/" + project,
                },
            )

        self.items = {
            item["Id"]: item
            for item in (
                service("sonarr", "sonarr"),
                service("sonarr-2", "sonarr"),
                service("radarr", "radarr"),
                service("other-sonarr", "sonarr", project="other"),
                inspected("plain", running=True),
            )
        }
        self.sent = []
        self.executor = mock.Mock()
        update_docker = mock.Mock()
        update_docker.call.side_effect = self.docker
        for patch in (
            mock.patch.object(server, "docker", self.docker),
            mock.patch.object(server, "UPDATE_DOCKER", update_docker),
            mock.patch.object(server, "UPDATE_EXECUTOR", self.executor),
            mock.patch.object(server, "MAINTENANCE", mock.Mock(role="instance")),
            mock.patch.object(server, "TOKEN", "t" * 32),
            mock.patch.object(server, "allowed", lambda address: True),
            mock.patch.object(server, "container_cache", (0, [])),
        ):
            patch.start()
            self.addCleanup(patch.stop)
        self.httpd = server.HealthServer(("127.0.0.1", 0), server.Handler)
        thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(thread.join, 5)
        self.addCleanup(self.httpd.server_close)
        self.addCleanup(self.httpd.shutdown)

    def docker(self, method, path, body=None, timeout=None):
        if path.startswith("/containers/json"):
            return list(self.items.values())
        item = self.items[path.split("/")[2].split("?")[0]]
        if method == "GET":
            return item
        self.sent.append((method, path))
        if method == "POST":
            running = "/stop" not in path
            item["State"].update(
                Status="running" if running else "exited", Running=running
            )
        return None

    def post(self, action, name):
        connection = http.client.HTTPConnection(*self.httpd.server_address, timeout=10)
        try:
            connection.request(
                "POST",
                "/action",
                json.dumps(
                    {"action": action, "id": container_id(name), "confirmation": name}
                ),
                {"Authorization": "Bearer " + "t" * 32},
            )
            response = connection.getresponse()
            response.read()
            return response.status
        finally:
            connection.close()

    def test_rejects_actions_on_the_service_being_updated_and_accepts_the_rest(self):
        rejected, accepted = {}, {}

        def compose(argv, timeout=None):
            phase = "pull" if "pull" in argv else "up"
            for name in ("sonarr", "sonarr-2"):
                for action in self.ACTIONS:
                    rejected[phase, name, action] = self.post(action, name)
            self.assertEqual(self.sent, [])
            for name in ("radarr", "other-sonarr", "plain"):
                accepted[phase, name] = self.post("restart", name)
            self.sent.clear()
            return 0, ""

        self.executor.run_status.side_effect = compose
        self.assertEqual(self.post("update-container", "sonarr"), 200)
        self.assertEqual(len(rejected), 16)
        self.assertEqual(set(rejected.values()), {409})
        self.assertEqual(len(accepted), 6)
        self.assertEqual(set(accepted.values()), {200})
        self.assertEqual(self.post("stop", "sonarr"), 200)

    def test_accepts_actions_again_after_a_failed_or_expired_update(self):
        for outcome, status in (
            ([(1, "")], 400),
            ([(0, ""), (1, "")], 502),
            (TimeoutError(), 502),
        ):
            with self.subTest(outcome=outcome):
                self.executor.run_status.side_effect = outcome
                self.assertEqual(self.post("update-container", "sonarr"), status)
                self.assertEqual(self.post("restart", "sonarr"), 200)

    def test_an_update_waits_for_a_stop_in_progress_and_does_not_undo_it(self):
        stopping, finish = threading.Event(), threading.Event()
        plain_docker = self.docker

        def slow_docker(method, path, body=None, timeout=None):
            if "/stop" in path:
                stopping.set()
                finish.wait(5)
            return plain_docker(method, path, body, timeout)

        self.executor.run_status.return_value = (0, "")
        results = {}
        with mock.patch.object(server, "docker", slow_docker):
            stop = threading.Thread(
                target=lambda: results.update(stop=self.post("stop", "sonarr"))
            )
            stop.start()
            self.assertTrue(stopping.wait(5))
            update = threading.Thread(
                target=lambda: results.update(
                    update=self.post("update-container", "sonarr")
                )
            )
            update.start()
            update.join(0.3)
            finish.set()
            stop.join(5)
            update.join(5)
        self.assertEqual(results, {"stop": 200, "update": 400})
        self.executor.run_status.assert_not_called()


if __name__ == "__main__":
    unittest.main()
