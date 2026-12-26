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
    aethon.ssid_name,
    aethon.clients_observation,
    aethon.topology_observation,
    aethon.ssid_assignments,
    radius_policy.authorization,
):
    atheris.instrument_func(fn)


def _check_ssid(value):
    """An accepted SSID is exactly what Aethon's valid_ssid accepts; anything else is a ValueError."""
    try:
        name = aethon.ssid_name(value)
    except ValueError:
        if isinstance(value, str):
            try:
                size = len(value.encode("utf-8"))
            except UnicodeEncodeError:
                return
            assert (not 1 <= size <= 32 or value[0] == " " or value[-1] == " "
                    or any(aethon.ssid_refused(c) for c in value))
        return
    assert name == value and 1 <= len(name.encode("utf-8")) <= 32
    assert name[0] != " " and name[-1] != " "
    assert not any(aethon.ssid_refused(c) for c in name)


def TestOneInput(data):
    try:
        _check_ssid(data.decode("utf-8"))
    except UnicodeDecodeError:
        # Not UTF-8 text, so not an SSID HeliOS would send: nothing to check.
        pass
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
            assert type(write["sharedVlans"]) is bool and (not write["sharedVlans"] or write["writeSupported"])
            assert write["sharedVlans"] == (obj.get("sharedVlans") is True and write["writeSupported"]
                                            and "ssid" in (obj.get("assignmentMethods") or [])
                                            and write["managementVlan"] is not None)
        except (ValueError, TypeError):
            # Expected for fuzzed invalid inputs.
            pass
        try:
            state = aethon.assignments_observation(obj)
            assert all(a["state"] in ("active", "drift", "error") for a in state["assignments"])
        except (ValueError, TypeError):
            # Expected for fuzzed invalid inputs.
            pass
        _check_ssid(obj.get("ssid"))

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
