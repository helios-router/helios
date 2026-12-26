"""Offline controller tests, including a real TLS socket with a simulated AP."""
import hashlib
import http.server
import importlib.util
import json
import os
import re
import socket
import time
from pathlib import Path
import ssl
import subprocess
import sys
import tempfile
import threading
import unittest
import contextlib
import io
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "pkgs"))
import aethon

spec = importlib.util.spec_from_file_location("radius_policy", ROOT / "pkgs/radius-policy.py")
radius = importlib.util.module_from_spec(spec)
spec.loader.exec_module(radius)


class SimulatedAP(unittest.TestCase):
    def test_pinned_transport(self):
        with tempfile.TemporaryDirectory() as tmp:
            cert, key = Path(tmp) / "cert.pem", Path(tmp) / "key.pem"
            subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes",
                            "-subj", "/CN=simulated-ap", "-days", "1", "-keyout", str(key),
                            "-out", str(cert)], check=True, capture_output=True)
            requests = []
            class Handler(http.server.BaseHTTPRequestHandler):
                def log_message(self, *args):
                    pass
                def do_GET(self):
                    requests.append((self.path, self.headers.get("Authorization")))
                    if self.headers.get("Authorization") != "Bearer " + "a" * 64:
                        self.send_error(401)
                        return
                    data = {"api": 1}  # old v1 missing capabilities = read-only
                    if self.path.endswith("inventory"):
                        data.update(model="RT-AX88U", ssidSlots=[], secret="must not be returned")
                    body = json.dumps(data).encode()
                    self.send_response(200)
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
            server = None
            try:
                server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
            except PermissionError:
                self.skipTest("sandbox blocks socket creation")
            ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            ctx.minimum_version = ssl.TLSVersion.TLSv1_2
            ctx.load_cert_chain(cert, key)
            server.socket = ctx.wrap_socket(server.socket, server_side=True)
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                config = {"address": "127.0.0.1", "port": server.server_port,
                          "token": "a" * 64, "pin": "0" * 64}
                with self.assertRaisesRegex(ValueError, "pin mismatch"):
                    aethon.survey(config)
                self.assertEqual(requests, [])
                config["pin"] = hashlib.sha256(ssl.PEM_cert_to_DER_cert(cert.read_text())).hexdigest()
                with self.assertRaisesRegex(ValueError, "401"):
                    aethon.survey(dict(config, token="b" * 64))
                result = aethon.survey(config)
                self.assertFalse(result["writeSupported"])
                self.assertNotIn("secret", result["inventory"])
                self.assertEqual(requests[-2][0], "/v1/capabilities")
                self.assertEqual(requests[-1][0], "/v1/inventory")
                with self.assertRaises(ValueError):
                    aethon.get(config, "assignments/stage")
            finally:
                server.shutdown()
                server.server_close()
                thread.join()

    def test_pin_before_http(self):
        peer = MagicMock()
        peer.getpeercert.return_value = b"untrusted"
        tls_context = MagicMock()
        tls_context.wrap_socket.return_value.__enter__.return_value = peer
        with patch("aethon.socket.create_connection"), patch("aethon.ssl.SSLContext", return_value=tls_context), patch("aethon.http.client.HTTPConnection") as http:
            with self.assertRaisesRegex(ValueError, "pin mismatch"):
                aethon.get({"address": "10.99.0.2", "port": 8443, "pin": "0"*64, "token": "a"*64}, "inventory")
            http.assert_not_called()

    def test_malformed_survey(self):
        with patch("aethon.get", side_effect=[{"api": 1, "writeSupported": "yes"}]):
            with self.assertRaises(ValueError):
                aethon.survey({})
        with patch("aethon.get", side_effect=[{"api": 1}, {"api": 1, "radios": "eth6"}]):
            with self.assertRaises(ValueError):
                aethon.survey({})
        with self.assertRaises(ValueError):
            json.loads('{"api":1,"api":2}', object_pairs_hook=aethon.unique_object)

    def test_expanded_inventory(self):
        clients = {"api": 1, "complete": False, "interfaces": [
            {"interface": "eth6", "associationAvailable": True, "apIsolate": True},
            {"interface": "eth7", "associationAvailable": False, "apIsolate": None}],
            "clients": [{"mac": "02:00:00:00:00:01", "interface": "eth6", "vlan": 30, "secret": "ignored"}]}
        topology = {"complete": True, "links": [{"name": "eth0", "master": "br0", "carrier": True}],
                    "bridges": [{"name": "br0", "members": ["eth0"]}], "vlans": []}
        inv = {"api": 1, "model": "RT-AX88U", "wirelessClients": clients, "topology": topology}
        with patch("aethon.get", side_effect=[{"api": 1, "clientDiscovery": True}, inv]) as get:
            result = aethon.survey({})
            self.assertEqual(get.call_count, 2)
            self.assertFalse(result["writeSupported"])
            observation = result["inventory"]["wirelessClients"]
            self.assertFalse(observation["complete"])
            self.assertIsNone(observation["clients"][0]["vlan"])
            self.assertNotIn("secret", observation["clients"][0])
            self.assertEqual(result["inventory"]["topology"]["bridges"], topology["bridges"])
        with patch("aethon.get", side_effect=[{"api": 1, "clientDiscovery": True}, {"api": 1}, clients]) as get:
            self.assertFalse(aethon.survey({})["inventory"]["wirelessClients"]["complete"])
            self.assertEqual(get.call_args.args[1], "clients")
        with patch("aethon.get", side_effect=[{"api": 1}, {"api": 1}]):
            self.assertIsNone(aethon.survey({})["inventory"]["wirelessClients"])
        self.assertFalse(aethon.topology_observation({"complete": False})["complete"])

    def test_reject_invalid_observations(self):
        with self.assertRaises(ValueError):
            aethon.clients_observation({"api": 1, "complete": True, "interfaces": [],
                                        "clients": [{"mac": "02:00:00:00:00:01", "interface": "eth6"}]})
        with self.assertRaises(ValueError):
            aethon.topology_observation({"complete": True, "links": [], "bridges": [],
                                         "vlans": [{"name": "vlan0", "parent": "eth0", "vlan": 4095}]})

    def test_ssid_intent_vs_topology(self):
        inventory = {"ssidSlots": [{"slot": "wl0.1", "ssid": "Jail", "interface": "wl0.1"}],
                     "topology": {"complete": True,
                                  "links": [{"name": "wl0.1", "master": "br40"}, {"name": "eth0.40", "master": "br40"}],
                                  "bridges": [{"name": "br40", "members": ["wl0.1", "eth0.40"]}],
                                  "vlans": [{"name": "eth0.40", "parent": "eth0", "vlan": 40}]}}
        networks = [{"name": "custom", "vlan": 40}, {"name": "other", "vlan": 71}]
        desired = [{"ssid": "Jail", "network": "custom"}]
        row = aethon.ssid_assignments(inventory, desired, networks)[0]
        self.assertEqual((row["status"], row["observedVlan"], row["taggedParent"]), ("topology-match", 40, "eth0"))
        desired[0]["network"] = "other"
        self.assertEqual(aethon.ssid_assignments(inventory, desired, networks)[0]["status"], "drift")
        inventory["topology"]["bridges"][0]["members"].append("eth0")
        self.assertIsNone(aethon.ssid_assignments(inventory, desired, networks)[0]["observedVlan"])
        inventory["topology"]["complete"] = False
        self.assertEqual(aethon.ssid_assignments(inventory, desired, networks)[0]["status"], "unknown")

    def test_secret_storage(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "private" / "ap.json"
            config = {"address": "10.99.0.2", "port": 8443, "pin": "0"*64, "token": "a"*64}
            aethon.private_write(str(path), config)
            self.assertEqual(path.stat().st_mode & 0o777, 0o600)
            self.assertEqual(aethon.private_read(path), config)
            path.chmod(0o644)
            with self.assertRaises(ValueError):
                aethon.private_read(path)


class KeyExchangeGroup(unittest.TestCase):
    """The controller offers X25519MLKEM768 first and still talks to classical-only agents.

    The stand-in agent is `openssl s_server` restricted to a group list. Python's ssl
    module cannot report the negotiated group, so the server's handshake trace is the witness.
    """

    def serve(self, tmp, groups, extra=()):
        cert, key = Path(tmp) / "cert.pem", Path(tmp) / "key.pem"
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=simulated-ap",
                        "-days", "1", "-keyout", str(key), "-out", str(cert)], check=True, capture_output=True)
        root = Path(tmp) / "www"
        (root / "v1").mkdir(parents=True)
        (root / "v1/capabilities").write_text('{"api": 1}')
        with socket.socket() as probe:
            probe.bind(("127.0.0.1", 0))
            port = probe.getsockname()[1]
        server = subprocess.Popen(["openssl", "s_server", "-accept", f"127.0.0.1:{port}", "-cert", str(cert), "-key", str(key),
                                   "-WWW", "-trace", "-naccept", "2", "-groups", groups, *extra], cwd=root,
                                  stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        self.addCleanup(server.kill)
        for _ in range(100):
            try:
                socket.create_connection(("127.0.0.1", port), timeout=0.2).close()
                break
            except OSError:
                time.sleep(0.05)
        pin = hashlib.sha256(ssl.PEM_cert_to_DER_cert(cert.read_text())).hexdigest()
        return server, {"address": "127.0.0.1", "port": port, "token": "a" * 64, "pin": pin}

    def negotiated(self, groups, extra=()):
        with tempfile.TemporaryDirectory() as tmp:
            try:
                server, config = self.serve(tmp, groups, extra)
            except PermissionError as error:
                raise unittest.SkipTest("sandbox blocks socket creation") from error
            self.assertEqual(aethon.get(config, "capabilities"), {"api": 1})
            # -naccept 2: the readiness probe in serve() is the first connection, so the
            # server exits (and flushes its trace) after the real handshake.
            output = server.communicate(timeout=10)[0]
        # The group the server chose is the key_share in its last ServerHello (a
        # HelloRetryRequest is also a ServerHello and precedes the final one).
        hellos = output.split("ServerHello, Length=")[1:]
        self.assertTrue(hellos, "no ServerHello in server trace")
        match = re.search(r"key_share\(51\).*?NamedGroup: (\S+)", hellos[-1], re.S)
        self.assertIsNotNone(match, hellos[-1][:500])
        return match.group(1)

    def setUp(self):
        groups = subprocess.run(["openssl", "list", "-tls-groups"], capture_output=True, text=True).stdout
        if "X25519MLKEM768" not in groups:
            self.skipTest("openssl CLI cannot act as a post-quantum stand-in agent")

    def test_prefers_hybrid_post_quantum_group(self):
        # Same offer as an agent built from aethon feat/aws-lc-rs-pq.
        self.assertEqual(self.negotiated("X25519MLKEM768:secp384r1:X25519:secp256r1"), "X25519MLKEM768")

    def test_falls_back_to_classical_group(self):
        # Agents built with ring offer only classical groups.
        # The trace names X25519 "ecdh_x25519"; either way it is not a hybrid group.
        self.assertIn(self.negotiated("secp384r1:X25519:secp256r1"), ("ecdh_x25519", "X25519", "secp384r1", "secp256r1"))
        self.assertIn(self.negotiated("secp256r1"), ("secp256r1", "P-256"))

    def test_falls_back_on_tls12(self):
        # No TLS 1.3 group is negotiated on 1.2; the handshake must still succeed.
        with tempfile.TemporaryDirectory() as tmp:
            server, config = self.serve(tmp, "X25519MLKEM768:X25519", ("-tls1_2",))
            self.addCleanup(server.kill)
            self.assertEqual(aethon.get(config, "capabilities"), {"api": 1})

    def test_client_context_keeps_verification_pin_only(self):
        # Offering post-quantum groups must not relax anything else: exactly one SSLContext, no CA or name checks.
        with patch("aethon.socket.create_connection"), patch("aethon.ssl.SSLContext") as ctx:
            ctx.return_value.wrap_socket.return_value.__enter__.return_value.getpeercert.return_value = b"x"
            with self.assertRaisesRegex(ValueError, "pin mismatch"):
                aethon.get({"address": "10.99.0.2", "port": 8443, "pin": "0" * 64, "token": "a" * 64}, "capabilities")
        ctx.assert_called_once_with(ssl.PROTOCOL_TLS_CLIENT)
        ctx.return_value.set_ecdh_curve.assert_not_called()
        self.assertEqual(ctx.return_value.minimum_version, ssl.TLSVersion.TLSv1_2)


class SetupCommand(unittest.TestCase):
    request = {"address": "10.99.0.20", "port": 9443, "arch": "aarch64-unknown-linux-musl"}

    def test_release_pins(self):
        self.assertRegex(aethon.RELEASE, r"^v\d+\.\d+\.\d+(-[a-z]+\.\d+)?$")
        for arch, digest in aethon.RELEASE_ASSETS.items():
            self.assertRegex(arch, r"^[a-z0-9_]+-unknown-linux-musl[a-z]*$")
            self.assertRegex(digest, "^[0-9a-f]{64}$", arch)

    def test_request_validation(self):
        self.assertEqual(aethon.setup_request(self.request), self.request)
        for bad in [dict(self.request, arch="mips-unknown-linux-musl"), dict(self.request, port="9443"),
                    dict(self.request, address="127.0.0.1"), dict(self.request, extra=1),
                    {k: v for k, v in self.request.items() if k != "arch"}]:
            with self.assertRaises(ValueError):
                aethon.setup_request(bad)
        with self.assertRaises(ValueError):
            aethon.setup_command(self.request, "'; reboot; '", "10.99.0.1")
        with self.assertRaises(ValueError):
            aethon.setup_command(self.request, "a" * 64, "10.99.0.1; reboot")

    def test_command_verifies_binary_before_running_it(self):
        """Run the generated line with stub curl/nvram and a stub release binary."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            calls = root / "calls"
            release = root / "release"
            release.write_text(f"#!/bin/sh\necho \"$@\" >> {calls}\n")
            stubs = root / "bin"
            stubs.mkdir()
            (stubs / "curl").write_text(f'#!/bin/sh\nwhile [ "$1" != -o ]; do shift; done\ncp {release} "$2"\n')
            (stubs / "nvram").write_text(f"#!/bin/sh\necho nvram \"$@\" >> {calls}\n")
            for stub in stubs.iterdir():
                stub.chmod(0o755)
            env = dict(os.environ, PATH=f"{stubs}:{os.environ['PATH']}")
            verifier = "c" * 64
            digest = hashlib.sha256(release.read_bytes()).hexdigest()
            with patch.dict(aethon.RELEASE_ASSETS, {self.request["arch"]: digest}):
                command = aethon.setup_command(self.request, verifier, "10.99.0.1")
            self.assertEqual(command.count("'"), 2)
            result = subprocess.run(["sh", "-c", command[len("sh -c '"):-1]], env=env, capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(calls.read_text().splitlines(), [
                "nvram set jffs2_scripts=1", "nvram commit",
                f"setup --verifier {verifier} --replace --start --boot /jffs/aethon 10.99.0.1 10.99.0.20:9443"])
            # A binary that doesn't match the pinned hash is never run.
            calls.unlink()
            with patch.dict(aethon.RELEASE_ASSETS, {self.request["arch"]: "0" * 64}):
                command = aethon.setup_command(self.request, verifier, "10.99.0.1")
            result = subprocess.run(["sh", "-c", command[len("sh -c '"):-1]], env=env, capture_output=True, text=True)
            self.assertNotEqual(result.returncode, 0)
            self.assertFalse(calls.exists())

    def test_prepare_keeps_token_and_pairs_by_fingerprint(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            config = root / "config.json"
            config.write_text(json.dumps({"configDir": tmp, "networks": [{"name": "mgmt", "prefix": "10.99.0"}]}))
            (root / "state.json").write_text(json.dumps({"hardware": [{"id": "ap-one", "kind": "ap", "label": "AP"}]}))
            env = dict(os.environ, HELIOS_CONFIG=str(config), HELIOS_DATA_DIR=tmp)
            def ctl(action, data):
                result = subprocess.run([sys.executable, str(ROOT / "pkgs/helios-ctl.py"), "aethon", action, "ap-one"],
                                        env=env, text=True, input=json.dumps(data), capture_output=True)
                return json.loads(result.stdout)
            self.assertIn("No setup command", ctl("pair", {"pin": "a" * 64})["error"])
            self.assertIn("applied LAN", ctl("prepare", dict(self.request, address="10.50.0.20"))["error"])
            prepared = ctl("prepare", self.request)
            self.assertTrue(prepared["ok"], prepared)
            pending = aethon.pending_read(root / "aethon" / "ap-one.json.pending")
            verifier = hashlib.sha256(pending["token"].encode()).hexdigest()
            self.assertNotIn(pending["token"], json.dumps(prepared))
            self.assertIn(f"--verifier {verifier} ", prepared["command"])
            self.assertIn(" 10.99.0.1 10.99.0.20:9443'", prepared["command"])
            hardware = subprocess.run([sys.executable, str(ROOT / "pkgs/helios-ctl.py"), "hardware"],
                                      env=env, text=True, capture_output=True)
            self.assertNotIn(pending["token"], hardware.stdout)
            self.assertEqual(json.loads(hardware.stdout)["aethon"]["ap-one"]["pending"]["address"], "10.99.0.20")
            # Nothing listens there: the pending token is used, and the error says why it failed.
            failed = ctl("pair", {"pin": "a" * 64})
            self.assertIn("Can't reach Aethon at 10.99.0.20:9443", failed["error"])
            self.assertTrue((root / "aethon" / "ap-one.json.pending").exists())
            self.assertTrue(ctl("forget", {})["ok"])
            self.assertFalse((root / "aethon" / "ap-one.json.pending").exists())


class FakeAgent:
    """Answers aethon.request() like an alpha.4 agent and records every call."""
    STATION = "02:de:00:00:00:41"

    def __init__(self):
        self.calls = []
        self.tx_status = {"pending": True, "phase": "staged", "remainingSeconds": 110, "watchdogRunning": True}
        self.stations = [self.STATION]          # MACs on wl0.1
        self.elsewhere = {}                     # MAC → another slot's interface (the other band)
        self.slots = [{"slot": "wl0.1", "interface": "wl0.1", "ssid": "RippsJail", "enabled": True}]
        self.assignments = []
        self.plan_extra = {}
        self.conflicts = []
        self.refuse = {}   # path → (status, reason)
        self.cap = {"api": 1, "writeSupported": True, "assignmentMethods": ["ssid"],
                    "permissions": ["inventory:read", "assignment:plan", "ssid:rename"],
                    "grants": [{"slot": "wl0.1", "vlan": 40}, {"slot": "wl0.1", "vlan": 30}, {"slot": "wl0.1", "vlan": 70}],
                    "managementVlan": 30, "ssidRename": ["wl0.1"], "clientDiscovery": True}

    def __call__(self, config, method, path, body=None, timeout=aethon.READ_TIMEOUT):
        self.calls.append((method, path, body))
        if path in self.refuse:
            raise aethon.APError(*self.refuse[path])
        tid = "aethon-" + "a" * 32
        replies = {
            ("GET", "/v1/capabilities"): self.cap,
            ("GET", "/v1/inventory"): {"api": 1, "model": "RT-AX88U", "ssidSlots": self.slots},
            ("GET", "/v1/clients"): {"api": 1, "complete": True,
                                      "interfaces": [{"interface": s["interface"], "associationAvailable": True, "apIsolate": True}
                                                     for s in self.slots],
                                      "clients": [{"mac": m, "interface": "wl0.1"} for m in self.stations]
                                                 + [{"mac": m, "interface": i} for m, i in self.elsewhere.items()]},
            ("GET", "/v1/assignments"): {"api": 1, "grants": self.cap.get("grants", []), "managementVlan": 30,
                                          "assignments": self.assignments, "pending": {"pending": False}},
            ("POST", "/v1/assignments/plan"): {"api": 1, "operations": [{}] * 7, "rollback": [{}] * 7, "associatedClients": len(self.stations),
                                                "apIsolate": True, "conflicts": self.conflicts, "expectedDisconnect": True,
                                                **self.plan_extra},
            ("POST", "/v1/assignments/stage"): {"api": 1, "transaction": tid, "slot": (body or {}).get("slot"), "vlan": (body or {}).get("vlan"),
                                                 "uplink": "eth0", "confirmWithinSeconds": (body or {}).get("seconds"), "deadlineUptime": 9999},
            ("GET", f"/v1/transactions/{tid}"): self.tx_status,
            ("POST", f"/v1/transactions/{tid}/confirm"): {"transaction": tid, "confirmed": True},
            ("POST", f"/v1/transactions/{tid}/rollback"): {"transaction": tid, "rolledBack": True},
            ("POST", "/v1/ssids/rename"): {"slot": (body or {}).get("slot"), "ssid": (body or {}).get("ssid"), "restartingWireless": True},
        }
        if (method, path) not in replies:
            raise aethon.APError(404, "unknown")
        if replies[(method, path)] is None:
            raise aethon.APError(404, "unknown transaction")
        return replies[(method, path)]

    def posts(self):
        return [p for m, p, _ in self.calls if m == "POST"]


TID = "aethon-" + "a" * 32
CONFIG = {"address": "10.99.0.20", "port": 9443, "pin": "0" * 64, "token": "a" * 64}


class WriteValidation(unittest.TestCase):
    def test_ssid_names(self):
        # The cases Aethon's valid_ssid (src/assign.rs) is tested with: both sides must agree.
        for good in ("Ripps Café", "RippsJail", "📶 Home", "❤\ufe0f Wi-Fi", "Ψ-5G", "a b",
                     "a", "x" * 32, "Café ☕ guests", "é" * 16, "\U000e1000", "\U000effff"):
            with self.subTest(good=good):
                self.assertEqual(aethon.ssid_name(good), good)
        for bad in ("", "x" * 33, "é" * 17, " Home", "Home ", " ", "line\nbreak", "tab\there", "\x7f", "\x85",
                    "Ripps\u200bJail", "Ripps\u200dJail", "liaJ\u202esppiR", "Ripps\u2066Jail", "Ripps\u00a0Jail",
                    "Ripps\u3000Jail", "soft\u00adhyphen", "\ufeffHome", "Home\U000e0041\U000e0042", "Home\U000e0100",
                    "Home\ue000", "\u3164", "a\u2028b", "Home\ufe0e", "\U0010fffd", "\ud800", None, 7, ["x"]):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                aethon.ssid_name(bad)
        with self.assertRaisesRegex(ValueError, "visible text: no invisible, direction-changing or special spaces"):
            aethon.ssid_name("Ripps\u200bJail")

    def test_ssid_table_edges(self):
        # Each refused range ends exactly where it says: the codepoints either side are allowed
        # unless another range (or the surrogates) covers them.
        table = aethon.SSID_REFUSED
        self.assertEqual(sorted(table), list(table))
        self.assertTrue(all(lo <= hi and prev[1] < lo for prev, (lo, hi) in zip(table, table[1:])))
        def refused(code):
            return any(lo <= code <= hi for lo, hi in table)
        for lo, hi in table:
            for code in (lo, hi):
                self.assertTrue(aethon.ssid_refused(chr(code)), hex(code))
            for code in (lo - 1, hi + 1):
                if 0 <= code <= 0x10FFFF and not 0xD800 <= code <= 0xDFFF:
                    self.assertEqual(aethon.ssid_refused(chr(code)), refused(code), hex(code))
        self.assertFalse(aethon.ssid_refused("\ufe0f"))   # the emoji selector stays allowed

    def test_photosphere_ssid_table_matches(self):
        # Photosphere pre-checks renames and marks hidden characters with the same table.
        source = (ROOT / "pkgs/photosphere/photosphere.js").read_text()
        cls = re.search(r"^const SSID_REFUSED = /\[(.*)\]/u;$", source, re.M).group(1)
        point = r"\\u(?:\{([0-9a-f]+)\}|([0-9a-f]{4}))"
        ranges = []
        for m in re.finditer(f"{point}(?:-{point})?", cls):
            lo = int(m.group(1) or m.group(2), 16)
            hi = int(m.group(3) or m.group(4), 16) if m.group(3) or m.group(4) else lo
            ranges.append((lo, hi))
        self.assertEqual(re.sub(f"{point}(?:-{point})?", "", cls), "")
        def merged(rs):
            out = []
            for lo, hi in sorted(rs):
                if out and lo <= out[-1][1] + 1:
                    out[-1] = (out[-1][0], max(out[-1][1], hi))
                else:
                    out.append((lo, hi))
            return out
        self.assertEqual(merged(ranges), merged(aethon.SSID_REFUSED))

    def test_bodies_are_checked_before_sending(self):
        with patch.object(aethon, "request", side_effect=AssertionError("sent")):
            for slot, vlan in (("wl0.1", 0), ("wl0.1", 4095), ("wl0.1", True), ("wl0.1", "40"), ("wl0.1;reboot", 40), ("", 40), (None, 40)):
                with self.subTest(slot=slot, vlan=vlan), self.assertRaises(ValueError):
                    aethon.plan(CONFIG, slot, vlan)
            for seconds in (29, 301, True, 120.0, "120"):
                with self.subTest(seconds=seconds), self.assertRaises(ValueError):
                    aethon.stage(CONFIG, "wl0.1", 40, seconds)
            for tid in ("aethon-" + "A" * 32, "aethon-123", "../x", None):
                for call in (aethon.transaction, aethon.confirm, aethon.rollback):
                    with self.subTest(tid=tid, call=call.__name__), self.assertRaises(ValueError):
                        call(CONFIG, tid)
            with self.assertRaises(ValueError):
                aethon.rename_ssid(CONFIG, "wl0.1", "x" * 33)
        with patch.object(aethon.socket, "create_connection") as connect, self.assertRaisesRegex(ValueError, "limit"):
            aethon.request(CONFIG, "POST", "/v1/ssids/rename", {"slot": "wl0.1", "ssid": "x" * 2000})
        connect.assert_not_called()

    def test_capabilities(self):
        old = aethon.write_capabilities({"api": 1})
        self.assertEqual(old, {"writeSupported": False, "managementVlan": None, "grants": [], "sharedVlans": False, "renameSlots": []})
        cap = FakeAgent().cap
        full = aethon.write_capabilities(cap)
        self.assertFalse(full["sharedVlans"])                                    # alpha.4 agents omit it
        self.assertTrue(aethon.write_capabilities(dict(cap, sharedVlans=True))["sharedVlans"])
        self.assertFalse(aethon.write_capabilities(dict(cap, sharedVlans=False))["sharedVlans"])
        # Only an agent that assigns can share VLANs.
        self.assertFalse(aethon.write_capabilities(dict(cap, sharedVlans=True, writeSupported=False))["sharedVlans"])
        self.assertFalse(aethon.write_capabilities(dict(cap, sharedVlans=True, assignmentMethods=[]))["sharedVlans"])
        # The management VLAN is never a move target, whatever the agent lists.
        self.assertEqual(full["grants"], [{"slot": "wl0.1", "vlan": 40}, {"slot": "wl0.1", "vlan": 70}])
        self.assertEqual(full["renameSlots"], ["wl0.1"])
        self.assertEqual(aethon.write_capabilities(dict(cap, permissions=["inventory:read"]))["renameSlots"], [])
        self.assertEqual(aethon.write_capabilities(dict(cap, assignmentMethods=[]))["grants"], [])
        self.assertEqual(aethon.write_capabilities(dict(cap, writeSupported=False))["grants"], [])
        for bad in ({"grants": [{"slot": "wl0.1", "vlan": 40, "any": 1}]}, {"grants": [{"slot": "wl0.1", "vlan": 5000}]},
                    {"ssidRename": ["wl0 1"]}, {"managementVlan": "30"}, {"sharedVlans": "true"}, {"sharedVlans": 1},
                    {"sharedVlans": None}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                aethon.write_capabilities(dict(cap, **bad))

    def test_slots_offer_only_granted_helios_networks(self):
        networks = [{"name": "family", "label": "Family", "vlan": 30, "prefix": "10.30.0"},
                    {"name": "iot", "label": "IoT", "vlan": 40, "prefix": "10.40.0"},
                    {"name": "strict", "label": "Strict", "vlan": 50, "prefix": "10.50.0"}]
        survey = {"managementVlan": 30, "renameSlots": ["wl0"],
                  "grants": [{"slot": "wl0.1", "vlan": 40}, {"slot": "wl0.1", "vlan": 50}, {"slot": "wl0.1", "vlan": 70},
                             {"slot": "wl0.2", "vlan": 40}, {"slot": "wl1.1", "vlan": 50}],
                  "state": {"assignments": [{"slot": "wl1.1", "vlan": 50, "state": "active", "error": None}]},
                  "inventory": {"ssidSlots": [{"slot": s, "interface": s, "ssid": s.upper(), "enabled": True}
                                              for s in ("wl0", "wl0.1", "wl0.2", "wl1.1")]}}
        rows = {r["slot"]: r for r in aethon.write_slots(survey, networks)}
        self.assertEqual([c["network"] for c in rows["wl0.1"]["choices"]], ["iot"])     # 50 is taken by wl1.1
        self.assertEqual(rows["wl0.1"]["unmatchedGrants"], [70])
        self.assertEqual(rows["wl0"]["choices"], [])
        self.assertTrue(rows["wl0"]["renamable"])
        self.assertFalse(rows["wl0.1"]["renamable"])
        self.assertEqual(rows["wl1.1"]["choices"], [])                               # moves need `aethon unassign` first
        self.assertEqual(rows["wl1.1"]["assignment"]["network"], "strict")
        # An agent that shares VLANs (alpha.5) also offers VLAN 50 and names who already uses it.
        rows = {r["slot"]: r for r in aethon.write_slots(dict(survey, sharedVlans=True), networks)}
        self.assertEqual([(c["network"], c["sharedWith"]) for c in rows["wl0.1"]["choices"]],
                         [("iot", []), ("strict", [{"slot": "wl1.1", "ssid": "WL1.1"}])])
        self.assertEqual(rows["wl1.1"]["choices"], [])                               # still `aethon unassign` first
        # Only a literal true shares.
        rows = {r["slot"]: r for r in aethon.write_slots(dict(survey, sharedVlans="true"), networks)}
        self.assertEqual([c["network"] for c in rows["wl0.1"]["choices"]], ["iot"])

    def test_plan_joins_existing_vlan(self):
        agent = FakeAgent()
        with patch.object(aethon, "request", agent):
            self.assertFalse(aethon.plan(CONFIG, "wl0.1", 40)["joinsExistingVlan"])     # older agents omit it
            agent.plan_extra = {"joinsExistingVlan": True, "operations": [{}] * 2, "rollback": [{}] * 2}
            joined = aethon.plan(CONFIG, "wl1.1", 40)
            self.assertEqual((joined["joinsExistingVlan"], joined["operations"], joined["rollbackOperations"]), (True, 2, 2))
            for bad in ("yes", 1, None):
                agent.plan_extra = {"joinsExistingVlan": bad}
                with self.subTest(bad=bad), self.assertRaises(ValueError):
                    aethon.plan(CONFIG, "wl1.1", 40)


class WriteTransport(unittest.TestCase):
    def test_posts_over_pinned_tls(self):
        with tempfile.TemporaryDirectory() as tmp:
            cert, key = Path(tmp) / "cert.pem", Path(tmp) / "key.pem"
            subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=simulated-ap",
                            "-days", "1", "-keyout", str(key), "-out", str(cert)], check=True, capture_output=True)
            seen = []

            class Handler(http.server.BaseHTTPRequestHandler):
                def log_message(self, *args):
                    pass

                def reply(self, status, data):
                    body = json.dumps(data).encode()
                    self.send_response(status)
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)

                def do_GET(self):
                    seen.append(("GET", self.path, None, None))
                    self.reply(404, {"error": "no such transaction"})

                def do_POST(self):
                    length = self.headers.get("Content-Length")
                    body = json.loads(self.rfile.read(int(length)))
                    seen.append(("POST", self.path, self.headers.get("Content-Type"), body))
                    if self.path == "/v1/ssids/rename":
                        self.reply(200, {**body, "restartingWireless": True})
                    else:
                        self.reply(403, {"error": "wl0.1 to VLAN 50 is not granted\n\x1b[31m"})
            try:
                server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
            except PermissionError:
                self.skipTest("sandbox blocks socket creation")
                return
            ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            ctx.minimum_version = ssl.TLSVersion.TLSv1_2
            ctx.load_cert_chain(cert, key)
            server.socket = ctx.wrap_socket(server.socket, server_side=True)
            threading.Thread(target=server.serve_forever, daemon=True).start()
            self.addCleanup(server.server_close)
            self.addCleanup(server.shutdown)
            pin = hashlib.sha256(ssl.PEM_cert_to_DER_cert(cert.read_text())).hexdigest()
            config = {"address": "127.0.0.1", "port": server.server_address[1], "pin": pin, "token": "a" * 64}
            self.assertEqual(aethon.rename_ssid(config, "wl0.1", "Café"), {"slot": "wl0.1", "ssid": "Café", "restartingWireless": True})
            with self.assertRaises(aethon.APError) as refused:
                aethon.plan(config, "wl0.1", 50)
            self.assertEqual(refused.exception.status, 403)
            self.assertEqual(refused.exception.reason, "wl0.1 to VLAN 50 is not granted[31m")   # control characters dropped
            self.assertIsNone(aethon.transaction(config, TID))                                    # 404: rolled back
            self.assertEqual(seen[0], ("POST", "/v1/ssids/rename", "application/json", {"slot": "wl0.1", "ssid": "Café"}))
            self.assertEqual(seen[1][3], {"slot": "wl0.1", "vlan": 40 + 10})


class AssignmentDecisions(unittest.TestCase):
    STAGED = 1_000_000
    CHANGE = {"transaction": TID, "slot": "wl0.1", "interface": "wl0.1", "vlan": 40, "network": "iot", "label": "IoT",
              "prefix": "10.40.0", "stagedAt": STAGED, "deadline": STAGED + 120}

    def lease(self, ip="10.40.0.57", mac=FakeAgent.STATION, since=STAGED + 8):
        return {"ip": ip, "mac": mac, "since": since, "expires": since + 3600}

    def evidence(self, leases, stations=(FakeAgent.STATION,), available=True):
        clients = {"interfaces": [{"interface": "wl0.1", "associationAvailable": available}],
                   "clients": [{"mac": m, "interface": "wl0.1"} for m in stations]}
        return aethon.verification(clients, "wl0.1", leases, "10.40.0", self.STAGED)

    def test_verification_needs_a_fresh_lease_on_the_target_subnet(self):
        self.assertEqual(self.evidence([self.lease()])["verified"], [{"mac": FakeAgent.STATION, "ip": "10.40.0.57"}])
        for lease in (self.lease(since=self.STAGED - 600),             # from before the move
                      self.lease(ip="10.30.0.57"),                     # still on the main LAN
                      self.lease(mac="02:de:00:00:00:42"),             # not a station on this slot
                      {**self.lease(), "since": None}):
            with self.subTest(lease=lease):
                self.assertEqual(self.evidence([lease])["verified"], [])
        self.assertEqual(self.evidence([self.lease()], available=False)["available"], False)

    def test_verification_on_a_shared_vlan_counts_only_the_staged_slot(self):
        # wl0.1 (2.4 GHz) already carries VLAN 40; wl1.1 (5 GHz) is staged onto it.
        other, mine = "02:de:00:00:00:24", "02:de:00:00:00:50"
        clients = {"interfaces": [{"interface": "wl0.1", "associationAvailable": True},
                                  {"interface": "wl1.1", "associationAvailable": True}],
                   "clients": [{"mac": other, "interface": "wl0.1"}]}
        fresh = [self.lease(mac=other)]   # the other band renews its VLAN 40 lease after the stage
        evidence = aethon.verification(clients, "wl1.1", fresh, "10.40.0", self.STAGED)
        self.assertEqual(evidence, {"available": True, "stations": 0, "verified": []})
        self.assertEqual(aethon.decision(evidence, 100), "ask")                     # never confirms by itself
        clients["clients"].append({"mac": mine, "interface": "wl1.1"})
        evidence = aethon.verification(clients, "wl1.1", fresh, "10.40.0", self.STAGED)
        self.assertEqual((evidence["stations"], evidence["verified"]), (1, []))
        self.assertEqual(aethon.decision(evidence, 100), "wait")
        evidence = aethon.verification(clients, "wl1.1", fresh + [self.lease(ip="10.40.0.80", mac=mine)], "10.40.0", self.STAGED)
        self.assertEqual(evidence["verified"], [{"mac": mine, "ip": "10.40.0.80"}])

    def test_decision(self):
        verified, waiting = self.evidence([self.lease()]), self.evidence([])
        empty, unknown = self.evidence([], stations=()), self.evidence([], stations=(), available=False)
        self.assertEqual(aethon.decision(verified, 60), "confirm")
        self.assertEqual(aethon.decision(verified, 0), "confirm")
        self.assertEqual(aethon.decision(waiting, 60), "wait")
        self.assertEqual(aethon.decision(waiting, 60, accept_no_clients=True), "wait")   # stations but no lease: never accept
        self.assertEqual(aethon.decision(waiting, aethon.VERIFY_MARGIN), "rollback")
        self.assertEqual(aethon.decision(empty, 60), "ask")
        self.assertEqual(aethon.decision(empty, 60, accept_no_clients=True), "confirm")
        self.assertEqual(aethon.decision(empty, 3, accept_no_clients=True), "rollback")
        self.assertEqual(aethon.decision(unknown, 60, accept_no_clients=True), "wait")  # can't tell there are none

    def advance(self, agent, leases, now, accept=False):
        with patch.object(aethon, "request", agent):
            return aethon.advance(CONFIG, self.CHANGE, leases, now, accept)

    def test_advance_confirms_on_evidence(self):
        agent = FakeAgent()
        result = self.advance(agent, [self.lease()], self.STAGED + 10)
        self.assertEqual(result["outcome"], "confirmed")
        self.assertEqual(agent.posts(), [f"/v1/transactions/{TID}/confirm"])

    def test_advance_waits_then_rolls_back(self):
        agent = FakeAgent()
        self.assertEqual(self.advance(agent, [], self.STAGED + 10)["outcome"], "waiting")
        self.assertEqual(agent.posts(), [])
        # The AP's own clock is authoritative when it is earlier than ours.
        agent.tx_status = dict(agent.tx_status, remainingSeconds=4)
        result = self.advance(agent, [], self.STAGED + 10)
        self.assertEqual((result["outcome"], result["reason"]), ("rolled-back", "unverified"))
        self.assertEqual(agent.posts(), [f"/v1/transactions/{TID}/rollback"])

    def test_advance_asks_when_nobody_is_connected(self):
        agent = FakeAgent()
        agent.stations = []
        self.assertEqual(self.advance(agent, [], self.STAGED + 10)["outcome"], "needs-acceptance")
        self.assertEqual(agent.posts(), [])
        self.assertEqual(self.advance(agent, [], self.STAGED + 10, accept=True)["outcome"], "confirmed")

    def test_advance_after_watchdog_or_failed_confirm(self):
        agent = FakeAgent()
        agent.tx_status = None
        self.assertEqual(self.advance(agent, [self.lease()], self.STAGED + 10),
                         {"outcome": "rolled-back", "reason": "expired"})
        self.assertEqual(agent.posts(), [])
        agent = FakeAgent()
        agent.refuse[f"/v1/transactions/{TID}/confirm"] = (409, "staged topology changed")
        result = self.advance(agent, [self.lease()], self.STAGED + 10)
        self.assertEqual((result["outcome"], result["reason"]), ("rolled-back", "confirm-failed"))
        self.assertEqual(agent.posts(), [f"/v1/transactions/{TID}/confirm", f"/v1/transactions/{TID}/rollback"])
        agent = FakeAgent()
        agent.tx_status = {"pending": False, "phase": "confirmed"}
        self.assertEqual(self.advance(agent, [], self.STAGED + 10)["outcome"], "confirmed")
        self.assertEqual(agent.posts(), [])

    def test_begin_refuses_conflicts(self):
        agent = FakeAgent()
        agent.conflicts = ["YazFi manages wl0.1"]
        with patch.object(aethon, "request", agent), self.assertRaisesRegex(ValueError, "YazFi"):
            aethon.begin(CONFIG, "wl0.1", 40, 120)
        self.assertEqual(agent.posts(), ["/v1/assignments/plan"])


class ControllerWrites(unittest.TestCase):
    """helios-ctl aethon plan|stage|check|confirm|rollback|rename against a fake agent and lease file."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        networks = [{"name": "mgmt", "label": "Mgmt", "vlan": 99, "prefix": "10.99.0"},
                    {"name": "family", "label": "Family", "vlan": 30, "prefix": "10.30.0"},
                    {"name": "iot", "label": "IoT", "vlan": 40, "prefix": "10.40.0"},
                    {"name": "strict", "label": "Strict", "vlan": 50, "prefix": "10.50.0"}]
        (root / "config.json").write_text(json.dumps({"configDir": tmp.name, "networks": networks}))
        (root / "state.json").write_text(json.dumps({"networks": networks, "hardware": [{"id": "ap-one", "kind": "ap", "label": "AP"}]}))
        with patch.dict(os.environ, HELIOS_CONFIG=str(root / "config.json"), HELIOS_DATA_DIR=tmp.name):
            spec = importlib.util.spec_from_file_location("helios_ctl_aethon_writes", ROOT / "pkgs/helios-ctl.py")
            self.ctl = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(self.ctl)
        aethon.private_write(str(root / "aethon" / "ap-one.json"), CONFIG)
        self.root, self.agent, self.leases = root, FakeAgent(), []
        for patcher in (patch.object(aethon, "request", self.agent),
                        patch.object(self.ctl, "parse_leases", lambda: self.leases),
                        patch.object(self.ctl.syslog, "syslog", lambda *a: None)):
            patcher.start()
            self.addCleanup(patcher.stop)

    def run_ctl(self, action, data=None):
        output = io.StringIO()
        with patch.object(sys, "stdin", io.StringIO(json.dumps(data if data is not None else {}))), \
                contextlib.redirect_stdout(output):
            try:
                self.ctl.cmd_aethon(SimpleNamespace(action=action, id="ap-one"))
            except SystemExit:
                # fail() exits after printing its JSON error; the test reads that output.
                pass
        return json.loads(output.getvalue())

    def test_plan_stage_verify_confirm(self):
        refused = self.run_ctl("plan", {"slot": "wl0.1", "network": "strict"})
        self.assertIn("aethon grant /jffs/aethon wl0.1 50", refused["error"])
        self.assertIn("applied networks", self.run_ctl("plan", {"slot": "wl0.1", "network": "guest"})["error"])
        self.assertEqual(self.agent.posts(), [])
        planned = self.run_ctl("plan", {"slot": "wl0.1", "network": "iot"})
        self.assertEqual((planned["plan"]["vlan"], planned["label"]), (40, "IoT"))
        staged = self.run_ctl("stage", {"slot": "wl0.1", "network": "iot", "seconds": 120})
        self.assertTrue(staged["ok"], staged)
        self.assertEqual(staged["change"]["transaction"], TID)
        self.assertEqual(self.agent.calls[-1], ("POST", "/v1/assignments/stage", {"slot": "wl0.1", "vlan": 40, "seconds": 120}))
        self.assertIn("already waiting", self.run_ctl("stage", {"slot": "wl0.1", "network": "iot", "seconds": 120})["error"])
        status = self.ctl.aethon_status(self.ctl.load_state(), {"id": "ap-one", "kind": "ap", "label": "AP"})
        self.assertEqual(status["change"]["label"], "IoT")
        self.assertNotIn("token", json.dumps(status))
        # A lease on IoT from before the move proves nothing; a fresh one does.
        self.leases = [{"ip": "10.40.0.57", "mac": FakeAgent.STATION, "since": self.ctl.now() - 3600}]
        self.assertEqual(self.run_ctl("check")["result"]["outcome"], "waiting")
        self.leases = [{"ip": "10.40.0.57", "mac": FakeAgent.STATION, "since": self.ctl.now()}]
        self.assertEqual(self.run_ctl("check")["result"]["outcome"], "confirmed")
        self.assertIn(f"/v1/transactions/{TID}/confirm", self.agent.posts())
        self.assertFalse((self.root / "aethon" / "ap-one.json.change").exists())
        self.assertIn("No change is waiting", self.run_ctl("check")["error"])
        # The survey refreshed after the change drives Hardware's rows.
        status = self.ctl.aethon_status(self.ctl.load_state(), {"id": "ap-one", "kind": "ap", "label": "AP"})
        self.assertTrue(status["writeSupported"])
        self.assertNotIn("change", status)
        [row] = status["slots"]
        self.assertEqual(([c["network"] for c in row["choices"]], row["unmatchedGrants"], row["renamable"]), (["iot"], [70], True))

    def test_operator_acceptance_and_rollback(self):
        self.agent.stations = []
        self.run_ctl("stage", {"slot": "wl0.1", "network": "iot", "seconds": 60})
        self.assertEqual(self.run_ctl("check")["result"]["outcome"], "needs-acceptance")
        self.assertIn("expected", self.run_ctl("confirm", {"acceptNoClients": True, "force": True})["error"])
        self.assertEqual(self.run_ctl("rollback")["result"]["outcome"], "rolled-back")
        self.assertEqual(self.agent.posts()[-1], f"/v1/transactions/{TID}/rollback")
        self.agent.refuse["/v1/assignments/stage"] = (429, "cooldown")
        self.assertIn("one change a minute", self.run_ctl("stage", {"slot": "wl0.1", "network": "iot", "seconds": 60})["error"])
        self.agent.refuse.clear()
        self.run_ctl("stage", {"slot": "wl0.1", "network": "iot", "seconds": 60})
        self.assertEqual(self.run_ctl("confirm", {"acceptNoClients": True})["result"]["outcome"], "confirmed")

    def both_bands(self, shared):
        """RippsJail on both bands; wl0.1 (2.4 GHz) already on VLAN 40, wl1.1 (5 GHz) granted it too."""
        self.agent.slots = [{"slot": "wl0.1", "interface": "wl0.1", "ssid": "RippsJail", "enabled": True},
                            {"slot": "wl1.1", "interface": "wl1.1", "ssid": "RippsJail", "enabled": True}]
        self.agent.cap["grants"] = [{"slot": "wl0.1", "vlan": 40}, {"slot": "wl1.1", "vlan": 40}]
        if shared:
            self.agent.cap["sharedVlans"] = True
        self.agent.assignments = [{"slot": "wl0.1", "vlan": 40, "state": "active", "error": None}]
        self.agent.stations = ["02:de:00:00:00:24"]
        self.run_ctl("survey")

    def slot_rows(self):
        status = self.ctl.aethon_status(self.ctl.load_state(), {"id": "ap-one", "kind": "ap", "label": "AP"})
        return {r["slot"]: r for r in status["slots"]}

    def test_shared_vlan_join(self):
        self.both_bands(shared=True)
        [iot] = self.slot_rows()["wl1.1"]["choices"]
        self.assertEqual((iot["network"], iot["sharedWith"]), ("iot", [{"slot": "wl0.1", "ssid": "RippsJail"}]))
        self.agent.plan_extra = {"joinsExistingVlan": True, "operations": [{}] * 2, "rollback": [{}] * 2}
        planned = self.run_ctl("plan", {"slot": "wl1.1", "network": "iot"})
        self.assertEqual((planned["plan"]["joinsExistingVlan"], planned["plan"]["operations"]), (True, 2))
        self.assertTrue(self.run_ctl("stage", {"slot": "wl1.1", "network": "iot", "seconds": 120})["ok"])
        self.assertEqual(self.agent.calls[-1], ("POST", "/v1/assignments/stage", {"slot": "wl1.1", "vlan": 40, "seconds": 120}))
        # The 2.4 GHz station renewing its VLAN 40 lease proves nothing about wl1.1.
        self.leases = [{"ip": "10.40.0.24", "mac": "02:de:00:00:00:24", "since": self.ctl.now()}]
        self.assertEqual(self.run_ctl("check")["result"]["outcome"], "needs-acceptance")
        self.agent.elsewhere = {"02:de:00:00:00:50": "wl1.1"}
        self.assertEqual(self.run_ctl("check")["result"]["outcome"], "waiting")
        self.leases.append({"ip": "10.40.0.50", "mac": "02:de:00:00:00:50", "since": self.ctl.now()})
        result = self.run_ctl("check")["result"]
        self.assertEqual(result["outcome"], "confirmed")
        self.assertEqual(result["evidence"]["verified"], [{"mac": "02:de:00:00:00:50", "ip": "10.40.0.50"}])

    def test_older_agent_keeps_one_slot_per_vlan(self):
        self.both_bands(shared=False)
        self.assertEqual(self.slot_rows()["wl1.1"]["choices"], [])
        refused = self.run_ctl("plan", {"slot": "wl1.1", "network": "iot"})
        self.assertIn("already carries wl0.1", refused["error"])
        self.assertIn("0.1.0-alpha.5", refused["error"])
        self.assertIn("already carries wl0.1", self.run_ctl("stage", {"slot": "wl1.1", "network": "iot", "seconds": 120})["error"])
        self.assertEqual(self.agent.posts(), [])

    def test_status_carries_what_ap_commands_need(self):
        # Photosphere writes the SSH commands for the AP from these, never from the token.
        self.both_bands(shared=True)
        status = self.ctl.aethon_status(self.ctl.load_state(), {"id": "ap-one", "kind": "ap", "label": "AP"})
        self.assertEqual(status["apHome"], {"address": "10.99.0.20", "network": "mgmt", "label": "Mgmt", "vlan": 99, "helios": "10.99.0.1"})
        self.assertEqual([n["vlan"] for n in status["apNetworks"]], [99, 30, 40, 50])
        self.assertEqual(status["knownSlots"], ["wl0.1", "wl1.1"])
        self.assertNotIn(CONFIG["token"], json.dumps(status))
        self.assertNotIn(CONFIG["pin"], json.dumps(status))
        # The slots stay known when the survey is old; the rest waits for a new survey.
        self.ctl.now = lambda: 10 ** 10
        status = self.ctl.aethon_status(self.ctl.load_state(), {"id": "ap-one", "kind": "ap", "label": "AP"})
        self.assertEqual((status["health"], status["knownSlots"]), ("stale", ["wl0.1", "wl1.1"]))

    def test_rename(self):
        self.assertIn("1 to 32 bytes", self.run_ctl("rename", {"slot": "wl0.1", "ssid": "x" * 33})["error"])
        self.assertIn("--ssid-name wl0", self.run_ctl("rename", {"slot": "wl0", "ssid": "Home"})["error"])
        self.assertEqual(self.agent.posts(), [])
        renamed = self.run_ctl("rename", {"slot": "wl0.1", "ssid": "RippsJail 2"})
        self.assertEqual(renamed["rename"], {"slot": "wl0.1", "ssid": "RippsJail 2", "restartingWireless": True})
        self.assertEqual(self.agent.calls[-1], ("POST", "/v1/ssids/rename", {"slot": "wl0.1", "ssid": "RippsJail 2"}))

    def test_read_only_agent(self):
        self.agent.cap = {"api": 1}
        self.assertIn("doesn't accept changes", self.run_ctl("plan", {"slot": "wl0.1", "network": "iot"})["error"])
        self.assertIn("isn't allowed", self.run_ctl("rename", {"slot": "wl0.1", "ssid": "x"})["error"])
        self.assertEqual(self.agent.posts(), [])


class Enrollment(unittest.TestCase):
    def test_certificate_registration_and_revocation(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            directory = root / "radius"
            directory.mkdir(mode=0o700)
            (directory / "enrolled.json").write_text("{}")
            (directory / "revoked.json").write_text("[]")
            config = root / "config.json"
            config.write_text(json.dumps({"radius": {"enabled": True, "grants": {"device-one": {}, "device-two": {}}}}))
            systemctl = root / "systemctl"
            systemctl.write_text("#!/bin/sh\nexit 0\n")
            systemctl.chmod(0o700)
            env = dict(os.environ, HELIOS_CONFIG=str(config), HELIOS_DATA_DIR=tmp,
                       PATH=tmp + ":" + os.environ["PATH"])
            def openssl(*args):
                subprocess.run(["openssl", *args], cwd=directory, check=True, capture_output=True)
            openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                    "-subj", "/CN=TestCA", "-keyout", "ca.key", "-out", "client-ca.pem")
            openssl("req", "-new", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=device-one",
                    "-keyout", "client.key", "-out", "client.csr")
            (directory / "client.ext").write_text("extendedKeyUsage=clientAuth\n")
            openssl("x509", "-req", "-in", "client.csr", "-CA", "client-ca.pem", "-CAkey", "ca.key",
                    "-CAcreateserial", "-days", "1", "-extfile", "client.ext", "-out", "client.pem")
            cert = (directory / "client.pem").read_text()
            def ctl(action, identity, data=""):
                return subprocess.run([sys.executable, str(ROOT / "pkgs/helios-ctl.py"), action, identity],
                                      env=env, text=True, input=data, capture_output=True)
            bad = ctl("radius-enroll", "device-two", cert)
            self.assertNotEqual(bad.returncode, 0)
            good = ctl("radius-enroll", "device-one", cert)
            self.assertEqual(good.returncode, 0, good.stdout + good.stderr)
            enrolled = json.loads((directory / "enrolled.json").read_text())
            self.assertRegex(enrolled["device-one"], "^[0-9a-f]+$")
            self.assertNotEqual(ctl("radius-enroll", "device-one", cert).returncode, 0)
            revoked = ctl("radius-revoke", "device-one")
            self.assertEqual(revoked.returncode, 0, revoked.stdout + revoked.stderr)
            self.assertEqual(json.loads((directory / "revoked.json").read_text()), ["device-one"])
            self.assertNotEqual(ctl("radius-enroll", "device-one", cert).returncode, 0)

    def test_revocation_when_disabled_or_grant_removed(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            directory = root / "radius"
            directory.mkdir(mode=0o700)
            (directory / "enrolled.json").write_text(json.dumps({"old-phone": "0a", "laptop": "0b"}))
            (directory / "revoked.json").write_text("[]")
            config = root / "config.json"
            # RADIUS disabled: helios-radius does not exist, so any systemctl call fails.
            config.write_text(json.dumps({"radius": {"enabled": False, "grants": {"laptop": {}}}}))
            systemctl = root / "systemctl"
            systemctl.write_text("#!/bin/sh\nexit 5\n")
            systemctl.chmod(0o700)
            env = dict(os.environ, HELIOS_CONFIG=str(config), HELIOS_DATA_DIR=tmp,
                       PATH=tmp + ":" + os.environ["PATH"])
            def revoke(identity):
                return subprocess.run([sys.executable, str(ROOT / "pkgs/helios-ctl.py"), "radius-revoke", identity],
                                      env=env, text=True, capture_output=True)
            for identity in ("laptop", "old-phone"):
                result = revoke(identity)
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertEqual(json.loads((directory / "revoked.json").read_text()), ["laptop", "old-phone"])
            self.assertNotEqual(revoke("never-enrolled").returncode, 0)


class Authorization(unittest.TestCase):
    def test_runtime_snapshot_and_revocation(self):
        settings = {"networks": [{"name": "family", "vlan": 30, "role": "family",
                                  "access": {"admin": False, "reach": []}}],
                    "devices": [{"mac": "02:00:00:00:00:01", "vlan": "family"}],
                    "grants": {"client": {"mac": "02:00:00:00:00:01", "networks": {"family": 30}}},
                    "qualifiedDataVlans": [30], "clients": ["10.99.0.2"], "bind": "10.99.0.1"}
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            clients = root / "clients"
            clients.write_text(json.dumps({"10.99.0.2": "a"*64}))
            revoked = root / "revoked"
            revoked.write_text("[]")
            (root / "enrolled").write_text('{"client":"abcdef"}')
            def generate():
                radius.generate(settings, clients, root, root, "/package")
                p = root / "radiusd.conf"
                self.assertEqual(p.stat().st_mode & 0o777, 0o600)
                return p.read_text()
            first = generate()
            self.assertIn('Tunnel-Private-Group-Id := "30"', first)
            self.assertIn("require_message_authenticator = yes", first)
            settings["devices"][0]["vlan"] = "missing"
            self.assertNotIn('Tunnel-Private-Group-Id := "30"', generate())
            settings["devices"][0]["vlan"] = "family"  # simulate rollback
            self.assertIn('Tunnel-Private-Group-Id := "30"', generate())
            revoked.write_text('["client"]')
            self.assertNotIn('Tunnel-Private-Group-Id := "30"', generate())
            clients.write_text("{}")
            with self.assertRaises(ValueError):
                generate()

    def test_independent_grants(self):
        networks = [
            {"name": "family", "vlan": 30, "role": "family", "access": {"admin": False, "reach": []}},
            {"name": "iot", "vlan": 40, "role": "iot", "access": {"admin": False, "reach": []}},
            {"name": "trusted", "vlan": 20, "role": "trusted", "access": {"admin": True, "reach": "all"}},
        ]
        devices = [{"mac": "00:00:00:00:00:01", "vlan": "family"},
                   {"mac": "00:00:00:00:00:02", "vlan": "iot"},
                   {"mac": "00:00:00:00:00:03", "vlan": "trusted"}]
        grants = {"client-one": {"mac": devices[0]["mac"], "networks": {"family": 30, "iot": 40}},
                  "client-two": {"mac": devices[1]["mac"], "networks": {"iot": 40}},
                  "client-three": {"mac": devices[2]["mac"], "networks": {"trusted": 20}}}
        def policy():
            return radius.authorization(networks, devices, grants, [20, 30, 40])
        self.assertEqual(policy(), {"client-one": 30, "client-two": 40})
        self.assertEqual(radius.authorization(networks, devices, grants), {})
        self.assertIn('Tunnel-Private-Group-Id := "30"', radius.render_policy(policy(), {"client-one": "abcd", "client-two": "1234"}))
        devices[0]["vlan"] = "iot"
        self.assertEqual(policy()["client-one"], 40)
        devices[1]["vlan"] = "family"
        self.assertNotIn("client-two", policy())
        del grants["client-one"]
        self.assertEqual(policy(), {})
        self.assertIn("Auth-Type := Reject", radius.render_policy(policy(), {"client-one": "abcd", "client-two": "1234"}))


if __name__ == "__main__":
    unittest.main()
