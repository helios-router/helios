"""Deterministic adversarial checks; entirely offline and no live credentials."""
import copy
import ipaddress
import random
import re
import unittest
from unittest.mock import patch

from test_aethon import ROOT, aethon, radius


class ControllerInvariants(unittest.TestCase):
    def test_survey_never_writes(self):
        # A survey only reads, whatever the agent advertises; writes need explicit calls.
        for advertised in (True, False, None):
            cap = {"api": 1, "assignmentMethods": ["ssid", "station", "port", "shell"],
                   "grants": [{"slot": "wl0.1", "vlan": 40}, {"slot": "wl0.1", "vlan": 30}], "managementVlan": 30}
            if advertised is not None:
                cap["writeSupported"] = advertised
            replies = [cap, {"api": 1}] + ([{"api": 1, "assignments": [], "pending": {"pending": False}}] if advertised else [])
            with patch.object(aethon, "get", side_effect=replies) as request, \
                    patch.object(aethon, "request", side_effect=AssertionError("survey sent a raw request")):
                answer = aethon.survey({})
                self.assertEqual(answer["writeSupported"], advertised is True)
                # The management VLAN is never offered, even if a grant names it.
                self.assertEqual(answer["grants"], [{"slot": "wl0.1", "vlan": 40}] if advertised else [])
                self.assertNotIn("shell", answer["advertisedMethods"])
                self.assertEqual([c.args[1] for c in request.call_args_list],
                                 ["capabilities", "inventory"] + (["assignments"] if advertised else []))
        for value in ("true", 1, [True]):
            with self.assertRaises(ValueError):
                aethon.write_capabilities({"writeSupported": value})
        for endpoint in ("shell", "assignments/stage", "transactions/confirm", "../inventory"):
            with patch.object(aethon.socket, "create_connection") as connect:
                with self.assertRaises(ValueError):
                    aethon.get({}, endpoint)
                connect.assert_not_called()
        for method, path in (("PUT", "/v1/assignments/plan"), ("POST", "/v1/../shell"), ("GET", "/v1/transactions/aethon-xyz"),
                             ("POST", "/v1/transactions/aethon-" + "0" * 32 + "/confirm/../x")):
            with patch.object(aethon.socket, "create_connection") as connect:
                with self.assertRaises(ValueError):
                    aethon.request({}, method, path)
                connect.assert_not_called()

    def test_pairing_invalid_inputs(self):
        valid = {"address": "192.0.2.10", "port": 8443, "pin": "0"*64, "token": "a"*64}
        self.assertEqual(aethon.pairing(valid), valid)
        for key, values in {
            "address": ["localhost", "127.0.0.1", "0.0.0.0", "224.0.0.1",
                        "169.254.1.1", "2001:db8::1", None],
            "port": [0, 65536, True, "8443", -1],
            "pin": ["a"*63, "A"*64, "g"*64, None],
            "token": ["", "a"*65, "a"*63 + "\n", None],
        }.items():
            for value in values:
                with self.subTest(field=key, kind=type(value).__name__):
                    with self.assertRaises(ValueError):
                        aethon.pairing(dict(valid, **{key: value}))
        with self.assertRaises(ValueError):
            aethon.pairing(dict(valid, insecure=True))

    def test_randomized_vlan_policy(self):
        rng = random.Random(20261207)
        for _ in range(500):
            vlan = rng.randrange(1, 4095)
            qualified = rng.choice([True, False])
            granted = rng.choice([True, False])
            admin = rng.choice([True, False])
            reach = rng.choice([[], ["other"], "all"])
            role = rng.choice(["family", "iot", "strict", "trusted", "mgmt"])
            duplicate = rng.choice([True, False])
            renumber = rng.choice([True, False])
            networks = [{"name": "demo", "vlan": vlan, "role": role,
                         "access": {"admin": admin, "reach": reach}}]
            if duplicate:
                networks.append(dict(networks[0], name="other"))
            devices = [{"mac": "02:00:00:00:00:01", "vlan": "demo"}]
            grants = {"demo-client": {"mac": devices[0]["mac"], "networks": {
                "demo": vlan + 1 if renumber else vlan} if granted else {}}}
            expected = (qualified and granted and not admin and not reach
                        and role not in ("trusted", "mgmt") and not duplicate and not renumber)
            result = radius.authorization(networks, devices, grants, [vlan] if qualified else [])
            self.assertEqual(result, {"demo-client": vlan} if expected else {})

    def test_ambiguous_topology_never_claims_vlan(self):
        vlan = 173
        inventory = {"ssidSlots": [{"ssid": "Demo", "interface": "wl0.1"}],
                     "topology": {"complete": True,
                                  "links": [{"name": "wl0.1", "master": "br173"},
                                            {"name": "eth0.173", "master": "br173"}],
                                  "bridges": [{"name": "br173", "members": ["wl0.1", "eth0.173"]}],
                                  "vlans": [{"name": "eth0.173", "parent": "eth0", "vlan": vlan}]}}
        networks = [{"name": "demo", "vlan": vlan}]
        desired = [{"ssid": "Demo", "network": "demo"}]
        def observed(inv):
            return aethon.ssid_assignments(inv, desired, networks)[0]["observedVlan"]
        self.assertEqual(observed(inventory), vlan)
        for change in (
            lambda t: t.update(complete=False),
            lambda t: t["links"].clear(),
            lambda t: t["bridges"][0]["members"].append("eth0"),
            lambda t: t["links"].append(t["links"][0]),
            lambda t: t["vlans"].append(t["vlans"][0]),
            lambda t: t["links"][1].update(master="br0"),
        ):
            bad = copy.deepcopy(inventory)
            change(bad["topology"])
            self.assertIsNone(observed(bad))


class DemoPrivacy(unittest.TestCase):
    def test_demo_identifiers(self):
        source = (ROOT / "tests/mock/base1/cockpit.js").read_text()
        macs = re.findall(r"(?<![0-9a-f:])(?:[0-9a-f]{2}:){5}[0-9a-f]{2}(?![0-9a-f:])", source, re.I)
        self.assertGreater(len(macs), 10)
        for mac in macs:
            self.assertTrue(mac.startswith(("02:de:00:00:00:", "02:00:00:00:01:")))
        for value in re.findall(r"\b(?:\d{1,3}\.){3}\d{1,3}\b", source):
            try:
                address = ipaddress.IPv4Address(value)
            except ValueError:
                continue  # version number, not an address
            self.assertFalse(address.is_global, "Demo must not contain a public IPv4 address")
        self.assertIn("DEMO-ONLY-NOT-A-REAL-PASSWORD", source)
        self.assertIn("DEMODEMODEMODEMODEMODEMODEMODEMO", source)
        self.assertIn("2001:db8:ffff::1", source)


if __name__ == "__main__":
    unittest.main()
