import json
import time
import unittest
from unittest import mock

import smart


class QueueExecutor:
    """Answers each scan with the next queued output and its disks with the following ones.

    Disks are read in parallel, so their outputs are assigned by device.
    """

    def __init__(self, *outputs):
        self.outputs = list(outputs)
        self.disks = {}
        self.calls = []

    def run(self, argv, timeout=8):
        self.calls.append((list(argv), timeout))
        if "--scan-open" in argv:
            output = self.outputs.pop(0)
            for device in smart.parse_scan(output):
                self.disks[device["name"]] = self.outputs.pop(0)
        else:
            output = self.disks.pop(argv[-1])
        if isinstance(output, Exception):
            raise output
        if callable(output):
            return output(argv)
        return output


def scan(*devices):
    return json.dumps(
        {
            "json_format_version": [1, 0],
            "smartctl": {
                "version": [7, 4],
                "svn_revision": "5530",
                "platform_info": "x86_64-linux-6.12.0",
                "build_info": "(local build)",
                "argv": ["smartctl", "--scan-open", "--json"],
                "exit_status": 0,
            },
            "devices": [
                {
                    "name": name,
                    "info_name": name,
                    "type": kind,
                    "protocol": "NVME" if kind == "nvme" else "ATA",
                }
                for name, kind in devices
            ],
        }
    )


def sata(
    name="/dev/sda",
    *,
    model="WDC WD40EFRX-68N32N0",
    serial="WD-WCC7K0XXXXXX",
    temperature=34,
    reallocated=0,
    passed=True,
    with_smart=True,
    pending=0,
    uncorrectable=0,
    self_tests=(),
):
    payload = {
        "json_format_version": [1, 0],
        "smartctl": {
            "version": [7, 4],
            "svn_revision": "5530",
            "platform_info": "x86_64-linux-6.12.0",
            "argv": ["smartctl", "--json", "--all", name],
            "exit_status": 0,
        },
        "device": {
            "name": name,
            "info_name": name,
            "type": "ata",
            "protocol": "ATA",
        },
        "model_name": model,
        "serial_number": serial,
        "firmware_version": "82.00A82",
        "user_capacity": {"blocks": 7814037168, "bytes": 4000787030016},
        "logical_block_size": 512,
        "rotation_rate": 5400,
    }
    if with_smart:
        payload["smart_status"] = {"passed": passed}
        payload["temperature"] = {"current": temperature}
        payload["power_on_time"] = {"hours": 19752}
        payload["ata_smart_attributes"] = {
            "revision": 16,
            "table": [
                {
                    "id": 5,
                    "name": "Reallocated_Sector_Ct",
                    "value": 200,
                    "worst": 200,
                    "thresh": 140,
                    "when_failed": "",
                    "flags": {},
                    "raw": {"value": reallocated, "string": str(reallocated)},
                },
                {
                    "id": 194,
                    "name": "Temperature_Celsius",
                    "value": 118,
                    "worst": 99,
                    "thresh": 0,
                    "when_failed": "",
                    "flags": {},
                    "raw": {"value": temperature, "string": str(temperature)},
                },
                {"id": 197, "raw": {"value": pending, "string": str(pending)}},
                {
                    "id": 198,
                    "raw": {"value": uncorrectable, "string": str(uncorrectable)},
                },
            ],
        }
        payload["ata_smart_self_test_log"] = {
            "standard": {
                "revision": 1,
                "table": [{"status": status} for status in self_tests],
            }
        }
    return json.dumps(payload)


def nvme(
    name="/dev/nvme0n1",
    *,
    model="Samsung SSD 970 EVO Plus 2TB",
    serial="S4EWNX0R123456",
    temperature=41,
    wear=3,
    passed=True,
    critical=0,
    with_smart=True,
):
    payload = {
        "json_format_version": [1, 0],
        "smartctl": {
            "version": [7, 4],
            "svn_revision": "5530",
            "platform_info": "x86_64-linux-6.12.0",
            "argv": ["smartctl", "--json", "--all", name],
            "exit_status": 0,
        },
        "device": {
            "name": name,
            "info_name": name,
            "type": "nvme",
            "protocol": "NVME",
        },
        "model_name": model,
        "serial_number": serial,
        "firmware_version": "2B2QEXM7",
        "user_capacity": {"blocks": 3907029168, "bytes": 2000398934016},
        "logical_block_size": 512,
    }
    if with_smart:
        payload["smart_status"] = {"passed": passed}
        payload["temperature"] = {"current": temperature}
        payload["nvme_smart_health_information_log"] = {
            "critical_warning": critical,
            "temperature": temperature,
            "available_spare": 100,
            "available_spare_threshold": 10,
            "percentage_used": wear,
            "data_units_read": 123456789,
            "data_units_written": 987654321,
            "host_reads": 12345678,
            "host_writes": 87654321,
            "controller_busy_time": 1234,
            "power_cycles": 321,
            "power_on_hours": 12000,
            "unsafe_shutdowns": 7,
            "media_errors": 0,
            "num_err_log_entries": 0,
        }
    return json.dumps(payload)


class SmartMonitorTest(unittest.TestCase):
    def test_reads_three_wd_red_and_two_nvme_from_the_host_scan(self):
        executor = QueueExecutor(
            scan(
                ("/dev/sda", "ata"),
                ("/dev/sdb", "ata"),
                ("/dev/sdc", "ata"),
                ("/dev/nvme0n1", "nvme"),
                ("/dev/nvme1n1", "nvme"),
            ),
            sata("/dev/sda", serial="WD-WCC7K0AAAAAA"),
            sata("/dev/sdb", serial="WD-WCC7K0BBBBBB"),
            sata("/dev/sdc", serial="WD-WCC7K0CCCCCC"),
            nvme("/dev/nvme0n1", serial="S4EWNX0R000001"),
            nvme(
                "/dev/nvme1n1",
                model="Samsung SSD 990 PRO 4TB",
                serial="S6Z1NJ0T000002",
                wear=7,
            ),
        )

        section = smart.SmartMonitor(executor=executor).read()

        self.assertTrue(section["available"])
        self.assertEqual(len(section["devices"]), 5)
        self.assertEqual(
            [device["kind"] for device in section["devices"]],
            ["sata", "sata", "sata", "nvme", "nvme"],
        )
        self.assertEqual(
            [device["device"] for device in section["devices"]],
            ["sda", "sdb", "sdc", "nvme0n1", "nvme1n1"],
        )
        self.assertEqual(
            [device["model"] for device in section["devices"][:3]],
            ["WDC WD40EFRX-68N32N0"] * 3,
        )
        self.assertEqual(section["devices"][0]["size"], 4000787030016)
        self.assertEqual(section["devices"][0]["temperature"], 34)
        self.assertEqual(section["devices"][0]["reallocatedSectors"], 0)
        self.assertIsNone(section["devices"][0]["wear"])
        self.assertEqual(section["devices"][3]["wear"], 3)
        self.assertIsNone(section["devices"][3]["reallocatedSectors"])
        self.assertEqual(section["devices"][3]["size"], 2000398934016)
        self.assertEqual(
            [device["status"] for device in section["devices"]],
            ["ok", "ok", "ok", "ok", "ok"],
        )
        commands = [argv for argv, _timeout in executor.calls]
        self.assertEqual(commands[0], ["smartctl", "--scan-open", "--json"])
        self.assertIn(["smartctl", "--json", "--all", "-d", "ata", "/dev/sda"], commands)
        self.assertIn(
            ["smartctl", "--json", "--all", "-d", "nvme", "/dev/nvme0n1"], commands
        )
        self.assertEqual(len(commands), 6)

    def test_accepts_the_broadcast_nvme_names_returned_by_the_real_scan(self):
        executor = QueueExecutor(
            scan(("/dev/nvme0", "nvme"), ("/dev/nvme1", "nvme")),
            nvme("/dev/nvme0", serial="S4EWNX0R000001"),
            nvme("/dev/nvme1", serial="S6Z1NJ0T000002"),
        )

        section = smart.SmartMonitor(executor=executor).read()

        self.assertEqual(
            [device["device"] for device in section["devices"]], ["nvme0", "nvme1"]
        )
        self.assertEqual(
            [device["kind"] for device in section["devices"]], ["nvme", "nvme"]
        )
        self.assertIn(
            ["smartctl", "--json", "--all", "-d", "nvme", "/dev/nvme0"],
            [argv for argv, _timeout in executor.calls],
        )

    def test_smartctl_is_only_invoked_with_fixed_read_only_commands(self):
        executor = QueueExecutor(
            scan(("/dev/sda", "ata")),
            sata(),
        )

        smart.SmartMonitor(executor=executor).read()

        for argv, _timeout in executor.calls:
            self.assertEqual(argv[0], "smartctl")
            for forbidden in (
                "-t",
                "--test",
                "-s",
                "--smart",
                "-o",
                "--offlineauto",
                "-S",
                "--saveauto",
                "-X",
                "--abort",
            ):
                self.assertNotIn(forbidden, argv)

    def test_reallocated_sectors_above_the_default_threshold_are_a_warning(self):
        executor = QueueExecutor(scan(("/dev/sda", "ata")), sata(reallocated=1))

        device = smart.SmartMonitor(executor=executor).read()["devices"][0]

        self.assertEqual(device["reallocatedSectors"], 1)
        self.assertEqual(device["status"], "watch")
        self.assertIn("reallocated_threshold", device["issues"])

    def test_an_increase_over_the_previous_reading_is_a_warning_below_the_threshold(self):
        executor = QueueExecutor(
            scan(("/dev/sda", "ata")),
            sata(reallocated=3),
            scan(("/dev/sda", "ata")),
            sata(reallocated=4),
            scan(("/dev/sda", "ata")),
            sata(reallocated=4),
        )
        monitor = smart.SmartMonitor(executor=executor, reallocated_threshold=10)

        first = monitor.read()["devices"][0]
        increased = monitor.read()["devices"][0]
        unchanged = monitor.read()["devices"][0]

        self.assertEqual(first["status"], "ok")
        self.assertNotIn("reallocated_increase", first["issues"])
        self.assertEqual(increased["reallocatedSectors"], 4)
        self.assertEqual(increased["status"], "watch")
        self.assertIn("reallocated_increase", increased["issues"])
        self.assertNotIn("reallocated_threshold", increased["issues"])
        self.assertEqual(unchanged["status"], "ok")

    def pending_readings(self, *steps):
        """Reads one disk once per (elapsed hours, output) step."""
        outputs = []
        for _, output in steps:
            outputs += [scan(("/dev/sda", "ata")), output]
        now = [0]
        monitor = smart.SmartMonitor(
            executor=QueueExecutor(*outputs), clock=lambda: now[0]
        )
        devices = []
        for hours, _ in steps:
            now[0] = hours * 3600
            devices.append(monitor.read()["devices"][0])
        return devices

    def test_unreadable_sectors_are_a_warning_even_when_the_disk_says_it_passed(self):
        cases = [
            (sata(pending=532), "pending_sectors"),
            (sata(uncorrectable=1), "uncorrectable_sectors"),
        ]
        for payload, issue in cases:
            with self.subTest(issue=issue):
                [device] = self.pending_readings((0, payload))
                self.assertEqual(device["status"], "watch")
                self.assertEqual(device["issues"], [issue])
                self.assertIsNone(device["pendingSectorsBefore"])

    def test_the_newest_finished_self_test_decides(self):
        failed = {"value": 121, "passed": False}
        passed = {"value": 0, "passed": True}
        aborted = {"value": 25}
        cases = [
            ((failed, passed), "failed", "watch"),
            ((passed, failed), "passed", "ok"),
            ((aborted, failed), "failed", "watch"),
            ((aborted,), None, "ok"),
        ]
        for tests, result, status in cases:
            with self.subTest(tests=tests):
                [device] = self.pending_readings((0, sata(self_tests=tests)))
                self.assertEqual(device["selfTest"], result)
                self.assertEqual(device["status"], status)

    def test_a_pending_growth_is_reported_for_a_day_after_the_last_rise(self):
        devices = self.pending_readings(
            (0, sata(pending=532)),
            (1, sata(pending=540)),
            (20, sata(pending=560)),
            (43, sata(pending=560)),
            (44, sata(pending=560)),
            (50, sata(pending=561)),
        )

        self.assertEqual(
            [device["pendingSectorsBefore"] for device in devices],
            [None, 532, 532, 532, None, 560],
        )
        self.assertIn("pending_increase", devices[1]["issues"])
        self.assertNotIn("pending_increase", devices[4]["issues"])

    def test_a_pending_count_that_flaps_below_its_peak_is_not_a_growth(self):
        devices = self.pending_readings(
            (0, sata(pending=3)), (1, sata(pending=2)), (2, sata(pending=3))
        )

        self.assertEqual(
            [device["pendingSectorsBefore"] for device in devices], [None] * 3
        )

    def test_a_disk_that_recovers_starts_counting_from_zero(self):
        devices = self.pending_readings(
            (0, sata(pending=532)), (1, sata(pending=0)), (2, sata(pending=4))
        )

        self.assertEqual(devices[1]["status"], "ok")
        self.assertEqual(devices[2]["pendingSectorsBefore"], 0)

    def test_a_failed_read_does_not_lose_the_pending_history(self):
        devices = self.pending_readings(
            (0, sata(pending=532)), (1, OSError("timeout")), (2, sata(pending=540))
        )

        self.assertEqual(devices[1]["status"], "unknown")
        self.assertEqual(devices[2]["pendingSectorsBefore"], 532)

    def test_sata_and_nvme_temperatures_classify_watch_and_failure(self):
        cases = [
            ("sata", sata(temperature=52), "watch", "temperature"),
            ("sata", sata(temperature=66), "fail", "temperature"),
            ("nvme", nvme(temperature=76), "watch", "temperature"),
            ("nvme", nvme(temperature=86), "fail", "temperature"),
        ]
        for kind, payload, expected, issue in cases:
            with self.subTest(kind=kind, expected=expected):
                executor = QueueExecutor(scan(("/dev/sda", kind)), payload)
                device = smart.SmartMonitor(executor=executor).read()["devices"][0]
                self.assertEqual(device["temperature"], json.loads(payload)["temperature"]["current"])
                self.assertEqual(device["status"], expected)
                self.assertIn(issue, device["issues"])

    def test_nvme_wear_classifies_watch_and_failure(self):
        cases = [(95, "watch"), (100, "fail")]
        for wear, expected in cases:
            with self.subTest(wear=wear):
                executor = QueueExecutor(
                    scan(("/dev/nvme0n1", "nvme")),
                    nvme(wear=wear),
                )
                device = smart.SmartMonitor(executor=executor).read()["devices"][0]
                self.assertEqual(device["wear"], wear)
                self.assertEqual(device["status"], expected)
                self.assertIn("wear", device["issues"])

    def test_a_failed_smart_health_result_is_a_failure(self):
        executor = QueueExecutor(scan(("/dev/sda", "ata")), sata(passed=False))

        device = smart.SmartMonitor(executor=executor).read()["devices"][0]

        self.assertEqual(device["status"], "fail")
        self.assertIn("smart_failed", device["issues"])

    def test_a_disk_without_smart_data_is_unknown_and_keeps_the_other_disks(self):
        executor = QueueExecutor(
            scan(("/dev/sdc", "ata"), ("/dev/nvme0n1", "nvme")),
            sata("/dev/sdc", serial="WD-WCC7K0CCCCCC", with_smart=False),
            nvme(with_smart=False),
        )

        section = smart.SmartMonitor(executor=executor).read()

        self.assertTrue(section["available"])
        self.assertEqual(len(section["devices"]), 2)
        unknown = section["devices"][0]
        self.assertEqual(unknown["device"], "sdc")
        self.assertEqual(unknown["model"], "WDC WD40EFRX-68N32N0")
        self.assertIsNone(unknown["temperature"])
        self.assertIsNone(unknown["reallocatedSectors"])
        self.assertIsNone(unknown["wear"])
        self.assertEqual(unknown["status"], "unknown")
        self.assertIn("smart_unavailable", unknown["issues"])
        self.assertEqual(section["devices"][1]["status"], "unknown")

    def test_a_failing_read_leaves_that_disk_unknown_and_does_not_hide_the_others(self):
        executor = QueueExecutor(
            scan(("/dev/sda", "ata"), ("/dev/sdb", "ata")),
            OSError("smartctl could not open the device"),
            sata("/dev/sdb", serial="WD-WCC7K0BBBBBB", temperature=35),
        )

        section = smart.SmartMonitor(executor=executor).read()

        broken, healthy = section["devices"]
        self.assertEqual(broken["device"], "sda")
        self.assertEqual(broken["status"], "unknown")
        self.assertIn("read_failed", broken["issues"])
        self.assertEqual(healthy["status"], "ok")
        self.assertEqual(healthy["temperature"], 35)

    def test_hung_disks_share_one_budget_and_leave_time_for_the_others(self):
        class HungExecutor:
            """Two disks never answer: each uses up all the time it is given."""

            def run(self, argv, timeout):
                if "--scan-open" in argv:
                    return scan(*((f"/dev/sd{x}", "ata") for x in "abc"))
                if argv[-1] != "/dev/sdc":
                    time.sleep(timeout)
                    raise TimeoutError("timed out")
                return sata("/dev/sdc")

        with mock.patch.object(smart, "READ_BUDGET", 0.3):
            started = time.monotonic()
            devices = smart.SmartMonitor(executor=HungExecutor()).read()["devices"]
            elapsed = time.monotonic() - started

        self.assertLess(elapsed, 0.55)
        self.assertEqual(
            [(device["device"], device["status"]) for device in devices],
            [("sda", "unknown"), ("sdb", "unknown"), ("sdc", "ok")],
        )
        self.assertEqual(devices[0]["issues"], ["read_failed"])

    def test_a_scan_that_uses_up_the_budget_reads_no_disk(self):
        now = [0.0]
        commands = []

        class SlowScan:
            def run(self, argv, timeout):
                commands.append(argv)
                now[0] += smart.READ_BUDGET
                return scan(("/dev/sda", "ata"))

        monitor = smart.SmartMonitor(executor=SlowScan(), clock=lambda: now[0])

        self.assertEqual(monitor.read()["devices"][0]["issues"], ["read_failed"])
        self.assertEqual(len(commands), 1)


if __name__ == "__main__":
    unittest.main()
