"""Pinned, read-only Aethon v1 controller transport and private pairing storage."""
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
        # Asuswrt-Merlin's busybox has no sha256sum; its openssl does the same job.
        'if command -v sha256sum >/dev/null; then h=$(sha256sum "$f"); '
        'elif command -v openssl >/dev/null; then h=$(openssl dgst -sha256 -r "$f"); '
        'else echo "aethon: needs sha256sum or openssl to verify the download" >&2; exit 1; fi',
        f'[ "${{h%% *}}" = {RELEASE_ASSETS[arch]} ] || '
        '{ echo "aethon: download does not match the pinned SHA-256; nothing was installed" >&2; exit 1; }',
        'chmod 700 "$f"',
        "nvram set jffs2_scripts=1", "nvram commit",
        f'"$f" setup --verifier {verifier} --replace --start --boot {SETUP_DIRECTORY} '
        f'{controller} {request["address"]}:{request["port"]}',
    ])
    return f"sh -c '{script}'"


def get(config, endpoint):
    if endpoint not in ("capabilities", "inventory", "clients"):
        raise ValueError("only read-only v1 endpoints are implemented")
    # Exact leaf pin, independently obtained by the owner. No CA fallback,
    # hostname lookup, proxy, redirect or token transmission before verification.
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    with socket.create_connection((config["address"], config["port"]), timeout=4) as raw:
        with context.wrap_socket(raw, server_hostname=config["address"]) as tls:
            pin = hashlib.sha256(tls.getpeercert(binary_form=True)).hexdigest()
            if not hmac.compare_digest(pin, config["pin"]):
                raise ValueError("AP certificate pin mismatch")
            conn = http.client.HTTPConnection(config["address"], config["port"], timeout=4)
            conn.sock = tls
            try:
                conn.request("GET", "/v1/" + endpoint, headers={"Authorization": "Bearer " + config["token"],
                             "Accept": "application/json", "Connection": "close"})
                response = conn.getresponse()
                if response.status != 200:
                    raise ValueError(f"AP returned HTTP {response.status}")
                body = response.read(MAX_RESPONSE + 1)
                if len(body) > MAX_RESPONSE:
                    raise ValueError("AP response exceeds limit")
                result = json.loads(body, object_pairs_hook=unique_object)
                if not isinstance(result, dict) or type(result.get("api")) is not int or result["api"] != 1:
                    raise ValueError("invalid Aethon API response")
                return result
            finally:
                conn.close()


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
    if "writeSupported" in cap and type(cap["writeSupported"]) is not bool:
        raise ValueError("invalid write capability")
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
    return {
        "status": "read-only", "writeSupported": False,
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
