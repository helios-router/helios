"""Offline controller tests, including a real TLS socket with a simulated AP."""
import hashlib
import http.server
import importlib.util
import json
import os
import shutil
from pathlib import Path
import ssl
import subprocess
import sys
import tempfile
import threading
import unittest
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


class SetupCommand(unittest.TestCase):
    request = {"address": "10.99.0.20", "port": 9443}
    names = ["aarch64-unknown-linux-musl", "armv7-unknown-linux-musleabihf",
             "armv7-unknown-linux-musleabi", "x86_64-unknown-linux-musl"]

    def test_release_pin(self):
        self.assertRegex(aethon.RELEASE, r"^v\d+\.\d+\.\d+(-[a-z]+\.\d+)?$")
        self.assertRegex(aethon.RELEASE_SHA256SUMS, "^[0-9a-f]{64}$")

    def test_request_validation(self):
        self.assertEqual(aethon.setup_request(self.request), self.request)
        for bad in [dict(self.request, port="9443"), dict(self.request, address="127.0.0.1"),
                    dict(self.request, arch="aarch64-unknown-linux-musl"), {"address": "10.99.0.20"}]:
            with self.assertRaises(ValueError):
                aethon.setup_request(bad)
        with self.assertRaises(ValueError):
            aethon.setup_command(self.request, "'; reboot; '", "10.99.0.1")
        with self.assertRaises(ValueError):
            aethon.setup_command(self.request, "a" * 64, "10.99.0.1; reboot")

    def test_command_fits_busybox_line(self):
        widest = aethon.setup_command({"address": "192.168.255.254", "port": 65535}, "a" * 64, "192.168.255.253")
        self.assertLessEqual(len(widest), aethon.SETUP_COMMAND_LIMIT)
        self.assertEqual(widest.count("'"), 2)
        self.assertNotIn("\n", widest)

    def test_command_detects_cpu_and_tools_and_verifies_before_running(self):
        """Run the generated line against stub AP tools: uname, nvram, curl/wget,
        sha256sum/openssl, and one stub binary per release asset."""
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            calls, release = root / "calls", root / "release"
            release.mkdir()
            sums = []
            for name in self.names:
                binary = release / f"aethon-{name}"
                binary.write_text(f"#!/bin/sh\necho {name} \"$@\" >> {calls}\n")
                sums.append(f"{hashlib.sha256(binary.read_bytes()).hexdigest()}  aethon-{name}\n")
            (release / "SHA256SUMS").write_text("".join(sums))
            pin = hashlib.sha256((release / "SHA256SUMS").read_bytes()).hexdigest()

            def tools(name, *links, **scripts):
                folder = root / name
                folder.mkdir()
                for tool in links:
                    (folder / tool).symlink_to(shutil.which(tool))
                for tool, body in scripts.items():
                    (folder / tool).write_text("#!/bin/sh\n" + body + "\n")
                    (folder / tool).chmod(0o755)
                return folder
            # The AP: uname from $CPU, downloads served from `release`.
            # curl and wget are both called as: TOOL FLAGS DESTINATION URL.
            fetch = f'cp {release}/"${{3##*/}}" "$2"'
            # grep answers /proc/cpuinfo and /proc/mounts from $FEATURES and $MOUNTS, with the script's own pattern.
            grep = shutil.which("grep")
            ap = tools("ap", "sh", "cp", "chmod", "rm",
                       grep=f'case "$*" in *cpuinfo*) echo "Features : $FEATURES" | {grep} "$1" "$2"; exit;; '
                            f'*mounts*) echo "$MOUNTS" | {grep} "$1" "$2"; exit;; esac; exec {grep} "$@"',
                       uname='echo "$CPU"', curl=fetch,
                       nvram=f'echo nvram "$@" >> {calls}')
            wget_only = tools("wget", wget=fetch)
            sha = tools("sha", "sha256sum")
            openssl = tools("openssl", "openssl")
            verifier = "c" * 64
            setup = f"setup --verifier {verifier} --replace --start --boot /jffs/aethon 10.99.0.1 10.99.0.20:9443"

            def run(cpu="aarch64", jffs="/dev/mtdblock9 /jffs jffs2 rw,noatime 0 0", path=(), sums_pin=pin, drop_curl=False, features="fp asimd"):
                if calls.exists():
                    calls.unlink()
                with patch.object(aethon, "RELEASE_SHA256SUMS", sums_pin):
                    command = aethon.setup_command(self.request, verifier, "10.99.0.1")
                folders = [str(p) for p in path] + [str(ap)]
                if drop_curl:
                    (ap / "curl").rename(root / "curl")
                try:
                    command = command.replace("https://github.com/helios-router/aethon/releases/download/" + aethon.RELEASE, "release")
                    result = subprocess.run(["/bin/sh", "-c", command[len("sh -c '"):-1]], capture_output=True, text=True,
                                            env={"PATH": ":".join(folders), "CPU": cpu, "MOUNTS": "rootfs / rootfs rw 0 0\n" + jffs, "FEATURES": features})
                finally:
                    if drop_curl:
                        (root / "curl").rename(ap / "curl")
                return result, calls.read_text().splitlines() if calls.exists() else []

            nvram = ["nvram set jffs2_scripts=1", "nvram commit"]
            # CPU detection, with sha256sum or (as on Merlin) only openssl.
            # 32-bit ARM: hard-float only with VFPv3 or later (Northstar Cortex-A9s have none).
            for cpu, features, path, binary in [
                    ("aarch64", "fp asimd", [sha], "aarch64-unknown-linux-musl"),
                    ("x86_64", "", [openssl], "x86_64-unknown-linux-musl"),
                    ("armv7l", "half thumb fastmult edsp tls", [openssl], "armv7-unknown-linux-musleabi"),
                    ("armv7l", "half thumb fastmult vfp edsp tls", [openssl], "armv7-unknown-linux-musleabi"),
                    ("armv7l", "half thumb fastmult vfp edsp neon vfpv3 tls vfpd32", [openssl], "armv7-unknown-linux-musleabihf"),
                    ("armv7l", "half thumb fastmult vfp edsp neon vfpv3 tls vfpv4 idiva idivt", [sha], "armv7-unknown-linux-musleabihf")]:
                result, ran = run(cpu, path=path, features=features)
                self.assertEqual(result.returncode, 0, (cpu, result.stderr))
                self.assertEqual(ran, nvram + [f"{binary} {setup}"], cpu)
                self.assertIn(f"aethon: aethon-{binary} ok", result.stdout)
            # wget when there is no curl.
            result, ran = run(path=[sha, wget_only], drop_curl=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(ran[-1], f"aarch64-unknown-linux-musl {setup}")
            # Refusals: nothing installed, nothing run, nvram untouched.
            for kwargs, message in [(dict(cpu="mips"), "no build for mips"),
                                    (dict(jffs="tmpfs /tmp tmpfs rw 0 0", path=[sha]), "/jffs is not mounted"),
                                    (dict(jffs="/dev/sda1 /jffs2 ext4 rw 0 0", path=[sha]), "/jffs is not mounted"),
                                    (dict(path=[]), "openssl"),
                                    (dict(path=[sha], sums_pin="0" * 64), "bad SHA256SUMS")]:
                result, ran = run(**kwargs)
                self.assertNotEqual(result.returncode, 0, kwargs)
                self.assertIn(message, result.stderr, kwargs)
                self.assertEqual(ran, [], kwargs)
            # A binary that doesn't match SHA256SUMS is never run.
            (release / "aethon-aarch64-unknown-linux-musl").write_text("#!/bin/sh\necho tampered >> " + str(calls) + "\n")
            result, ran = run(path=[sha])
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("bad aethon-aarch64-unknown-linux-musl", result.stderr)
            self.assertEqual(ran, [])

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
