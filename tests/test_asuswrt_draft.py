"""No real SSH or AP access; exercise the draft's trust and planning boundaries."""
import importlib.util
import base64
import hashlib
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

SPEC = importlib.util.spec_from_file_location("asuswrt", Path(__file__).resolve().parents[1] / "pkgs/ap-drivers/asuswrt.py")
ap = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(ap)


class Draft(unittest.TestCase):
    def setUp(self):
        self.observed = dict.fromkeys(ap.KEYS, "")
        self.observed.update(productid="RT-AX88U", firmver="3.0.0.4", buildno="388",
                             sw_mode="3", wl_ifnames="eth6 eth7", merlin="1", yazfi="0",
                             hooks="", bridges="", links="", tools="")
        self.device = {"manage": "managed", "ssh": {"host": "10.30.0.2", "user": "admin", "port": 22},
                       "ssids": [{"slot": "main", "ssid": "Home", "network": "family"},
                                 {"slot": "wl0.1", "ssid": "Things", "network": "iot", "hidden": True}]}

    def test_preview_and_drift(self):
        r = ap.plan(self.device, self.observed, {"wl0_ssid": "Old"})
        self.assertFalse(r["applySupported"])
        self.assertEqual([x["key"] for x in r["changes"]], ["wl0_ssid", "wl1_ssid", "wl0.1_ssid", "wl0.1_bss_enabled", "wl0.1_closed"])
        self.assertTrue(r["changes"][0]["drift"])
        self.assertIn("manually", r["checklist"][1])

    def test_conflict_and_pause(self):
        self.observed["yazfi"] = "1"
        self.assertEqual(len(ap.plan(self.device, self.observed)["changes"]), 2)
        self.device["manage"] = "paused"
        self.assertEqual(ap.plan(self.device, self.observed)["changes"], [])
        self.device["manage"] = "released"
        self.assertEqual(ap.plan(self.device, self.observed)["changes"], [])

    def test_refuse_router_and_new_firmware(self):
        self.observed["sw_mode"] = "1"
        with self.assertRaisesRegex(ValueError, "AP mode"):
            ap.plan(self.device, self.observed)
        self.observed.update(sw_mode="3", firmver="3.0.0.6", buildno="102")
        with self.assertRaisesRegex(ValueError, "388"):
            ap.plan(self.device, self.observed)

    def test_secret_fields_and_invalid_ssids(self):
        self.device["ssids"][0]["password"] = "secret"
        with self.assertRaisesRegex(ValueError, "passwords"):
            ap.plan(self.device, self.observed)
        del self.device["ssids"][0]["password"]
        self.device["ssids"][0]["ssid"] = "é" * 17
        with self.assertRaises(ValueError):
            ap.plan(self.device, self.observed)

    def test_discovery_encoding_and_allowlist(self):
        self.observed["wl0_ssid"] = "hello\nfoo=bar"
        raw = "\n".join(f"{k}={v.encode().hex()}" for k, v in self.observed.items())
        self.assertEqual(ap.parse_discovery(raw), self.observed)
        with self.assertRaises(ValueError):
            ap.parse_discovery(raw + "\nwl0_wpa_psk=abcd")
        self.assertNotIn("wpa_psk", ap.discovery_script())
        self.assertNotIn("nvram set", ap.discovery_script())

    def test_pin_mismatch_before_ssh(self):
        key = b"fake-public-key"
        self.device["hostKey"] = "SHA256:" + base64.b64encode(hashlib.sha256(key).digest()).decode().rstrip("=")
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "known_hosts"
            path.write_text("10.30.0.2 ssh-ed25519 " + base64.b64encode(key).decode())
            cmd = ap.pinned_command(self.device, path, "/credential")
            self.assertIn("StrictHostKeyChecking=yes", cmd)
            self.assertIn("HostKeyAlgorithms=ssh-ed25519", cmd)
            path.write_text("10.30.0.2 ssh-ed25519 AAAA")
            with patch.object(ap.subprocess, "run") as run:
                with self.assertRaisesRegex(ValueError, "Host key"):
                    ap.read(self.device, path, "/credential")
                run.assert_not_called()


if __name__ == "__main__":
    unittest.main()
