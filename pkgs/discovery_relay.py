#!/usr/bin/env python3
"""Discovery relay: answers apps' "where is my server?" broadcasts across HeliOS networks.

Some apps find their server by broadcasting a fixed question on a UDP port: the
Jellyfin apps (Roku among them) send "Who is JellyfinServer?" to 7359. HeliOS
keeps its networks apart, so a TV on one network never hears from a server on
another, even when a firewall rule lets the TV reach it. This relay listens only
on the networks the admin picks and answers on the server's behalf.

The apps it knows are data: the built-in catalog (pkgs/discovery-relay.json)
plus the admin's own (state.json "discoveryApps"), each with its UDP port and
exact questions, the server's TCP ports in order of preference, the server's
public info page, and a reply template. Any app with that shape (a UDP
question, a JSON info page, a JSON reply) needs only an entry.

It never widens access. It announces a server only when the firewall's own
rules (state.json "firewall", first match wins) already let the asking device
reach that server on one of the service's ports, and it builds the reply
itself from the server's info page instead of forwarding the question.

Used two ways:
  - as a service: discovery_relay.py CONFIG.json (built by modules/discovery-relay.nix
    from the applied settings), unprivileged and sandboxed;
  - as a library: helios-ctl previews the same table for Photosphere.
"""
import http.client
import ipaddress
import json
import re
import select
import socket
import ssl
import string
import sys
import time

INFO_TIMEOUT = 2.0
INFO_MAX_BYTES = 65536
INFO_TTL = 300.0        # seconds a server's name and Id are reused
INFO_FAIL_TTL = 30.0    # seconds before asking a server that didn't answer again
RETRY_BIND = 30.0       # seconds between attempts to listen on a missing interface
SERVER_ID_RE = re.compile(r"[0-9A-Za-z-]{1,64}\Z")
ID_RE = re.compile(r"[a-z][a-z0-9-]{0,31}\Z")


# ------------------------------------------------------------------ the catalog
PLACEHOLDERS = {"url", "id", "name"}
FIELD_RE = re.compile(r"[A-Za-z][A-Za-z0-9_]{0,63}\Z")
PATH_RE = re.compile(r"/[A-Za-z0-9._~/-]{0,199}\Z")


def _text(value, limit):
    return isinstance(value, str) and 0 < len(value) <= limit and value.isprintable()


def _template(value):
    """A reply value: null, or text whose {placeholders} are only url, id and name."""
    if value is None:
        return True
    if not isinstance(value, str) or len(value) > 200 or not value.isprintable():
        return False
    try:
        fields = [name for _, name, spec, conv in string.Formatter().parse(value) if name is not None]
    except ValueError:
        return False
    return all(name in PLACEHOLDERS for name in fields)


def catalog_problem(s, reserved=()):
    """Why a catalog entry (built-in or custom) can't be served, or None."""
    if not isinstance(s, dict):
        return "an app must be an object"
    if not (isinstance(s.get("id"), str) and ID_RE.fullmatch(s["id"])):
        return "app ID: lowercase letters, digits and dashes"
    if not _text(s.get("name"), 60):
        return "app name: 1–60 characters"
    if not (s.get("help") is None or isinstance(s.get("help"), str) and len(s["help"]) <= 200):
        return "app description: at most 200 characters"
    port = s.get("port")
    if not isinstance(port, int) or isinstance(port, bool) or not 1024 < port <= 65535:
        return "UDP port: 1025–65535"
    if port in reserved:
        return f"UDP port {port} is used by the router itself"
    questions = s.get("questions")
    if not (isinstance(questions, list) and 0 < len(questions) <= 4
            and all(_text(q, 200) for q in questions) and len(set(questions)) == len(questions)):
        return "questions: 1–4 different texts of up to 200 characters"
    servers = s.get("servers")
    if not (isinstance(servers, list) and 0 < len(servers) <= 4 and all(
            isinstance(p, dict) and set(p) <= {"port", "scheme"} and isinstance(p.get("port"), int)
            and not isinstance(p["port"], bool) and 0 < p["port"] <= 65535
            and p.get("scheme") in ("http", "https") for p in servers)
            and len({p["port"] for p in servers}) == len(servers)):
        return "server ports: 1–4 different ports, each http or https"
    info = s.get("info")
    if not (isinstance(info, dict) and set(info) <= {"path", "id", "name", "unless"}
            and isinstance(info.get("path"), str) and PATH_RE.fullmatch(info["path"])
            and all(isinstance(info.get(k), str) and FIELD_RE.fullmatch(info[k]) for k in ("id", "name"))):
        return "info page: a path such as /System/Info/Public and the JSON fields holding the server's ID and name"
    unless = info.get("unless", {})
    if not (isinstance(unless, dict) and len(unless) <= 4 and all(
            isinstance(k, str) and FIELD_RE.fullmatch(k) and _text(v, 100) for k, v in unless.items())):
        return "info page: skip rules must map a field to a text"
    reply = s.get("reply")
    if not (isinstance(reply, dict) and 0 < len(reply) <= 16 and all(
            isinstance(k, str) and FIELD_RE.fullmatch(k) and _template(v) for k, v in reply.items())):
        return "reply: up to 16 JSON fields, each null or text using only {url}, {id} and {name}"
    return None


def check_catalog(services, reserved=()):
    """Refuse a catalog the relay can't serve safely. Returns the services by id."""
    by_id, asked = {}, set()
    for s in services:
        problem = catalog_problem(s, reserved)
        if problem is None and s["id"] in by_id:
            problem = "app IDs must be unique"
        if problem is None:
            clash = {(s["port"], q) for q in s["questions"]} & asked
            if clash:
                problem = f"another app already answers {sorted(clash)[0][1]!r} on UDP {s['port']}"
        if problem:
            name = s.get("name") or s.get("id") if isinstance(s, dict) else s
            raise ValueError(f"discovery app {name!r}: {problem}")
        asked |= {(s["port"], q) for q in s["questions"]}
        by_id[s["id"]] = s
    return by_id


# ------------------------------------------------------------------ the table
def _v4(value):
    try:
        network = ipaddress.ip_network(value, strict=False)
    except (TypeError, ValueError):
        return None
    return network if network.version == 4 else None


def _cidr(prefix):
    return ipaddress.ip_network(f"{prefix}.0/24")


def _ports(service, services, wanted):
    """Which of the `wanted` TCP ports a rule's service covers."""
    kind = service.get("type")
    if kind == "any":
        return set(wanted)
    if kind == "custom":
        entries = service.get("entries") or []
    elif kind == "serviceObject":
        entries = (services.get(service.get("serviceId")) or {}).get("entries") or []
    else:
        return set()
    covered = set()
    for entry in entries:
        if entry.get("proto") not in ("tcp", "both"):
            continue
        low, _, high = str(entry.get("ports", "")).partition("-")
        try:
            low, high = int(low), int(high or low)
        except ValueError:
            continue
        covered.update(p for p in wanted if low <= p <= high)
    return covered


def _matching_devices(endpoint, devices):
    ids = endpoint.get("ids") or []
    if endpoint.get("type") == "device":
        return [d for d in devices if d["mac"] in ids]
    return [d for d in devices if set(d.get("groups") or []) & set(ids)]


def _address_entries(endpoint, addresses):
    if endpoint.get("type") == "address":
        entries = endpoint.get("entries") or []
    else:
        ids = endpoint.get("ids") or []
        entries = ((addresses.get(ids[0]) or {}).get("entries") or []) if ids else []
    return [n for n in map(_v4, entries) if n is not None]


class _Policy:
    def __init__(self, data):
        self.networks = {n["name"]: _cidr(n["prefix"]) for n in data.get("networks") or []}
        self.devices = [{**d, "mac": d["mac"].lower()} for d in data.get("devices") or []
                        if d.get("ip") and d.get("vlan") in self.networks]
        self.services = {s["id"]: s for s in data.get("services") or []}
        self.addresses = {a["id"]: a for a in data.get("addresses") or []}
        self.rules = [r for r in data.get("rules") or [] if r.get("enabled")]

    def sources(self, endpoint, network):
        """The rule's sources on one network: None (none), "all", or a list of networks."""
        kind = endpoint.get("type")
        if kind == "any":
            return "all"
        if kind == "network":
            return "all" if network in (endpoint.get("ids") or []) else None
        if kind in ("device", "group"):
            found = sorted({d["ip"] for d in _matching_devices(endpoint, self.devices) if d["vlan"] == network},
                           key=ipaddress.ip_address)
            return found or None
        if kind in ("address", "addressObject") and endpoint.get("scope") in ("*", network):
            cidr = self.networks[network]
            found = [str(n) for n in _address_entries(endpoint, self.addresses) if n.overlaps(cidr)]
            return found or None
        return None

    def reaches(self, endpoint, ip, network):
        """Whether a rule's destination covers one server address."""
        kind = endpoint.get("type")
        if kind == "any":
            return True
        if kind == "network":
            return network in (endpoint.get("ids") or [])
        if kind in ("device", "group"):
            return any(d["ip"] == ip and d["vlan"] == network for d in _matching_devices(endpoint, self.devices))
        if kind in ("address", "addressObject") and endpoint.get("scope") in ("*", network):
            address = ipaddress.ip_address(ip)
            return any(address in n for n in _address_entries(endpoint, self.addresses))
        return False

    def servers(self, wanted):
        """Hosts an enabled Allow rule names on one of the `wanted` ports. Whole networks
        and "any" name no particular server, so they never make one up."""
        found = {}
        for rule in self.rules:
            if rule.get("action") != "allow" or not _ports(rule.get("service") or {}, self.services, wanted):
                continue
            destination = rule.get("destination") or {}
            kind = destination.get("type")
            if kind in ("device", "group"):
                for d in _matching_devices(destination, self.devices):
                    found.setdefault(d["ip"], d["vlan"])
            elif kind in ("address", "addressObject"):
                for entry in _address_entries(destination, self.addresses):
                    if entry.prefixlen != 32:
                        continue
                    host = entry.network_address
                    for name, cidr in self.networks.items():
                        if host in cidr and host not in (cidr.network_address, cidr.broadcast_address) \
                                and destination.get("scope") in ("*", name):
                            found.setdefault(str(host), name)
        return sorted(found.items(), key=lambda item: ipaddress.ip_address(item[0]))


def build_table(data):
    """The relay's table: per service, per chosen network, each server a rule names,
    and per server port the ordered rule matches on that path. A client gets an
    answer when the first match for its address is an Allow, as in Heliopause."""
    policy = _Policy(data)
    catalog = check_catalog([{k: v for k, v in r.items() if k not in ("listen", "custom")} for r in data.get("relays") or []],
                            set(data.get("reservedPorts") or []))
    table = {}
    for relay in data.get("relays") or []:
        service = catalog[relay["id"]]
        wanted = [p["port"] for p in service["servers"]]
        candidates = policy.servers(wanted)
        networks = {}
        for network in relay.get("listen") or []:
            if network not in policy.networks:
                continue    # management networks: the rules never reach them
            cidr = policy.networks[network]
            servers = []
            for ip, home in candidates:
                if home == network:
                    continue    # same network: the server hears the broadcast itself
                ports = {}
                for port in wanted:
                    matches = []
                    for rule in policy.rules:
                        if port not in _ports(rule.get("service") or {}, policy.services, [port]):
                            continue
                        if not policy.reaches(rule.get("destination") or {}, ip, home):
                            continue
                        sources = policy.sources(rule.get("source") or {}, network)
                        if sources is None:
                            continue
                        matches.append({"rule": rule.get("id"), "name": rule.get("name"), "action": rule["action"],
                                        "sources": None if sources == "all" else sources})
                    if any(m["action"] == "allow" for m in matches):
                        ports[str(port)] = matches
                if ports:
                    servers.append({"ip": ip, "network": home, "ports": ports})
            networks[network] = {"cidr": str(cidr), "gateway": str(cidr.network_address + 1), "servers": servers}
        table[service["id"]] = {**service, "networks": networks}
    return table


def _covers(sources, address):
    return sources is None or any(address in ipaddress.ip_network(s) for s in sources)


def allowed(service, entry, client):
    """[(server ip, port, scheme, rule name)] a client on this network may reach, by first match."""
    address = ipaddress.ip_address(client)
    result = []
    for server in entry.get("servers", []):
        for choice in service["servers"]:
            matches = server["ports"].get(str(choice["port"]), [])
            first = next((m for m in matches if _covers(m["sources"], address)), None)
            if first is not None and first["action"] == "allow":
                result.append((server["ip"], choice["port"], choice["scheme"], first["name"]))
                break   # one answer per server: the first port the rules allow
    return result


def summary(table):
    """Photosphere's preview: per service and network, which servers the relay would
    announce to whom. `clients` None means the whole network; `except` lists addresses
    an earlier Block takes back. An Allow an earlier Block hides entirely is left out."""
    out, seen = [], set()
    for service_id, service in table.items():
        for network, entry in service["networks"].items():
            for server in entry["servers"]:
                for port, matches in server["ports"].items():   # in order of preference
                    blocked = []
                    for m in matches:
                        if m["action"] == "block":
                            if m["sources"] is None:
                                break
                            blocked += [ipaddress.ip_network(s) for s in m["sources"]]
                            continue
                        clients = m["sources"]
                        if clients is not None:
                            clients = [s for s in clients if not any(ipaddress.ip_network(s).subnet_of(b) for b in blocked)]
                            if not clients:
                                continue
                        key = (service_id, network, server["ip"], m["rule"])
                        if key in seen:
                            continue    # the same rule on a later port: the first is what the relay offers
                        seen.add(key)
                        out.append({"service": service_id, "network": network, "server": server["ip"],
                                    "serverNetwork": server["network"], "port": int(port), "rule": m["name"],
                                    "clients": clients, "except": [str(b) for b in blocked] if clients is None else []})
    return out


# ------------------------------------------------------------------ the relay
def fetch_info(scheme, ip, port, info):
    """The server's Id and name from its public info page, or None."""
    if scheme == "https":
        context = ssl.create_default_context()
        context.check_hostname = False
        context.verify_mode = ssl.CERT_NONE     # home servers use self-signed certificates
        conn = http.client.HTTPSConnection(ip, port, timeout=INFO_TIMEOUT, context=context)
    else:
        conn = http.client.HTTPConnection(ip, port, timeout=INFO_TIMEOUT)
    try:
        conn.request("GET", info["path"], headers={"Accept": "application/json"})
        response = conn.getresponse()
        if response.status != 200:
            return None
        body = response.read(INFO_MAX_BYTES + 1)
    except (OSError, http.client.HTTPException):
        return None
    finally:
        conn.close()
    if len(body) > INFO_MAX_BYTES:
        return None
    return parse_info(body, info)


def parse_info(body, info):
    try:
        page = json.loads(body)
    except (ValueError, UnicodeDecodeError):
        return None
    if not isinstance(page, dict):
        return None
    if any(page.get(field) == value for field, value in (info.get("unless") or {}).items()):
        return None     # another app's server on the same port (Emby vs Jellyfin)
    server_id, name = page.get(info["id"]), page.get(info["name"])
    if not isinstance(server_id, str) or not SERVER_ID_RE.fullmatch(server_id):
        return None
    if not isinstance(name, str):
        name = ""
    name = "".join(ch for ch in name if ch.isprintable()).strip()[:100]
    return {"id": server_id, "name": name}


def build_reply(service, url, info):
    fill = {"url": url, "id": info["id"], "name": info["name"] or service["name"]}
    return json.dumps({key: None if value is None else value.format_map(fill)
                       for key, value in service["reply"].items()}).encode()


class Bucket:
    """Token bucket: `burst` at once, then `rate` per second."""

    def __init__(self, burst, rate, now):
        self.burst, self.rate, self.tokens, self.at = burst, rate, float(burst), now

    def take(self, now):
        self.tokens = min(self.burst, self.tokens + (now - self.at) * self.rate)
        self.at = now
        if self.tokens < 1:
            return False
        self.tokens -= 1
        return True


class Relay:
    PER_SOURCE = (4, 0.2)    # 4 questions at once, then one every 5 s
    OVERALL = (40, 4.0)
    MAX_SOURCES = 4096

    def __init__(self, table, fetch=fetch_info, clock=time.monotonic, log=None):
        self.table, self.fetch, self.clock = table, fetch, clock
        self.log = log or (lambda text: print(text, flush=True))
        self.questions = {(s["port"], q.encode()): s for s in table.values() for q in s["questions"]}
        self.sources = {}
        self.overall = Bucket(*self.OVERALL, clock())
        self.cache = {}
        self.logged = {}

    def listeners(self):
        """(network, UDP port) pairs to listen on."""
        return sorted({(network, s["port"]) for s in self.table.values() for network in s["networks"]})

    def _limited(self, key, now):
        bucket = self.sources.get(key)
        if bucket is None:
            if len(self.sources) >= self.MAX_SOURCES:
                self.sources = {k: b for k, b in self.sources.items() if now - b.at < 60}
                if len(self.sources) >= self.MAX_SOURCES:
                    return True
            bucket = self.sources[key] = Bucket(*self.PER_SOURCE, now)
        # check the source first, so one chatty device can't drain the shared budget
        return not bucket.take(now) or not self.overall.take(now)

    def _note(self, key, text, now):
        if now - self.logged.get(key, -1e9) >= 60:
            if len(self.logged) > self.MAX_SOURCES:
                self.logged = {}
            self.logged[key] = now
            self.log(text)

    def _info(self, service, scheme, ip, port, now):
        key = (service["id"], scheme, ip, port)
        cached = self.cache.get(key)
        if cached and now < cached[0]:
            return cached[1]
        info = self.fetch(scheme, ip, port, service["info"])
        self.cache[key] = (now + (INFO_TTL if info else INFO_FAIL_TTL), info)
        return info

    def answer(self, network, port, client, payload):
        """The replies (bytes) to send back to `client`, who asked on `network`, UDP `port`."""
        service = self.questions.get((port, payload))
        if service is None:
            return []
        entry = service["networks"].get(network)
        if entry is None:
            return []
        try:
            address = ipaddress.ip_address(client)
        except ValueError:
            return []
        cidr = ipaddress.ip_network(entry["cidr"])
        if address.version != 4 or address not in cidr or address in (
                cidr.network_address, cidr.broadcast_address, ipaddress.ip_address(entry["gateway"])):
            return []
        now = self.clock()
        if self._limited((network, client), now):
            return []
        name = service["name"]
        servers = allowed(service, entry, client)
        if not servers:
            self._note((service["id"], network, client),
                       f"{name} on {network}: no firewall rule lets {client} reach a server; not answering", now)
            return []
        replies = []
        for ip, server_port, scheme, rule in servers:
            url = f"{scheme}://{ip}:{server_port}"
            info = self._info(service, scheme, ip, server_port, now)
            if info is None:
                self._note((service["id"], ip, server_port), f"{name}: {url}{service['info']['path']} did not answer; not announcing it", now)
                continue
            replies.append(build_reply(service, url, info))
            self._note((service["id"], network, client, ip),
                       f"{name} on {network}: told {client} about {url} (rule {rule})", now)
        return replies


# ------------------------------------------------------------------ the service
def listen(network, port):
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        # Only this network's packets, broadcasts included. Unprivileged since Linux 5.7
        # for a socket that isn't bound yet.
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_BINDTODEVICE, network.encode())
        # The wildcard address is needed: apps ask on 255.255.255.255, which Linux delivers
        # only to a socket bound to 0.0.0.0. SO_BINDTODEVICE above keeps it to this one
        # network, the firewall opens the port only on the chosen networks, and the unit
        # may talk only to HeliOS LANs (IPAddressAllow).
        sock.bind(("0.0.0.0", port))  # lgtm[py/bind-socket-all-network-interfaces]
        sock.setblocking(False)
    except OSError:
        sock.close()
        raise
    return sock


def serve(table):
    relay = Relay(table)
    for item in summary(table):
        clients = "the whole network" if item["clients"] is None else ", ".join(item["clients"])
        relay.log(f"{table[item['service']]['name']} on {item['network']}: announces "
                  f"{item['server']}:{item['port']} to {clients} (rule {item['rule']})")
    if not summary(table):
        relay.log("no firewall rule lets the chosen networks reach a server; the relay will stay quiet")
    sockets, waiting, next_try = {}, relay.listeners(), 0.0
    while True:
        now = time.monotonic()
        if waiting and now >= next_try:
            for network, port in list(waiting):
                try:
                    sockets[listen(network, port)] = (network, port)
                    waiting.remove((network, port))
                    relay.log(f"{network}: listening on UDP {port}")
                except OSError as error:
                    relay.log(f"{network}: cannot listen on UDP {port} yet ({error.strerror}); retrying")
            next_try = now + RETRY_BIND
        ready, _, _ = select.select(list(sockets), [], [], RETRY_BIND if waiting else None)
        for sock in ready:
            network, port = sockets[sock]
            try:
                payload, (client, client_port) = sock.recvfrom(512)
            except OSError:
                continue
            for reply in relay.answer(network, port, client, payload):
                try:
                    sock.sendto(reply, (client, client_port))
                except OSError as error:
                    relay.log(f"{network}: reply to {client} failed ({error.strerror})")


def main(argv):
    if len(argv) != 2:
        print("usage: discovery_relay.py CONFIG.json", file=sys.stderr)
        return 2
    with open(argv[1]) as f:
        data = json.load(f)
    serve(build_table(data))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
