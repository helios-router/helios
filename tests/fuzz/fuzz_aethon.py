"""Fuzz Aethon untrusted API inputs and RADIUS authorization policies."""
import importlib.util
import json
import os
import sys

import atheris

with atheris.instrument_imports():
    import helios_fuzz


def _load_pkg(name, filename):
    path = os.path.join(os.path.dirname(helios_fuzz.CTL), filename)
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


aethon = _load_pkg("aethon", "aethon.py")
radius_policy = _load_pkg("radius_policy", "radius-policy.py")

for fn in (
    aethon.pairing,
    aethon.clients_observation,
    aethon.topology_observation,
    aethon.ssid_assignments,
    radius_policy.authorization,
):
    atheris.instrument_func(fn)


def TestOneInput(data):
    try:
        obj = json.loads(data, object_pairs_hook=aethon.unique_object)
    except (ValueError, UnicodeDecodeError, RecursionError):
        return

    try:
        paired = aethon.pairing(obj)
        assert len(paired["pin"]) == 64 and len(paired["token"]) == 64
        assert 1 <= paired["port"] <= 65535
    except (ValueError, TypeError):
        # Expected for fuzzed invalid inputs.
        pass

    try:
        clients = aethon.clients_observation(obj)
        assert clients["api"] == 1
        assert all(c["vlan"] is None for c in clients["clients"])
    except (ValueError, TypeError):
        # Expected for fuzzed invalid inputs.
        pass

    try:
        topo = aethon.topology_observation(obj)
        assert all(1 <= v["vlan"] <= 4094 for v in topo["vlans"])
        if isinstance(obj, dict) and isinstance(obj.get("ssidSlots"), list):
            rows = aethon.ssid_assignments(
                {"topology": topo, "ssidSlots": [s for s in obj["ssidSlots"] if isinstance(s, dict)][:16]},
                [],
                [],
            )
            assert all(r["status"] in ("unconfigured", "unknown", "topology-match", "drift") for r in rows)
            if not topo["complete"]:
                assert all(r["observedVlan"] is None for r in rows)
    except (ValueError, TypeError):
        # Expected for fuzzed invalid inputs.
        pass

    if isinstance(obj, dict):
        try:
            write = aethon.write_capabilities(obj)
            assert all(g["vlan"] != write["managementVlan"] for g in write["grants"])
            assert write["writeSupported"] or not (write["grants"] or write["renameSlots"])
        except (ValueError, TypeError):
            # Expected for fuzzed invalid inputs.
            pass
        try:
            state = aethon.assignments_observation(obj)
            assert all(a["state"] in ("active", "drift", "error") for a in state["assignments"])
        except (ValueError, TypeError):
            # Expected for fuzzed invalid inputs.
            pass
        try:
            assert 1 <= len(aethon.ssid_name(obj.get("ssid")).encode()) <= 32
        except (ValueError, TypeError):
            # Expected for fuzzed invalid inputs.
            pass

    if isinstance(obj, dict):
        networks = obj.get("networks")
        devices = obj.get("devices")
        grants = obj.get("grants")
        qualified = obj.get("qualified")
        if (
            isinstance(networks, list)
            and isinstance(devices, list)
            and isinstance(grants, dict)
            and isinstance(qualified, list)
        ):
            try:
                auth = radius_policy.authorization(networks, devices, grants, qualified)
                for vlan in auth.values():
                    assert vlan in qualified
                    assert 1 <= vlan <= 4094
            except (ValueError, TypeError, KeyError, AttributeError):
                # Expected for fuzzed invalid authorization inputs.
                pass


if __name__ == "__main__":
    atheris.Setup(sys.argv, TestOneInput)
    atheris.Fuzz()
