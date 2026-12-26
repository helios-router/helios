"""Pinned Aethon v1 controller transport, owner-granted writes and private pairing storage."""
import hashlib
import hmac
import http.client
import ipaddress
import json
import os
import re
import socket
import ssl
import tempfile

MAX_RESPONSE = 128 * 1024


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate JSON field")
        result[key] = value
    return result


def pairing(data):
    if not isinstance(data, dict) or set(data) != {"address", "port", "pin", "token"}:
        raise ValueError("expected address, port, certificate SHA-256 pin and token")
    if not isinstance(data["address"], str):
        raise ValueError("AP address must be text")
    address = ipaddress.IPv4Address(data["address"])
    if address.is_loopback or address.is_multicast or address.is_unspecified or address.is_link_local:
        raise ValueError("invalid AP management address")
    if type(data["port"]) is not int or not 1 <= data["port"] <= 65535:
        raise ValueError("invalid AP port")
    for key in ("pin", "token"):
        if not isinstance(data[key], str) or not re.fullmatch("[a-f0-9]{64}", data[key]):
            raise ValueError(f"{key} must be 64 lowercase hexadecimal characters")
    return dict(data, address=str(address))


# Aethon release used by the AP setup command. Update the version and all hashes
# together, from the release's SHA256SUMS after `gh attestation verify` passes.
RELEASE = "v0.1.0-alpha.2"
RELEASE_ASSETS = {
    "aarch64-unknown-linux-musl": "a29e02a593be04f9ace9e1c068ba6c80ba161a200ae70b90fd8a81da7835ebc3",
    "armv7-unknown-linux-musleabihf": "b6ed4670f83d288d77d7360824a044a134ca3597ccae939edb9ae905c0a70bad",
    "armv7-unknown-linux-musleabi": "5f1a4fba064ed33541ecee3b29680d9f2ebcec9eb58bc3d8806aefb1c7c3b82f",
    "x86_64-unknown-linux-musl": "0389040df4e1aab12b20ace5646f5ebd451d1f162233669e78483930b1ca4ffc",
}
SETUP_DIRECTORY = "/jffs/aethon"
DEFAULT_PORT = 9443  # Asuswrt serves its own HTTPS page on 8443


def setup_request(data):
    """Validates the Set up dialog: where the AP listens and which binary it runs."""
    if not isinstance(data, dict) or set(data) != {"address", "port", "arch"}:
        raise ValueError("expected address, port and CPU type")
    checked = pairing({"address": data["address"], "port": data["port"], "pin": "0" * 64, "token": "0" * 64})
    if data["arch"] not in RELEASE_ASSETS:
        raise ValueError("unsupported CPU type")
    return {"address": checked["address"], "port": checked["port"], "arch": data["arch"]}


def setup_command(request, verifier, controller):
    """One shell line for the AP: fetch the pinned binary, verify it, run `aethon setup`.

    Every interpolated value is validated here (fixed URL and hash, hex verifier,
    IPv4 addresses, integer port), so the single-quoted script needs no escaping.
    """
    if not re.fullmatch("[a-f0-9]{64}", verifier):
        raise ValueError("invalid token verifier")
    request = setup_request(request)
    controller = str(ipaddress.IPv4Address(controller))
    arch = request["arch"]
    url = f"https://github.com/helios-router/aethon/releases/download/{RELEASE}/aethon-{arch}"
    script = "; ".join([
        "set -eu", "umask 077", "f=/tmp/aethon.$$", 'trap "rm -f $f" 0', f"u={url}",
        'curl -fsSL "$u" -o "$f" || wget -q -O "$f" "$u"',
        f'printf "%s  %s\\n" {RELEASE_ASSETS[arch]} "$f" | sha256sum -c - >/dev/null',
        'chmod 700 "$f"',
        "nvram set jffs2_scripts=1", "nvram commit",
        f'"$f" setup --verifier {verifier} --replace --start --boot {SETUP_DIRECTORY} '
        f'{controller} {request["address"]}:{request["port"]}',
    ])
    return f"sh -c '{script}'"


READ_ENDPOINTS = ("capabilities", "inventory", "clients", "assignments")
READ_TIMEOUT = 4
# Stage and rename take the BSS down and restart it on the AP; Aethon asks for >= 30 s.
WRITE_TIMEOUT = 35
MAX_REQUEST = 1024
TRANSACTION_RE = re.compile(r"aethon-[0-9a-f]{32}")


class APError(ValueError):
    """The agent answered with an HTTP error and, usually, its own reason."""

    def __init__(self, status, reason=""):
        self.status, self.reason = status, reason
        super().__init__(f"AP returned HTTP {status}" + (f": {reason}" if reason else ""))


def _reason(body):
    """The agent's {"error": "..."} text, reduced to one short printable line."""
    try:
        text = json.loads(body).get("error")
    except (ValueError, AttributeError):
        return ""
    if not isinstance(text, str):
        return ""
    return "".join(c for c in text if c.isprintable())[:200]


def request(config, method, path, body=None, timeout=READ_TIMEOUT):
    """One pinned request. Callers pass fixed paths; bodies are compact JSON."""
    if method not in ("GET", "POST") or not re.fullmatch(r"/v1/[a-z/]+(?:/aethon-[0-9a-f]{32}(?:/[a-z]+)?)?", path) or ".." in path:
        raise ValueError("invalid Aethon request")
    payload = None
    if method == "POST":
        payload = json.dumps({} if body is None else body, separators=(",", ":"), ensure_ascii=False).encode()
        if len(payload) > MAX_REQUEST:
            raise ValueError("request body exceeds Aethon's limit")
    # Exact leaf pin, independently obtained by the owner. No CA fallback,
    # hostname lookup, proxy, redirect or token transmission before verification.
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    with socket.create_connection((config["address"], config["port"]), timeout=READ_TIMEOUT) as raw:
        with context.wrap_socket(raw, server_hostname=config["address"]) as tls:
            pin = hashlib.sha256(tls.getpeercert(binary_form=True)).hexdigest()
            if not hmac.compare_digest(pin, config["pin"]):
                raise ValueError("AP certificate pin mismatch")
            tls.settimeout(timeout)
            conn = http.client.HTTPConnection(config["address"], config["port"], timeout=timeout)
            conn.sock = tls
            try:
                headers = {"Authorization": "Bearer " + config["token"], "Accept": "application/json", "Connection": "close"}
                if payload is not None:
                    headers.update({"Content-Type": "application/json", "Content-Length": str(len(payload))})
                conn.request(method, path, body=payload, headers=headers)
                response = conn.getresponse()
                data = response.read(MAX_RESPONSE + 1)
                if len(data) > MAX_RESPONSE:
                    raise ValueError("AP response exceeds limit")
                if response.status != 200:
                    raise APError(response.status, _reason(data))
                result = json.loads(data, object_pairs_hook=unique_object)
                if not isinstance(result, dict):
                    raise ValueError("invalid Aethon API response")
                return result
            finally:
                conn.close()


def get(config, endpoint):
    if endpoint not in READ_ENDPOINTS:
        raise ValueError("only read-only v1 endpoints are implemented")
    result = request(config, "GET", "/v1/" + endpoint)
    if type(result.get("api")) is not int or result["api"] != 1:
        raise ValueError("invalid Aethon API response")
    return result


def records(value, key, limit, required=True):
    if not isinstance(value, dict):
        raise ValueError("invalid observation")
    items = value.get(key, [] if not required else None)
    if not isinstance(items, list) or len(items) > limit or any(not isinstance(x, dict) for x in items):
        raise ValueError("invalid " + key + " observation")
    return items


def interface_name(value):
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z0-9_.:-]{1,15}", value):
        raise ValueError("invalid interface observation")
    return value


def optional_bool(value):
    if value is not None and type(value) is not bool:
        raise ValueError("invalid boolean observation")
    return value


def clients_observation(value):
    if not isinstance(value, dict) or type(value.get("api")) is not int or value["api"] != 1 or type(value.get("complete")) is not bool:
        raise ValueError("invalid client observation")
    interfaces = []
    names = set()
    for item in records(value, "interfaces", 64):
        name = interface_name(item.get("interface"))
        available = optional_bool(item.get("associationAvailable"))
        if name in names or available is None:
            raise ValueError("invalid association interface")
        names.add(name)
        interfaces.append({"interface": name, "associationAvailable": available, "apIsolate": optional_bool(item.get("apIsolate"))})
    available_names = {i["interface"] for i in interfaces if i["associationAvailable"]}
    clients = []
    seen = set()
    for item in records(value, "clients", 1024):
        mac, name = item.get("mac"), interface_name(item.get("interface"))
        if not isinstance(mac, str) or not re.fullmatch(r"[0-9a-f]{2}(?::[0-9a-f]{2}){5}", mac) or name not in available_names:
            raise ValueError("invalid client association")
        if (mac, name) not in seen:
            # Current agent cannot verify station VLANs. Never use a reported
            # VLAN from this interface as authorization or verified forwarding.
            clients.append({"mac": mac, "interface": name, "vlan": None})
            seen.add((mac, name))
    return {"api": 1, "complete": value["complete"] and bool(names) and names == available_names,
            "interfaces": interfaces, "clients": clients}


def topology_observation(value):
    if not isinstance(value, dict) or type(value.get("complete")) is not bool:
        raise ValueError("invalid topology observation")
    complete = value["complete"]
    links, bridges, vlans = [], [], []
    for item in records(value, "links", 256, complete):
        links.append({"name": interface_name(item.get("name")),
                      "master": interface_name(item["master"]) if item.get("master") is not None else None,
                      "carrier": optional_bool(item.get("carrier"))})
    for item in records(value, "bridges", 64, complete):
        members = item.get("members")
        if not isinstance(members, list) or len(members) > 256:
            raise ValueError("invalid bridge members")
        bridges.append({"name": interface_name(item.get("name")), "members": [interface_name(n) for n in members]})
    for item in records(value, "vlans", 256, complete):
        vlan = item.get("vlan")
        if type(vlan) is not int or not 1 <= vlan <= 4094:
            raise ValueError("invalid observed VLAN")
        vlans.append({"name": interface_name(item.get("name")), "vlan": vlan, "parent": interface_name(item.get("parent"))})
    return {"complete": complete, "links": links, "bridges": bridges, "vlans": vlans}


def survey(config):
    cap = get(config, "capabilities")
    methods = cap.get("assignmentMethods", [])
    if not isinstance(methods, list) or any(not isinstance(x, str) for x in methods):
        raise ValueError("invalid assignment capabilities")
    write = write_capabilities(cap)
    discovery = optional_bool(cap.get("clientDiscovery"))
    inventory = get(config, "inventory")
    wireless = inventory.get("wirelessClients")
    if discovery and wireless is None:
        wireless = get(config, "clients")
    wireless = clients_observation(wireless) if wireless is not None else None
    topology = topology_observation(inventory["topology"]) if "topology" in inventory else None
    for key in ("radios", "lanMembers"):
        value = inventory.get(key, [])
        if not isinstance(value, list) or len(value) > 64 or any(not isinstance(x, str) for x in value):
            raise ValueError("invalid interface inventory")
    # Do not return arbitrary agent fields (including anything resembling secrets).
    def string(value):
        return value[:256] if isinstance(value, str) else None
    slots = inventory.get("ssidSlots", [])
    if not isinstance(slots, list) or len(slots) > 64 or any(not isinstance(x, dict) for x in slots):
        raise ValueError("invalid SSID inventory")
    # Grants and pending changes as the AP itself records them; read-only agents have none.
    state = assignments_observation(get(config, "assignments")) if write["writeSupported"] else None
    return {
        "status": "writable" if write["writeSupported"] else "read-only", **write, "state": state,
        "advertisedWriteSupported": cap.get("writeSupported", False),
        "clientDiscovery": bool(discovery),
        "advertisedMethods": [x for x in methods if x in ("ssid", "station", "port")],
        "inventory": {"wirelessClients": wireless, "topology": topology, **{k: string(inventory.get(k)) for k in ("model", "revision", "firmwareBuild")},
                      "radios": [string(x) for x in inventory.get("radios", [])[:64]],
                      "lanMembers": [string(x) for x in inventory.get("lanMembers", [])[:64]],
                      "ssidSlots": [{**{k: string(x.get(k)) for k in ("slot", "interface", "ssid", "authentication")},
                                     "enabled": x.get("enabled") if type(x.get("enabled")) is bool else None}
                                    for x in slots]},
    }


# ------------------------------------------------------------ owner-granted writes
# Contract: Aethon docs/management-api.md "Guest SSID assignments (alpha)". The
# owner grants exact slot→VLAN pairs and renamable slots on the AP; HTTP can
# never widen them, use the management VLAN or return a guest to the main LAN.
SECONDS_MIN, SECONDS_MAX, SECONDS_DEFAULT = 30, 300, 120
VERIFY_MARGIN = 5   # seconds left at which an unverified change is rolled back
LEASE_SKEW = 5      # a lease must have been granted or renewed after the stage


def vlan_id(value):
    if type(value) is not int or not 1 <= value <= 4094:
        raise ValueError("invalid VLAN")
    return value


def slot_name(value):
    try:
        return interface_name(value)
    except ValueError:
        raise ValueError("invalid SSID slot") from None


def transaction_id(value):
    if not isinstance(value, str) or not TRANSACTION_RE.fullmatch(value):
        raise ValueError("invalid transaction ID")
    return value


# Characters Aethon refuses in an SSID (src/assign.rs valid_ssid), as inclusive codepoint
# ranges. An explicit table, not str.isprintable(), so both sides accept identical names:
# controls, invisible and direction-changing characters, special spaces, private use,
# variation selectors other than U+FE0F (the emoji selector), plane 14 tags and planes 15-16.
SSID_REFUSED = (
    (0x0000, 0x001F), (0x007F, 0x009F), (0x00A0, 0x00A0), (0x00AD, 0x00AD),
    (0x034F, 0x034F), (0x061C, 0x061C), (0x115F, 0x1160), (0x1680, 0x1680),
    (0x17B4, 0x17B5), (0x180B, 0x180F), (0x2000, 0x200F), (0x2028, 0x202F),
    (0x205F, 0x206F), (0x3000, 0x3000), (0x3164, 0x3164), (0xE000, 0xF8FF),
    (0xFE00, 0xFE0E), (0xFEFF, 0xFEFF), (0xFFA0, 0xFFA0), (0xFFF0, 0xFFFB),
    (0x1BCA0, 0x1BCA3), (0x1D173, 0x1D17A), (0xE0000, 0xE0FFF), (0xF0000, 0x10FFFF),
)
SSID_HIDDEN_ERROR = ("Wi-Fi names must be visible text: no invisible, direction-changing "
                     "or special spaces, and no space at either end")


def ssid_refused(char):
    """Whether Aethon refuses this character anywhere in an SSID."""
    code = ord(char)
    return any(lo <= code <= hi for lo, hi in SSID_REFUSED)


def ssid_name(value):
    """What Aethon accepts for an SSID: 1-32 bytes of UTF-8 of visible text with no space at either end."""
    if not isinstance(value, str):
        raise ValueError("the Wi-Fi name must be text")
    try:
        size = len(value.encode("utf-8"))
    except UnicodeEncodeError:
        raise ValueError("the Wi-Fi name is not valid UTF-8") from None
    if not 1 <= size <= 32:
        raise ValueError("the Wi-Fi name must be 1 to 32 bytes")
    if value[0] == " " or value[-1] == " " or any(ssid_refused(c) for c in value):
        raise ValueError(SSID_HIDDEN_ERROR)
    return value


def _strings(value, limit, check):
    if value is None:
        return []
    if not isinstance(value, list) or len(value) > limit:
        raise ValueError("invalid capability list")
    return [check(x) for x in value]


def _grants(value):
    if value is None:
        return []
    if not isinstance(value, list) or len(value) > 64:
        raise ValueError("invalid grants")
    result = []
    for g in value:
        if not isinstance(g, dict) or set(g) - {"slot", "vlan"}:
            raise ValueError("invalid grant")
        pair = {"slot": slot_name(g.get("slot")), "vlan": vlan_id(g.get("vlan"))}
        if pair not in result:
            result.append(pair)
    return result


def write_capabilities(cap):
    """What an agent lets HeliOS change. Fields older agents lack mean read-only."""
    for key in ("writeSupported", "sharedVlans"):
        if key in cap and type(cap[key]) is not bool:
            raise ValueError("invalid write capability")
    supported = cap.get("writeSupported") is True
    methods = _strings(cap.get("assignmentMethods"), 16, lambda x: x if isinstance(x, str) else None)
    permissions = _strings(cap.get("permissions"), 64, lambda x: x if isinstance(x, str) else None)
    management = cap.get("managementVlan")
    management = vlan_id(management) if management is not None else None
    grants = [g for g in _grants(cap.get("grants")) if g["vlan"] != management]
    rename = _strings(cap.get("ssidRename"), 64, slot_name)
    # Assignments need the AP's own protected VLAN to compare against.
    assigns = supported and "ssid" in methods and management is not None
    return {
        "writeSupported": supported,
        "managementVlan": management if supported else None,
        "grants": grants if assigns else [],
        # Aethon 0.1.0-alpha.5+: several guest slots may share one VLAN. Older agents give each VLAN one slot.
        "sharedVlans": assigns and cap.get("sharedVlans") is True,
        "renameSlots": sorted(set(rename)) if supported and "ssid:rename" in permissions else [],
    }


def assignments_observation(value):
    """GET /v1/assignments, reduced to validated fields."""
    if not isinstance(value, dict):
        raise ValueError("invalid assignments")
    management = value.get("managementVlan")
    rows = []
    for a in records(value, "assignments", 64, False):
        state = a.get("state")
        if state not in ("active", "drift", "error"):
            raise ValueError("invalid assignment state")
        error = a.get("error")
        rows.append({"slot": slot_name(a.get("slot")), "vlan": vlan_id(a.get("vlan")), "state": state,
                     "error": "".join(c for c in error if c.isprintable())[:200] if isinstance(error, str) else None})
    pending = value.get("pending") or {"pending": False}
    if not isinstance(pending, dict) or type(pending.get("pending")) is not bool:
        raise ValueError("invalid pending change")
    marker = pending.get("marker")
    remaining = pending.get("remainingSeconds")
    return {"grants": _grants(value.get("grants")),
            "managementVlan": vlan_id(management) if management is not None else None,
            "assignments": rows,
            "pending": {"pending": pending["pending"],
                        "transaction": marker if isinstance(marker, str) and TRANSACTION_RE.fullmatch(marker) else None,
                        "phase": pending["phase"][:64] if isinstance(pending.get("phase"), str) else None,
                        "remainingSeconds": remaining if type(remaining) is int and remaining >= 0 else None}}


def plan(config, slot, vlan):
    """Preview a guest move. Nothing changes on the AP."""
    body = {"slot": slot_name(slot), "vlan": vlan_id(vlan)}
    result = request(config, "POST", "/v1/assignments/plan", body, WRITE_TIMEOUT)
    conflicts = result.get("conflicts", [])
    clients = result.get("associatedClients")
    if (not isinstance(conflicts, list) or any(not isinstance(c, str) for c in conflicts)
            or (clients is not None and (type(clients) is not int or clients < 0))):
        raise ValueError("invalid plan from the AP")
    operations = result.get("operations", [])
    rollback_ops = result.get("rollback", [])
    joins = result.get("joinsExistingVlan", False)
    if not isinstance(operations, list) or not isinstance(rollback_ops, list) or type(joins) is not bool:
        raise ValueError("invalid plan from the AP")
    return {"slot": body["slot"], "vlan": body["vlan"], "operations": len(operations), "rollbackOperations": len(rollback_ops),
            "associatedClients": clients, "apIsolate": optional_bool(result.get("apIsolate")),
            "conflicts": ["".join(c for c in x if c.isprintable())[:200] for x in conflicts[:16]],
            "expectedDisconnect": result.get("expectedDisconnect") is not False,
            # The slot joins the bridge of a VLAN another slot already carries: only this slot moves.
            "joinsExistingVlan": joins}


def stage(config, slot, vlan, seconds):
    if type(seconds) is not int or not SECONDS_MIN <= seconds <= SECONDS_MAX:
        raise ValueError(f"the confirm window must be {SECONDS_MIN} to {SECONDS_MAX} seconds")
    body = {"slot": slot_name(slot), "vlan": vlan_id(vlan), "seconds": seconds}
    result = request(config, "POST", "/v1/assignments/stage", body, WRITE_TIMEOUT)
    window = result.get("confirmWithinSeconds")
    if result.get("slot") != body["slot"] or result.get("vlan") != body["vlan"] or type(window) is not int or not 0 < window <= SECONDS_MAX:
        raise ValueError("the AP staged something other than what was asked")
    return {"transaction": transaction_id(result.get("transaction")), "slot": body["slot"], "vlan": body["vlan"],
            "uplink": interface_name(result["uplink"]) if result.get("uplink") is not None else None,
            "confirmWithinSeconds": window}


def transaction(config, tid):
    """The AP's view of a staged change; None once it was rolled back (or never existed)."""
    try:
        result = request(config, "GET", f"/v1/transactions/{transaction_id(tid)}")
    except APError as e:
        if e.status == 404:
            return None
        raise
    if type(result.get("pending")) is not bool:
        raise ValueError("invalid transaction status")
    remaining = result.get("remainingSeconds")
    return {"pending": result["pending"], "phase": result["phase"][:64] if isinstance(result.get("phase"), str) else None,
            "remainingSeconds": remaining if type(remaining) is int and remaining >= 0 else None,
            "watchdogRunning": optional_bool(result.get("watchdogRunning"))}


def confirm(config, tid):
    result = request(config, "POST", f"/v1/transactions/{transaction_id(tid)}/confirm", {}, WRITE_TIMEOUT)
    if result.get("confirmed") is not True:
        raise ValueError("the AP did not confirm the change")
    return True


def rollback(config, tid):
    """Restore the slot now. An unknown transaction was already rolled back by the watchdog."""
    try:
        result = request(config, "POST", f"/v1/transactions/{transaction_id(tid)}/rollback", {}, WRITE_TIMEOUT)
    except APError as e:
        if e.status == 404:
            return True
        raise
    if result.get("rolledBack") is not True:
        raise ValueError("the AP did not roll the change back")
    return True


def rename_ssid(config, slot, ssid):
    """Rename an owner-allowed slot. Every radio on the AP restarts."""
    body = {"slot": slot_name(slot), "ssid": ssid_name(ssid)}
    result = request(config, "POST", "/v1/ssids/rename", body, WRITE_TIMEOUT)
    if result.get("slot") != body["slot"] or result.get("ssid") != body["ssid"]:
        raise ValueError("the AP renamed something other than what was asked")
    return {**body, "restartingWireless": result.get("restartingWireless") is not False}


def network_choices(slot, grants, networks, management):
    """HeliOS networks a slot may move to: granted on the AP, and a network HeliOS serves."""
    by_vlan = {n["vlan"]: n for n in networks if type(n.get("vlan")) is int and n.get("prefix")}
    granted = [g["vlan"] for g in grants if g["slot"] == slot and g["vlan"] != management]
    return ([{"network": by_vlan[v]["name"], "label": by_vlan[v].get("label") or by_vlan[v]["name"], "vlan": v}
             for v in granted if v in by_vlan],
            [v for v in granted if v not in by_vlan])


def write_slots(survey, networks):
    """Per SSID slot: its assignment on the AP, where it may move and whether it may be renamed."""
    state = survey.get("state") or {}
    management = survey.get("managementVlan")
    grants = survey.get("grants") or []
    assigned = {a["slot"]: a for a in state.get("assignments") or []}
    shared = survey.get("sharedVlans") is True
    ssids = {s.get("slot"): s.get("ssid") for s in (survey.get("inventory") or {}).get("ssidSlots") or []}
    by_vlan = {n["vlan"]: n for n in networks if type(n.get("vlan")) is int}
    rows = []
    for slot in (survey.get("inventory") or {}).get("ssidSlots") or []:
        name = slot.get("slot")
        if not name:
            continue
        current = assigned.get(name)
        choices, unmatched = network_choices(name, grants, networks, management)
        for c in choices:
            c["sharedWith"] = [{"slot": a["slot"], "ssid": ssids.get(a["slot"])}
                               for a in sorted(assigned.values(), key=lambda a: a["slot"])
                               if a["vlan"] == c["vlan"] and a["slot"] != name]
        rows.append({
            "slot": name, "interface": slot.get("interface"), "ssid": slot.get("ssid"), "enabled": slot.get("enabled"),
            "assignment": None if current is None else {
                **current, "network": (by_vlan.get(current["vlan"]) or {}).get("name"),
                "label": (by_vlan.get(current["vlan"]) or {}).get("label")},
            # An assigned slot moves only after `aethon unassign` on the AP. Agents
            # without sharedVlans give each VLAN to one slot.
            "choices": [] if current else [c for c in choices if shared or not c["sharedWith"]],
            "unmatchedGrants": unmatched,
            "renamable": name in (survey.get("renameSlots") or []),
        })
    return rows


def verification(clients, interface, leases, prefix, staged_at):
    """Evidence the staged slot forwards onto the target network: a station on that
    slot got or renewed a HeliOS DHCP lease on the target subnet after the stage.
    Only stations the AP lists on this slot count, so on a shared VLAN a station on
    another slot (say the other band) with a lease there proves nothing."""
    entry = next((i for i in clients["interfaces"] if i["interface"] == interface), None)
    available = bool(entry and entry["associationAvailable"])
    stations = sorted({c["mac"] for c in clients["clients"] if c["interface"] == interface})
    subnet = ipaddress.IPv4Network(prefix + ".0/24")
    verified = []
    for lease in leases:
        try:
            address = ipaddress.IPv4Address(lease.get("ip"))
        except ValueError:
            continue
        since = lease.get("since")
        if (lease.get("mac") in stations and address in subnet and type(since) is int
                and since >= staged_at - LEASE_SKEW):
            verified.append({"mac": lease["mac"], "ip": str(address)})
    return {"available": available, "stations": len(stations), "verified": verified}


def decision(evidence, remaining, accept_no_clients=False):
    """confirm, rollback, wait, or ask the operator (no stations to verify with)."""
    if evidence["verified"]:
        return "confirm"
    if remaining <= VERIFY_MARGIN:
        return "rollback"
    if evidence["available"] and not evidence["stations"]:
        return "confirm" if accept_no_clients else "ask"
    return "wait"


def begin(config, slot, vlan, seconds):
    """Plan, refuse on conflicts, then stage. The AP's watchdog owns the deadline from here."""
    preview = plan(config, slot, vlan)
    if preview["conflicts"]:
        raise ValueError("The AP won't make this change: " + "; ".join(preview["conflicts"]))
    return preview, stage(config, slot, vlan, seconds)


def advance(config, change, leases, now, accept_no_clients=False):
    """One verification step for a staged change: confirm it, roll it back, or keep waiting.

    `change` is the controller's record: transaction, interface, prefix, stagedAt, deadline.
    """
    tid = change["transaction"]
    status = transaction(config, tid)
    if status is None:
        return {"outcome": "rolled-back", "reason": "expired"}
    if not status["pending"]:
        return {"outcome": "confirmed"}
    remaining = change["deadline"] - now
    if status["remainingSeconds"] is not None:
        remaining = min(remaining, status["remainingSeconds"])
    remaining = max(0, remaining)
    evidence = verification(clients_observation(get(config, "clients")), change["interface"], leases,
                            change["prefix"], change["stagedAt"])
    step = decision(evidence, remaining, accept_no_clients)
    if step == "confirm":
        try:
            confirm(config, tid)
        except ValueError as e:
            rollback(config, tid)
            return {"outcome": "rolled-back", "reason": "confirm-failed", "detail": str(e), "evidence": evidence}
        return {"outcome": "confirmed", "evidence": evidence}
    if step == "rollback":
        rollback(config, tid)
        return {"outcome": "rolled-back", "reason": "unverified", "evidence": evidence}
    return {"outcome": "needs-acceptance" if step == "ask" else "waiting", "remainingSeconds": remaining, "evidence": evidence}


def private_write(path, obj):
    folder = os.path.dirname(path)
    os.makedirs(folder, mode=0o700, exist_ok=True)
    if os.path.islink(folder) or os.stat(folder).st_mode & 0o077:
        raise ValueError("pairing directory must be private")
    fd, tmp = tempfile.mkstemp(dir=folder)
    try:
        with os.fdopen(fd, "w") as f:
            json.dump(obj, f)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def _private_json(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    with os.fdopen(fd) as f:
        if os.fstat(f.fileno()).st_mode & 0o077:
            raise ValueError("pairing file must be private")
        return json.load(f, object_pairs_hook=unique_object)


def private_read(path):
    return pairing(_private_json(path))


def pending_read(path):
    """A setup command's controller-held token, waiting for the AP's fingerprint."""
    data = _private_json(path)
    if not isinstance(data, dict) or set(data) != {"address", "port", "arch", "token", "created"}:
        raise ValueError("invalid pending setup")
    request = setup_request({k: data[k] for k in ("address", "port", "arch")})
    if not isinstance(data["token"], str) or not re.fullmatch("[a-f0-9]{64}", data["token"]) or type(data["created"]) is not int:
        raise ValueError("invalid pending setup")
    return {**request, "token": data["token"], "created": data["created"]}


def ssid_assignments(inventory, desired, networks):
    """Compare configured intent with conservative, current BSS topology evidence.

    Native bridges have no numeric VLAN proof. Even matching tagged topology
    is not proof of traffic isolation or persistence.
    """
    catalog = {n["name"]: n["vlan"] for n in networks}
    requested = {s["ssid"]: s["network"] for s in desired}
    top = inventory.get("topology") or {}
    rows = []
    for slot in inventory.get("ssidSlots", []):
        name, iface = slot.get("ssid"), slot.get("interface")
        network = requested.get(name)
        vlan = catalog.get(network)
        observed = bridge = parent = None
        if top.get("complete") and iface:
            links = [l for l in top["links"] if l["name"] == iface]
            bridges = [b for b in top["bridges"] if iface in b["members"]]
            if len(links) == len(bridges) == 1 and links[0]["master"] == bridges[0]["name"]:
                bridge = bridges[0]["name"]
                members = bridges[0]["members"]
                tagged = [v for v in top["vlans"] if v["name"] in members]
                # Only infer a tagged path with a single consistent VLAN link,
                # not a bridge containing arbitrary additional wired ports.
                wireless = {s.get("interface") for s in inventory.get("ssidSlots", [])}
                if len(tagged) == 1 and set(members) <= wireless | {tagged[0]["name"]}:
                    link = [l for l in top["links"] if l["name"] == tagged[0]["name"]]
                    if len(link) == 1 and link[0]["master"] == bridge and tagged[0]["parent"] not in members:
                        observed, parent = tagged[0]["vlan"], tagged[0]["parent"]
        status = ("unconfigured" if network is None else "unknown" if observed is None
                  else "topology-match" if observed == vlan else "drift")
        rows.append({**slot, "desiredNetwork": network, "desiredVlan": vlan, "observedVlan": observed,
                     "bridge": bridge, "taggedParent": parent, "status": status})
    return rows
