"""Experimental Asuswrt phase-1 discovery and planning; no remote writes.

This module deliberately has no apply implementation until the firmware's
commit/restart and bridge isolation behaviour have been verified on hardware.
"""
import argparse
import base64
import hashlib
import ipaddress
import json
import re
import subprocess
from pathlib import Path

SLOTS = ("wl0", "wl1", *(f"wl{b}.{n}" for b in range(2) for n in range(1, 4)))
FIELDS = ("ssid", "bss_enabled", "closed", "auth_mode_x", "crypto", "lanaccess", "ap_isolate")
IDENTITY = ("productid", "firmver", "buildno", "extendno", "sw_mode", "lan_proto",
            "jffs2_on", "jffs2_scripts", "wl_ifnames", "lan_ifnames")
KEYS = (*IDENTITY, *(f"{slot}_{field}" for slot in SLOTS for field in FIELDS))
FINGERPRINT = re.compile(r"SHA256:[A-Za-z0-9+/]{43}\Z")
USER = re.compile(r"[A-Za-z_][A-Za-z0-9_.-]{0,31}\Z")
IFACE = re.compile(r"[A-Za-z0-9_.-]{1,15}\Z")
HOST_TYPES = {"ssh-ed25519": "ssh-ed25519", "ssh-rsa": "rsa-sha2-512,rsa-sha2-256",
              "ecdsa-sha2-nistp256": "ecdsa-sha2-nistp256"}


def discovery_script():
    # Hex encoding prevents newlines or '=' in an SSID from forging records.
    lines = ["set -eu", "LC_ALL=C; export LC_ALL",
             "emit() { printf '%s=' \"$1\"; printf '%s' \"$2\" | od -An -v -tx1 | tr -d ' \\n'; printf '\\n'; }"]
    lines += [f'emit {key} "$(nvram get {key})"' for key in KEYS]
    lines += ['emit merlin "$(if [ -f /usr/sbin/helper.sh ]; then echo 1; else echo 0; fi)"',
              'emit yazfi "$(if [ -e /jffs/scripts/YazFi ]; then echo 1; else echo 0; fi)"',
              'emit hooks "$(for f in services-start service-event-end firewall-start; do [ ! -e /jffs/scripts/$f ] || echo $f; done)"',
              'emit bridges "$(brctl show)"',
              'emit links "$(ip -br link 2>/dev/null || ip link show)"',
              'emit tools "$(for t in brctl vconfig vlanctl ethswctl setsid nohup; do command -v "$t" || :; done)"']
    return "\n".join(lines) + "\n"


def parse_discovery(raw):
    allowed = set(KEYS) | {"merlin", "yazfi", "hooks", "bridges", "links", "tools"}
    if len(raw) > 100_000:
        raise ValueError("Discovery output too large")
    result = {}
    for line in raw.splitlines():
        key, sep, value = line.partition("=")
        if not sep or key not in allowed or key in result or not re.fullmatch(r"(?:[0-9a-f]{2})*", value):
            raise ValueError("Invalid discovery record")
        result[key] = bytes.fromhex(value).decode("utf-8", errors="strict")
    if set(result) != allowed:
        raise ValueError("Incomplete discovery")
    return result


def endpoint(device):
    ssh = device["ssh"]
    host = ipaddress.ip_address(ssh["host"])
    if not (host.is_private and not (host.is_unspecified or host.is_multicast or host.is_loopback or host.is_link_local)):
        raise ValueError("Use a management LAN address")
    user, port = ssh["user"], ssh["port"]
    if not isinstance(user, str) or not USER.fullmatch(user):
        raise ValueError("Invalid SSH user")
    if type(port) is not int or not 1 <= port <= 65535:
        raise ValueError("Invalid SSH port")
    return str(host), user, port


def pinned_command(device, known_hosts, identity):
    host, user, port = endpoint(device)
    fingerprint = device.get("hostKey", "")
    if not FINGERPRINT.fullmatch(fingerprint):
        raise ValueError("A confirmed SHA256 host fingerprint is required")
    # A dedicated file containing exactly the confirmed host key, never a
    # shared SSH config or trust-on-first-use entry.
    fields = Path(known_hosts).read_text().split()
    expected_host = host if port == 22 else f"[{host}]:{port}"
    if len(fields) != 3 or fields[0] != expected_host or fields[1] not in HOST_TYPES:
        raise ValueError("Invalid dedicated known_hosts entry")
    digest = base64.b64encode(hashlib.sha256(base64.b64decode(fields[2], validate=True)).digest()).decode().rstrip("=")
    if fingerprint != "SHA256:" + digest:
        raise ValueError("Host key changed or pin does not match")
    return ["ssh", "-F", "/dev/null", "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes",
            "-o", "IdentityAgent=none", "-o", "PasswordAuthentication=no",
            "-o", "KbdInteractiveAuthentication=no", "-o", "StrictHostKeyChecking=yes",
            "-o", "GlobalKnownHostsFile=/dev/null", "-o", f"UserKnownHostsFile={known_hosts}",
            "-o", f"HostKeyAlgorithms={HOST_TYPES[fields[1]]}", "-o", "UpdateHostKeys=no",
            "-o", "ClearAllForwardings=yes", "-o", "ForwardAgent=no", "-o", "PermitLocalCommand=no",
            "-o", "ConnectTimeout=5", "-i", str(identity), "-p", str(port), f"{user}@{host}", "sh -s"]


def read(device, known_hosts, identity):
    output = subprocess.run(pinned_command(device, known_hosts, identity),
                            input=discovery_script(), text=True, capture_output=True, timeout=20)
    if output.returncode:
        raise ValueError("Pinned SSH discovery failed; check connectivity and host key")
    return parse_discovery(output.stdout)


def plan(device, observed, previous=None):
    """Pure plan, never a command. Cross-network assignments remain manual."""
    if not isinstance(device, dict) or set(device) - {"id", "kind", "driver", "label", "ssh", "hostKey", "uplink", "ports", "ssids", "manage", "notes", "mac"}:
        raise ValueError("Unknown device fields; credentials must not be included")
    if device.get("kind", "ap") != "ap" or device.get("driver", "asuswrt") != "asuswrt":
        raise ValueError("Expected an Asuswrt AP device")
    if observed.get("sw_mode") != "3":
        raise ValueError("Device is not in AP mode")
    if observed.get("firmver") != "3.0.0.4" or not observed.get("buildno", "").startswith("388"):
        raise ValueError("Only the 388 firmware family is supported by this draft")
    if device.get("manage", "paused") not in ("managed", "paused", "released"):
        raise ValueError("Invalid management mode")
    if device.get("uplink", {}).get("mode", "ports") not in ("ports", "tagged"):
        raise ValueError("Invalid uplink mode")
    radios = observed.get("wl_ifnames", "").split()
    if not 1 <= len(radios) <= 2 or len(set(radios)) != len(radios) or not all(IFACE.fullmatch(name) for name in radios):
        raise ValueError("Unsupported or ambiguous radio layout")
    main = tuple(f"wl{i}" for i in range(len(radios)))
    changes, manual, seen = [], [], set()
    for port in device.get("ports", []):
        if not isinstance(port, dict) or set(port) - {"port", "network", "uplink", "mode", "networks", "note", "label"}:
            raise ValueError("Unknown port fields")
        if not isinstance(port.get("port"), str) or not IFACE.fullmatch(port["port"]):
            raise ValueError("Invalid port name")
        manual.append(f"Port {port['port']} → {port.get('network', 'configured networks')} (manual; bridge writes disabled)")
    for ss in device.get("ssids", []):
        if set(ss) - {"slot", "ssid", "network", "hidden"}:
            raise ValueError("Unknown SSID fields; passwords do not belong in plans")
        slot, name = ss["slot"], ss["ssid"]
        if slot != "main" and (slot not in SLOTS or "." not in slot or slot.split(".")[0] not in main):
            raise ValueError("Unknown guest slot")
        if slot in seen or not main:
            raise ValueError("Duplicate slot or no detected radios")
        seen.add(slot)
        if not isinstance(name, str) or not 1 <= len(name.encode()) <= 32 or any(ord(c) < 32 or ord(c) == 127 for c in name):
            raise ValueError("SSID must be 1–32 UTF-8 bytes without control characters")
        if "hidden" in ss and type(ss["hidden"]) is not bool:
            raise ValueError("hidden must be boolean")
        manual.append(f"SSID {name} → {ss['network']} (network assignment must be verified manually)")
        if device.get("manage", "paused") != "managed":
            continue
        if slot != "main" and (observed.get("yazfi") != "0" or observed.get("hooks")):
            manual.append(f"{slot}: possible guest script conflict; no changes proposed")
            continue
        for radio in (main if slot == "main" else (slot,)):
            targets = {f"{radio}_ssid": name}
            if "." in radio:
                targets[f"{radio}_bss_enabled"] = "1"
            if "hidden" in ss:
                targets[f"{radio}_closed"] = str(int(ss["hidden"]))
            for key, target in targets.items():
                if key not in observed:
                    raise ValueError("Incomplete slot discovery")
                before = observed[key]
                if before != target:
                    drift = previous is not None and key in previous and previous[key] != before
                    changes.append({"what": slot, "key": key, "from": before, "to": target,
                                    "drift": drift, "requiresVerification": key.endswith("_closed")})
    return {"experimental": True, "applySupported": False, "changes": changes, "checklist": manual,
            "model": observed.get("productid"), "merlin": observed.get("merlin") == "1",
            "warning": "Preview only. No AP writes until hardware rollback and network isolation are verified."}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("device", type=Path, help="Device JSON (no passwords)")
    parser.add_argument("observed", type=Path, nargs="?", help="Captured discovery JSON")
    parser.add_argument("--read-only", action="store_true", help="Explicitly perform pinned SSH discovery instead of planning")
    parser.add_argument("--known-hosts", type=Path)
    parser.add_argument("--identity", type=Path)
    parser.add_argument("--previous", type=Path, help="Previously applied owned NVRAM values")
    args = parser.parse_args()
    try:
        load = lambda path: json.loads(path.read_text())
        if args.read_only:
            if not (args.known_hosts and args.identity) or args.observed or args.previous:
                parser.error("--read-only requires --known-hosts and --identity, without an observation or previous state")
            result = read(load(args.device), args.known_hosts, args.identity)
        else:
            if not args.observed or args.identity or args.known_hosts:
                parser.error("Offline preview requires captured discovery JSON")
            result = plan(load(args.device), load(args.observed), load(args.previous) if args.previous else None)
        print(json.dumps(result, indent=2))
    except (ValueError, KeyError, TypeError, OSError, subprocess.TimeoutExpired) as exc:
        parser.error(str(exc))


if __name__ == "__main__":
    main()
