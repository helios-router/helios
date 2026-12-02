"""Provision one AdGuard Home instance before Podman starts it."""
import json
import os
from pathlib import Path
import secrets
import shutil
import sys
import tempfile

import bcrypt


def write_private(path, text):
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, delete=False) as file:
        temporary = Path(file.name)
        try:
            file.write(text)
            file.close()
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)


def seed(tier, schema):
    kids = tier in ("kids", "strict")
    parental = tier in ("family", "kids", "strict")
    upstream = "unfiltered.adguard-dns.com"
    return {
        "schema_version": schema,
        "dns": {
            "upstream_dns": [f"https://{upstream}/dns-query"],
            "bootstrap_dns": ["94.140.14.14", "94.140.15.15"],
            "use_private_ptr_resolvers": False,
        },
        "filters": [{
            "enabled": True, "id": 1, "name": "AdGuard DNS filter",
            "url": "https://adguardteam.github.io/HostlistsRegistry/assets/filter_1.txt",
        }],
        "filtering": {
            "protection_enabled": True,
            "filtering_enabled": True,
            "safebrowsing_enabled": True,
            "parental_enabled": parental,
            "blocked_services": {
                "schedule": {"time_zone": "UTC"},
                "ids": ["tiktok", "roblox", "discord"] if tier == "strict" else [],
            },
            "safe_search": {"enabled": kids, **dict.fromkeys(
                ("bing", "duckduckgo", "ecosia", "google", "pixabay", "yandex", "youtube"), kids
            )},
        },
    }


def configure_filtering(config, policy, baseline):
    keys = ("protection_enabled", "filtering_enabled", "safebrowsing_enabled",
            "parental_enabled", "safe_search", "blocked_services")
    if policy is None and not baseline.is_file():
        return False
    target = config.setdefault("filtering", {})
    if policy is None:
        original = json.loads(baseline.read_text())
        for key in keys:
            target.pop(key, None)
        target.update(original)
        return True
    if not baseline.is_file():
        write_private(baseline, json.dumps({key: target[key] for key in keys if key in target}))
    safe = policy.get("safeSearch", False)
    youtube = policy.get("youtubeRestricted", False)
    target.update({
        "protection_enabled": True,
        "filtering_enabled": policy.get("filtering", False),
        "safebrowsing_enabled": policy.get("safeBrowsing", False),
        "parental_enabled": policy.get("parental", False),
        "safe_search": {"enabled": safe or youtube, "youtube": youtube, **dict.fromkeys(
            ("bing", "duckduckgo", "ecosia", "google", "pixabay", "yandex"), safe
        )},
        "blocked_services": {"schedule": {"time_zone": "UTC"}, "ids": policy.get("blockedServices", [])},
    })
    return True


def main(tier, dns_port, web_port, schema, policy=None):
    import yaml

    os.umask(0o077)
    directory = Path("/var/lib/helios-adguard") / tier
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / "AdGuardHome.yaml"
    baseline = directory / "filtering-baseline.json"
    credentials_dir = Path("/var/lib/helios")
    credentials_path = credentials_dir / f"adguard-{tier}.json"
    if target.exists():
        # An archived tier may be re-created with a new listener slot.
        config = yaml.safe_load(target.read_text())
        changed = configure_filtering(config, policy, baseline)
        if config["dns"]["port"] != dns_port or config["http"]["address"].rsplit(":", 1)[-1] != str(web_port):
            config["dns"]["port"] = dns_port
            config["http"]["address"] = f"0.0.0.0:{web_port}"
            try:
                login = json.loads(credentials_path.read_text())
            except (FileNotFoundError, ValueError):
                login = None
            if isinstance(login, dict):
                login["url"] = f"http://127.0.0.1:{web_port}"
                write_private(credentials_path, json.dumps(login) + "\n")
            changed = True
        if changed:
            write_private(target, yaml.safe_dump(config, sort_keys=False))
            if policy is None:
                baseline.unlink(missing_ok=True)
        return
    credentials_dir.mkdir(exist_ok=True)
    old = Path("/var/lib/AdGuardHome")
    legacy = old / target.name
    if tier == "default" and legacy.is_file():
        config = yaml.safe_load(legacy.read_text()) or seed(tier, schema)
        if (old / "data").is_dir():
            shutil.copytree(old / "data", directory / "data", dirs_exist_ok=True)
    else:
        config = seed(tier, schema)

    users = config.get("users") or []
    source = credentials_path
    if tier == "default" and not source.is_file():
        source = credentials_dir / "adguard.json"
    try:
        credentials = json.loads(source.read_text())
    except (FileNotFoundError, ValueError):
        credentials = {}
    credentials = credentials if isinstance(credentials, dict) else {}
    name = credentials.get("user")
    password = credentials.get("password")
    try:
        valid = isinstance(password, str) and any(
            user["name"] == name and bcrypt.checkpw(password.encode(), user["password"].encode())
            for user in users
        )
    except ValueError:
        valid = False
    if not valid:
        name = "helios"
        while any(user["name"] == name for user in users):
            name += "-admin"
        password = secrets.token_urlsafe(24)
        users.append({"name": name, "password": bcrypt.hashpw(password.encode(), bcrypt.gensalt()).decode()})

    config["users"] = users
    config.setdefault("http", {})["address"] = f"0.0.0.0:{web_port}"
    config.setdefault("dns", {}).update({
        "bind_hosts": ["::"], "port": dns_port,
        "serve_plain_dns": True, "hostsfile_enabled": True,
    })
    config.setdefault("dhcp", {})["enabled"] = False
    configure_filtering(config, policy, baseline)
    write_private(credentials_path, json.dumps({
        "url": f"http://127.0.0.1:{web_port}", "user": name, "password": password,
    }) + "\n")
    # Write this last, so an interrupted provisioning never starts an open wizard.
    write_private(target, yaml.safe_dump(config, sort_keys=False))
    if policy is None:
        baseline.unlink(missing_ok=True)


if __name__ == "__main__":
    tier, dns, web, version, *filtering = sys.argv[1:]
    policy = json.loads(Path(filtering[0]).read_text()) if filtering else None
    main(tier, int(dns), int(web), int(version), policy)
