#!/usr/bin/env python3
"""Generate a minimal EAP-TLS-only FreeRADIUS runtime configuration."""
import ipaddress
import json
import os
from pathlib import Path
import re
import sys
import tempfile


def authorization(networks, devices, grants, qualified=()):
    """Derive policy from applied Devices and independently configured grants."""
    result = {}
    for identity, grant in grants.items():
        if not re.fullmatch(r"[a-z0-9-]{1,64}", identity):
            raise ValueError("invalid certificate identity")
        matches = [d for d in devices if d.get("mac", "").lower() == grant["mac"].lower()]
        if len(matches) != 1:
            continue
        nets = [n for n in networks if n["name"] == matches[0].get("vlan")]
        if len(nets) != 1:
            continue
        n = nets[0]
        vlan = n["vlan"]
        # Explicit name/ID pair: renumbering or deleting a network revokes the grant.
        if type(vlan) is not int or not 1 <= vlan <= 4094:
            continue
        if sum(x["vlan"] == vlan for x in networks) != 1:
            continue
        if n["role"] in ("trusted", "mgmt") or n["access"]["admin"] or n["access"]["reach"]:
            continue
        if vlan in qualified and grant["networks"].get(n["name"]) == vlan:
            result[identity] = vlan
    return result


def render_policy(policy, enrolled):
    blocks = []
    for identity, vlan in sorted(policy.items()):
        serial = enrolled.get(identity)
        if not isinstance(serial, str) or not re.fullmatch("[0-9a-f]{2,40}", serial):
            continue
        blocks.append(f'''        if (&TLS-Client-Cert-Common-Name == "{identity}" && &TLS-Client-Cert-Serial == "{serial}") {{
            update reply {{
                Tunnel-Type := VLAN
                Tunnel-Medium-Type := IEEE-802
                Tunnel-Private-Group-Id := "{vlan}"
            }}
            update control {{
                Auth-Type := Accept
            }}
            return
        }}''')
    return "\n".join(blocks) + '''
        update control {
            Auth-Type := Reject
        }
        reject
'''


def generate(settings, secret_file, directory, credentials, package):
    policy = authorization(settings["networks"], settings["devices"], settings["grants"], settings["qualifiedDataVlans"])
    revoked = json.loads((Path(credentials) / "revoked").read_text())
    if not isinstance(revoked, list) or not all(isinstance(x, str) for x in revoked):
        raise ValueError("invalid revocation list")
    policy = {identity: vlan for identity, vlan in policy.items() if identity not in revoked}
    enrolled = json.loads((Path(credentials) / "enrolled").read_text())
    if not isinstance(enrolled, dict) or not all(isinstance(v, str) and re.fullmatch("[0-9a-f]{2,40}", v) for v in enrolled.values()):
        raise ValueError("invalid enrollment registry")
    secrets = json.loads(Path(secret_file).read_text())
    clients = []
    used = set()
    for address in settings["clients"]:
        ipaddress.IPv4Address(address)
        secret = secrets.get(address)
        if not isinstance(secret, str) or not re.fullmatch("[a-f0-9]{64}", secret) or secret in used:
            raise ValueError("missing, invalid or duplicated RADIUS client secret")
        used.add(secret)
        clients.append(f'''client ap-{address.replace(".", "-")} {{
    ipaddr = {address}
    secret = "{secret}"
    require_message_authenticator = yes
    limit_proxy_state = yes
}}''')
    bind = str(ipaddress.IPv4Address(settings["bind"]))
    config = f'''
name = radiusd
prefix = /run/helios-radius
localstatedir = /run/helios-radius
run_dir = /run/helios-radius
logdir = /run/helios-radius
pidfile = /run/helios-radius/radiusd.pid
libdir = {package}/lib
sbindir = {package}/bin
checkrad = {package}/bin/checkrad
thread pool {{
    start_servers = 2
    max_servers = 8
    min_spare_servers = 1
    max_spare_servers = 3
    max_requests_per_server = 0
}}
log {{
    destination = stdout
    auth = no
    auth_badpass = no
    auth_goodpass = no
}}
security {{
    allow_core_dumps = no
    max_attributes = 64
    reject_delay = 1
}}
max_request_time = 20
max_requests = 256
{chr(10).join(clients)}
modules {{
    # Standalone configuration: the standard policy.d reject alias is absent.
    always reject {{
        rcode = reject
    }}
    eap {{
        default_eap_type = tls
        timer_expire = 30
        ignore_unknown_eap_types = no
        tls-config tls-common {{
            private_key_file = "{credentials}/server-key"
            certificate_file = "{credentials}/server-cert"
            ca_file = "{credentials}/client-ca"
            tls_min_version = "1.2"
            tls_max_version = "1.2"
            cache {{
                enable = no
            }}
        }}
        tls {{
            tls = tls-common
            virtual_server = check-eap-tls
        }}
    }}
}}
server default {{
    listen {{
        type = auth
        ipaddr = {bind}
        port = 1812
    }}
    authorize {{
        if (!&EAP-Message) {{
            reject
        }}
        eap
    }}
    authenticate {{
        eap
    }}
    post-auth {{
        if (!&reply:Tunnel-Private-Group-Id || !&reply:Tunnel-Type || !&reply:Tunnel-Medium-Type) {{
            reject
        }}
    }}
}}
server check-eap-tls {{
    authorize {{
{render_policy(policy, enrolled)}
    }}
}}
'''
    # Single file snapshot; no partial authorization/secret updates.
    fd, temp = tempfile.mkstemp(dir=directory)
    with os.fdopen(fd, "w") as f:
        f.write(config)
        f.flush()
        os.fsync(f.fileno())
    os.replace(temp, Path(directory) / "radiusd.conf")


if __name__ == "__main__":
    try:
        generate(json.loads(Path(sys.argv[1]).read_text()), sys.argv[2], sys.argv[3], os.environ["CREDENTIALS_DIRECTORY"], sys.argv[4])
    except (OSError, ValueError, KeyError, TypeError):
        sys.exit("RADIUS configuration invalid; refusing to serve")
