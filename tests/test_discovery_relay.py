"""Unit tests for the discovery relay (pkgs/discovery_relay.py) with its Jellyfin entry:
packet handling, the rule table, rate limits, the reply format and the server info fetch."""
import json
import socket
import sys
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "pkgs"))
import discovery_relay as relay  # noqa: E402

JELLYFIN = {"id": "jellyfin", "name": "Jellyfin / Emby",
            "entries": [{"proto": "tcp", "ports": "8096"}, {"proto": "tcp", "ports": "8920"}]}
TV, SERVER = "10.30.0.20", "10.20.0.10"
CATALOG = json.loads((Path(relay.__file__).parent / "discovery-relay.json").read_text())["services"]
JF = next(s for s in CATALOG if s["id"] == "jellyfin")
QUESTION, PORT, INFO = JF["questions"][0].encode(), JF["port"], JF["info"]
EMBY = next(s for s in CATALOG if s["id"] == "emby")


def data(rules, listen=("family",), apps=("jellyfin",)):
    return {
        "relays": [{**s, "listen": list(listen) if s["id"] in apps else []} for s in CATALOG],
        "networks": [{"name": "trusted", "prefix": "10.20.0"}, {"name": "family", "prefix": "10.30.0"}],
        "devices": [{"mac": "02:00:00:00:20:10", "ip": SERVER, "vlan": "trusted", "groups": ["media"]},
                    {"mac": "02:00:00:00:30:20", "ip": TV, "vlan": "family", "groups": []}],
        "rules": rules, "services": [JELLYFIN], "addresses": [],
    }


def rule(name, source, destination, action="allow", service=None, enabled=True):
    return {"id": name, "name": name, "enabled": enabled, "action": action, "source": source,
            "destination": destination, "service": service or {"type": "serviceObject", "serviceId": "jellyfin"}}


TV_TO_SERVER = rule("tv", {"type": "device", "ids": ["02:00:00:00:30:20"]}, {"type": "group", "ids": ["media"]})


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


class Relay(unittest.TestCase):
    def make(self, rules=(TV_TO_SERVER,), info=None):
        self.clock, self.fetched, self.logs = Clock(), [], []
        info = info if info is not None else {"id": "0123abcd", "name": "Media box"}

        def fetch(scheme, ip, port, page):
            self.assertEqual(page, INFO)
            self.fetched.append((scheme, ip, port))
            return info or None
        return relay.Relay(relay.build_table(data(list(rules))), fetch=fetch, clock=self.clock, log=self.logs.append)

    def test_reply_format(self):
        replies = self.make().answer("family", PORT, TV, QUESTION)
        self.assertEqual(len(replies), 1)
        self.assertEqual(json.loads(replies[0]), {"Address": f"http://{SERVER}:8096", "Id": "0123abcd",
                                                  "Name": "Media box", "EndpointAddress": None})
        self.assertEqual(list(json.loads(replies[0])), ["Address", "Id", "Name", "EndpointAddress"])

    def test_exact_question_only(self):
        r = self.make()
        for payload in (b"Who is JellyfinServer?\n", b"WHO IS JELLYFINSERVER?", b" Who is JellyfinServer?", b"Who is JellyfinServer", b"",
                        b"Who is JellyfinServer?" * 2, b"Who is EmbyServer?"):
            self.assertEqual(r.answer("family", PORT, TV, payload), [], payload)
        self.assertEqual(self.fetched, [])
        # Both spellings Jellyfin clients use
        self.assertEqual(len(r.answer("family", PORT, TV, b"who is JellyfinServer?")), 1)

    def test_source_must_be_inside_the_network(self):
        r = self.make(rules=[rule("all", {"type": "network", "ids": ["family"]}, {"type": "group", "ids": ["media"]})])
        for client in ("10.20.0.30", "10.30.0.0", "10.30.0.1", "10.30.0.255", "192.0.2.7", "::1", "nonsense"):
            self.assertEqual(r.answer("family", PORT, client, QUESTION), [], client)
        self.assertEqual(r.answer("trusted", PORT, SERVER, QUESTION), [], "not a chosen network")
        self.assertEqual(len(r.answer("family", PORT, "10.30.0.99", QUESTION)), 1)

    def test_no_rule_no_answer(self):
        r = self.make(rules=[])
        self.assertEqual(r.answer("family", PORT, TV, QUESTION), [])
        self.assertEqual(self.fetched, [])
        self.assertTrue(any("no firewall rule" in line for line in self.logs))
        # The rule names one device: another one on the same network hears nothing
        r = self.make()
        self.assertEqual(r.answer("family", PORT, "10.30.0.21", QUESTION), [])

    def test_first_match_wins(self):
        block = rule("block", {"type": "network", "ids": ["family"]}, {"type": "any", "ids": []}, action="block",
                     service={"type": "any"})
        self.assertEqual(self.make(rules=[block, TV_TO_SERVER]).answer("family", PORT, TV, QUESTION), [])
        self.assertEqual(len(self.make(rules=[TV_TO_SERVER, block]).answer("family", PORT, TV, QUESTION)), 1)
        off = {**block, "enabled": False}
        self.assertEqual(len(self.make(rules=[off, TV_TO_SERVER]).answer("family", PORT, TV, QUESTION)), 1)

    def test_https_only_when_http_is_not_allowed(self):
        https = rule("tls", {"type": "device", "ids": ["02:00:00:00:30:20"]}, {"type": "group", "ids": ["media"]},
                     service={"type": "custom", "entries": [{"proto": "tcp", "ports": "8920"}]})
        replies = self.make(rules=[https]).answer("family", PORT, TV, QUESTION)
        self.assertEqual(json.loads(replies[0])["Address"], f"https://{SERVER}:8920")
        self.assertEqual(self.fetched, [("https", SERVER, 8920)])

    def test_per_source_and_overall_rate_limits(self):
        r = self.make(rules=[rule("all", {"type": "network", "ids": ["family"]}, {"type": "group", "ids": ["media"]})])
        burst, rate = relay.Relay.PER_SOURCE
        answered = [bool(r.answer("family", PORT, TV, QUESTION)) for _ in range(burst + 3)]
        self.assertEqual(answered, [True] * burst + [False] * 3)
        self.clock.now += 1 / rate
        self.assertTrue(r.answer("family", PORT, TV, QUESTION))
        self.assertFalse(r.answer("family", PORT, TV, QUESTION))
        # Everyone together: the overall budget runs out too
        total, _ = relay.Relay.OVERALL
        count = sum(bool(r.answer("family", PORT, f"10.30.0.{host}", QUESTION)) for host in range(10, 10 + total + 20))
        self.assertLessEqual(count, total)
        self.assertGreater(count, 0)

    def test_server_info_is_cached_and_failures_are_quiet(self):
        r = self.make()
        r.answer("family", PORT, TV, QUESTION)
        self.clock.now += 10
        r.answer("family", PORT, TV, QUESTION)
        self.assertEqual(len(self.fetched), 1)
        self.clock.now += relay.INFO_TTL + 1
        r.answer("family", PORT, TV, QUESTION)
        self.assertEqual(len(self.fetched), 2)
        r = self.make(info=False)
        self.assertEqual(r.answer("family", PORT, TV, QUESTION), [])
        self.clock.now += 10
        self.assertEqual(r.answer("family", PORT, TV, QUESTION), [])
        self.assertEqual(len(self.fetched), 1, "a server that didn't answer isn't asked again at once")

    def test_parse_info(self):
        ok = relay.parse_info(json.dumps({"Id": "f00d-BEEF", "ServerName": "Den\u0007 server\n", "Version": "10.10"}), INFO)
        self.assertEqual(ok, {"id": "f00d-BEEF", "name": "Den server"})
        self.assertEqual(relay.parse_info(json.dumps({"Id": "abc"}), INFO)["name"], "")
        self.assertEqual(json.loads(relay.build_reply(JF, "http://x:1", {"id": "abc", "name": ""}))["Name"], "Jellyfin")
        for bad in (b"[]", b"not json", json.dumps({"Id": "a b"}), json.dumps({"Id": "x" * 65}), json.dumps({"Id": 7})):
            self.assertIsNone(relay.parse_info(bad, INFO), bad)
        self.assertEqual(len(relay.parse_info(json.dumps({"Id": "a", "ServerName": "n" * 500}), INFO)["name"]), 100)


class Table(unittest.TestCase):
    def test_only_named_hosts_on_other_networks(self):
        to_net = rule("net", {"type": "any", "ids": []}, {"type": "network", "ids": ["trusted"]})
        self.assertEqual(relay.build_table(data([to_net]))["jellyfin"]["networks"]["family"]["servers"], [])
        same = rule("same", {"type": "network", "ids": ["trusted"]}, {"type": "group", "ids": ["media"]})
        self.assertEqual(relay.build_table(data([same], listen=["trusted"]))["jellyfin"]["networks"]["trusted"]["servers"], [])
        host = rule("host", {"type": "network", "ids": ["family"]},
                    {"type": "address", "ids": [], "entries": ["10.20.0.77"], "scope": "trusted"})
        table = relay.build_table(data([host]))
        self.assertEqual([s["ip"] for s in table["jellyfin"]["networks"]["family"]["servers"]], ["10.20.0.77"])
        self.assertEqual(table["jellyfin"]["networks"]["family"]["gateway"], "10.30.0.1")
        wrong_scope = {**host, "destination": {**host["destination"], "scope": "family"}}
        self.assertEqual(relay.build_table(data([wrong_scope]))["jellyfin"]["networks"]["family"]["servers"], [])

    def test_unknown_listen_networks_are_ignored(self):
        self.assertEqual(relay.build_table(data([TV_TO_SERVER], listen=["mgmt"]))["jellyfin"]["networks"], {})

    def test_summary(self):
        block = rule("block", {"type": "device", "ids": ["02:00:00:00:30:20"]}, {"type": "any", "ids": []},
                     action="block", service={"type": "any"})
        everyone = rule("everyone", {"type": "network", "ids": ["family"]}, {"type": "group", "ids": ["media"]})
        out = relay.summary(relay.build_table(data([block, everyone])))
        self.assertEqual(out, [{"service": "jellyfin", "network": "family", "server": SERVER, "serverNetwork": "trusted", "port": 8096,
                                "rule": "everyone", "clients": None, "except": [TV + "/32"]}])


class Catalog(unittest.TestCase):
    def test_the_shipped_catalog_is_valid(self):
        self.assertIn("jellyfin", relay.check_catalog(CATALOG))

    def test_bad_entries_are_refused(self):
        for change in ({"port": 80}, {"questions": []}, {"questions": [""]}, {"questions": ["a", "a"]}, {"servers": []},
                       {"servers": [{"port": 1, "scheme": "ftp"}]}, {"info": {"path": "x", "id": "Id", "name": "N"}},
                       {"info": {"path": "/a b", "id": "Id", "name": "N"}}, {"info": {**INFO, "unless": {"A": 1}}},
                       {"reply": {"A": 1}}, {"reply": {"A": "{secret}"}}, {"reply": {"A": "{0}"}}, {"reply": {"A": "{url.__class__}"}},
                       {"reply": {}}, {"id": "Bad id"}, {"name": ""}, {"port": True}):
            with self.assertRaises(ValueError, msg=change):
                relay.check_catalog([{**JF, **change}])
        with self.assertRaises(ValueError):
            relay.check_catalog([JF, JF])

    def test_a_second_service_on_the_same_port(self):
        other = {**JF, "id": "other", "name": "Other", "questions": ["Who is OtherServer?"],
                 "reply": {"Url": "{url}", "Who": "{name}"}}
        d = data([TV_TO_SERVER])
        d["relays"].append({**other, "listen": ["family"]})
        r = relay.Relay(relay.build_table(d), fetch=lambda *a: {"id": "abc", "name": "Box"}, log=lambda t: None)
        self.assertEqual(r.listeners(), [("family", PORT)])
        self.assertEqual(json.loads(r.answer("family", PORT, TV, b"Who is OtherServer?")[0]),
                         {"Url": f"http://{SERVER}:8096", "Who": "Box"})
        self.assertEqual(json.loads(r.answer("family", PORT, TV, QUESTION)[0])["Name"], "Box")
        self.assertEqual(r.answer("family", PORT + 1, TV, QUESTION), [])


    def test_reserved_ports_and_clashing_questions(self):
        with self.assertRaisesRegex(ValueError, "used by the router"):
            relay.check_catalog([{**JF, "port": 5353}], reserved={5353})
        with self.assertRaisesRegex(ValueError, "already answers"):
            relay.check_catalog([JF, {**JF, "id": "copy", "questions": [JF["questions"][1], "Who else?"]}])
        # The same question on another port is a different app
        relay.check_catalog([JF, {**JF, "id": "elsewhere", "port": PORT + 1}])

    def test_jellyfin_and_emby_share_the_port_but_not_servers(self):
        both = data([TV_TO_SERVER], apps=("jellyfin", "emby"))
        pages = {"jellyfin": {"Id": "aaa", "ServerName": "Jelly", "ProductName": "Jellyfin Server"}}

        def fetch(scheme, ip, port, info):
            return relay.parse_info(json.dumps(pages["jellyfin"]), info)
        r = relay.Relay(relay.build_table(both), fetch=fetch, log=lambda t: None)
        self.assertEqual(r.listeners(), [("family", PORT)])
        self.assertEqual(json.loads(r.answer("family", PORT, TV, b"who is JellyfinServer?")[0])["Name"], "Jelly")
        self.assertEqual(r.answer("family", PORT, TV, b"who is EmbyServer?"), [], "an Emby app hears nothing of a Jellyfin server")
        pages["jellyfin"] = {"Id": "bbb", "ServerName": "Emby box"}
        r = relay.Relay(relay.build_table(both), fetch=fetch, log=lambda t: None)
        reply = json.loads(r.answer("family", PORT, "10.30.0.20", b"who is MediaBrowserServer_v2?")[0])
        self.assertEqual(reply, {"Address": f"http://{SERVER}:8096", "Id": "bbb", "Name": "Emby box"})


class Fetch(unittest.TestCase):
    def test_fetch_info_from_a_local_server(self):
        seen = []

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                seen.append(self.path)
                body = json.dumps({"Id": "abc123", "ServerName": "Test"}).encode()
                self.send_response(200 if self.path == INFO["path"] else 404)
                self.end_headers()
                self.wfile.write(body)
        server = HTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            self.assertEqual(relay.fetch_info("http", "127.0.0.1", server.server_port, INFO), {"id": "abc123", "name": "Test"})
            self.assertEqual(seen, [INFO["path"]])
        finally:
            server.shutdown()
            server.server_close()
        self.assertIsNone(relay.fetch_info("http", "127.0.0.1", server.server_port, INFO))

    def test_listen_binds_to_one_interface(self):
        try:
            sock = relay.listen("lo", PORT)
        except OSError as error:
            raise unittest.SkipTest(f"cannot bind UDP {PORT} on lo here: {error}") from error
        try:
            client = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            client.sendto(QUESTION, ("127.0.0.1", PORT))
            sock.setblocking(True)
            sock.settimeout(2)
            payload, (address, _) = sock.recvfrom(512)
            self.assertEqual((payload, address), (QUESTION, "127.0.0.1"))
            self.assertEqual(sock.getsockopt(socket.SOL_SOCKET, socket.SO_BINDTODEVICE, 16).rstrip(b"\0"), b"lo")
            client.close()
        finally:
            sock.close()


if __name__ == "__main__":
    unittest.main(verbosity=2)
