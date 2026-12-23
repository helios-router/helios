# A NixOS release upgrade on a real boot loader (helios-ctl release-*): the new system is
# started once while the old one stays the default; any restart goes back and gives AdGuard
# its old settings; confirm makes the new one the default and commits flake.nix + flake.lock.
# There is no network to build a release from, so `nixos-rebuild build` is stood in for: the
# "new release" is a specialisation of this same system, and the update check's result is written by hand.
{ self }:

let
  common = import ./common.nix;
  releases = builtins.fromJSON (builtins.readFile ../../pkgs/nixos-release.json);
  to = releases.release;
in
{
  name = "helios-release-upgrade";

  nodes = {
    isp = common.isp;
    router = { lib, pkgs, ... }: {
      imports = [ (common.router self) ];
      virtualisation.useBootLoader = true;
      virtualisation.useEFIBoot = true;
      virtualisation.diskSize = 6144;
      boot.loader.systemd-boot.enable = true;
      boot.loader.efi.canTouchEfiVariables = true;
      system.switch.enable = true;
      nix.enable = true;
      # The same machine across restarts
      environment.etc."machine-id".text = "1234567890abcdef1234567890abcdef\n";
      systemd.timers.helios-uplink.wantedBy = lib.mkForce [ ];
      specialisation.next.configuration.environment.etc."helios-next".text = "next\n";
      # On this disk image only what the system itself refers to exists
      environment.etc."site-state.json".source = ../../templates/state.json;
      environment.etc."fake-rebuild".source = pkgs.writeShellScript "fake-rebuild" ''
        [ "$1" = build ] || exit 1
        ln -s "$(readlink -f /run/current-system/specialisation/next)" result
      '';
    };
  };

  testScript = ''
    import hashlib
    import json

    FROM, TO = "25.11", "${to}"
    CTL = "HELIOS_NO_SYSTEMD=1 HELIOS_RELEASE_SPACE_GB=0 HELIOS_REBUILD=/etc/fake-rebuild helios-ctl"
    YAML = "/var/lib/helios-adguard/default/AdGuardHome.yaml"

    def pin(release, rev, date):
        repo = {"type": "github", "owner": "NixOS", "repo": "nixpkgs"}
        return {"locked": {**repo, "rev": rev * 40, "narHash": "sha256-" + rev, "lastModified": date},
                "original": {**repo, "ref": f"nixos-{release}"}}

    def lock(nixpkgs):
        return json.dumps({"version": 7, "root": "root", "nodes": {
            "root": {"inputs": {"helios": "helios", "nixpkgs": "nixpkgs"}},
            "helios": {"inputs": {"nixpkgs": ["nixpkgs"]},
                       "locked": {"type": "github", "owner": "helios-router", "repo": "helios", "rev": "a" * 40, "lastModified": 1}},
            "nixpkgs": nixpkgs}}) + "\n"

    def flake(release):
        return f'{{\n  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-{release}";\n  outputs = _: {{ }};\n}}\n'

    def put(path, text):
        router.succeed(f"cat > {path} <<'HELIOS_EOF'\n{text}HELIOS_EOF")

    def ctl(args):
        return json.loads(router.succeed(f"{CTL} {args}"))

    def apply_state():
        return ctl("apply-status")["apply"]

    def restarting():
        # Every restart takes its own line off the console, so a later one can't match an old line
        router.wait_for_console_text("reboot: Restarting system", timeout=180)

    def ctl_restarts(args):
        # The restart can cut the shell off before the answer arrives, so don't wait for one:
        # it goes to the console, and so into the test log if the restart is refused
        router.execute(f"({CTL} {args}) > /dev/console 2>&1 &")
        restarting()

    def booted():
        router.connected = False
        router.wait_for_unit("multi-user.target")
        router.wait_for_unit("adguardhome.service")
        return "new" if router.execute("test -e /etc/helios-next")[0] == 0 else "old"

    def check_and_build():
        old_lock, old_flake = lock(pin(FROM, "c", 1000)), flake(FROM)
        digest = lambda text: hashlib.sha256(text.encode()).hexdigest()
        put("/var/lib/helios/update.json", json.dumps({
            "checked": int(router.succeed("date +%s")), "current": {"rev": "a" * 40, "date": 1}, "available": None, "entries": [],
            "fromLockHash": digest(old_lock), "fromFlakeHash": digest(old_flake), "lock": None, "blocked": True,
            "releases": {"release": TO, "supported": [TO], "eol": {}},
            "upgrade": {"release": TO, "flake": flake(TO), "lock": lock(pin(TO, "d", 2000))}}) + "\n")
        print(ctl(f"release-upgrade --to {TO} --accept-risks --on-site"))
        router.wait_until_fails(f"{CTL} apply-status | grep -q '\"state\":\"running\"'", timeout=120)
        status = ctl("apply-status")
        assert status["apply"]["state"] == "ready", status

    def restart_into_it():
        ctl_restarts("release-restart")
        assert booted() == "new", "the one-time start didn't boot the new system"
        st = apply_state()
        assert st["state"] == "confirm", st
        # What a newer AdGuard does to its settings: the old one refuses to read them
        router.succeed("systemctl stop adguardhome.service", f"sed -i 's/^schema_version:.*/schema_version: 999/' {YAML}")

    def went_back(why):
        assert booted() == "old", "the router didn't go back to the old system"
        st = apply_state()
        assert st["state"] == "rolledback" and why in st["message"], st
        router.fail(f"grep -q 'schema_version: 999' {YAML}")
        router.wait_for_open_port(53)
        router.succeed("systemctl is-active adguardhome.service", "git -C /etc/nixos diff --quiet HEAD")

    isp.start()
    router.start(allow_reboot=True)

    with subtest("a router on the old release"):
        assert booted() == "old"
        router.succeed("mkdir -p /etc/nixos", "cp -L --no-preserve=mode /etc/site-state.json /etc/nixos/state.json")
        put("/etc/nixos/flake.nix", flake(FROM))
        put("/etc/nixos/flake.lock", lock(pin(FROM, "c", 1000)))
        router.succeed("git -C /etc/nixos init -q", "git -C /etc/nixos add -A",
                       "git -C /etc/nixos -c user.name=t -c user.email=t@localhost commit -q --allow-empty -m site")
        router.wait_until_succeeds(f"grep -q '^schema_version:' {YAML}", timeout=60)
        rel = ctl("update-status")["release"]
        assert rel["current"] == FROM and rel["support"] == "ended" and rel["target"]["release"] == TO, rel

    with subtest("a restart before it's kept goes back, AdGuard's settings included"):
        check_and_build()
        restart_into_it()
        router.reboot()
        restarting()
        went_back("wasn't kept before a restart")

    with subtest("Go back does the same"):
        ctl("apply-dismiss")
        check_and_build()
        restart_into_it()
        ctl_restarts("rollback")
        went_back("Went back to")

    with subtest("Keep makes it the default and commits the change"):
        ctl("apply-dismiss")
        check_and_build()
        restart_into_it()
        ctl("confirm")
        subject = router.succeed("git -C /etc/nixos log -1 --format=%s -- flake.nix flake.lock").strip()
        assert subject == f"Upgrade NixOS {FROM} → {TO}", subject
        router.succeed("git -C /etc/nixos diff --quiet HEAD", f"grep -q nixos-{TO} /etc/nixos/flake.nix")
        # This AdGuard is still the old version: give it settings it can read
        router.succeed(f"cp /var/lib/helios/release-adguard/default/AdGuardHome.yaml {YAML}")
        router.reboot()
        restarting()
        assert booted() == "new", "the kept release isn't the boot default"
        assert apply_state()["state"] == "done"
  '';
}
