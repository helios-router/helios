# Discovery relay end to end: a TV on family broadcasts Jellyfin's question and hears
# about a server on trusted, because a rule lets the TV reach it on 8096. With the
# rule off it hears nothing; with the relay off UDP 7359 isn't open at all, and with
# mDNS reflection off neither is 5353.
# Nodes sort as media (1), router (2), tv (3): common.nodeMac gives their MACs.
{ self }:

let common = import ./common.nix; in
{
  name = "helios-discovery-relay";

  nodes = {
    # A stand-in Jellyfin server: only the public info page the relay reads
    media = { lib, pkgs, ... }: {
      imports = [ (common.client 20) ];
      networking.firewall.allowedTCPPorts = [ 8096 ];
      systemd.services.fake-jellyfin = {
        wantedBy = [ "multi-user.target" ];
        serviceConfig.ExecStart = "${pkgs.python3}/bin/python3 -m http.server 8096 --directory ${
          pkgs.writeTextDir "System/Info/Public" (builtins.toJSON { Id = "0123456789abcdef"; ServerName = "Test media"; })}";
      };
    };
    tv = { lib, ... }: {
      imports = [ (common.client 30) ];
      # Like a real TV: nothing between it and the reply, which comes from the router's address
      networking.firewall.enable = false;
    };
    router = { lib, ... }:
      let
        mediaMac = common.nodeMac lib 1;
        tvMac = common.nodeMac lib 3;
        stateWith = { ruleOn ? true, relayOn ? true }: (builtins.fromJSON (builtins.readFile ../../templates/state.json)) // {
          devices = [
            { mac = mediaMac; name = "media"; vlan = "trusted"; ip = "10.20.0.50"; profile = "default"; }
            { mac = tvMac; name = "tv"; vlan = "family"; ip = "10.30.0.50"; profile = "default"; }
          ];
          firewall = {
            mediaMigrated = true;
            rules = [{
              id = "tv-to-media"; name = "TV to media"; enabled = ruleOn; action = "allow"; log = false;
              source = { type = "device"; ids = [ tvMac ]; };
              destination = { type = "device"; ids = [ mediaMac ]; };
              service = { type = "serviceObject"; serviceId = "jellyfin"; };
            }];
          };
          discoveryRelay.jellyfin = { enabled = relayOn; networks = if relayOn then [ "family" ] else [ ]; };
          # The "off" specialisation also switches mDNS reflection off everywhere
          mdnsReflection.enabled = relayOn;
        };
      in {
        imports = [ (common.router self) ];
        helios.state = lib.mkOverride 40 (stateWith { });
        specialisation = {
          norule.configuration.helios.state = lib.mkOverride 30 (stateWith { ruleOn = false; });
          off.configuration.helios.state = lib.mkOverride 30 (stateWith { relayOn = false; });
        };
      };
  };

  testScript = common.leaseHelper + ''
    import json
    import textwrap

    ASK = textwrap.dedent("""
    import json, socket, sys
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_BINDTODEVICE, sys.argv[1].encode())
    s.settimeout(3)
    s.sendto(b"Who is JellyfinServer?", ("255.255.255.255", 7359))
    try:
        data, addr = s.recvfrom(4096)
        print(json.dumps({"from": addr[0], "reply": json.loads(data)}))
    except socket.timeout:
        print("null")
    """)

    def ask(machine, iface):
        machine.succeed(f"cat > /tmp/ask.py <<'EOF'\n{ASK}\nEOF")
        return json.loads(machine.succeed(f"python3 /tmp/ask.py {iface}").strip())

    # Networks with nothing plugged in keep systemd-networkd-wait-online from finishing at boot;
    # switch-to-configuration then reports exit 4 for that. Anything else failing is a real failure.
    BOOT_ONLY = {"systemd-networkd-wait-online.service", "avahi-daemon.service"}

    def switch(spec):
        status, out = router.execute(f"/run/booted-system/specialisation/{spec}/bin/switch-to-configuration test 2>&1", timeout=600)
        failed = set(router.succeed("systemctl list-units --state=failed --plain --no-legend | awk '{print $1}'").split())
        assert status == 0 or (status == 4 and failed <= BOOT_ONLY), f"switch to {spec}: {status} {failed}\n{out[-2000:]}"
        if failed:
            router.succeed("systemctl reset-failed")

    start_all()
    router.wait_for_unit("nftables.service")

    # Nothing plays the ISP here, so wait-online runs until its timeout (120 s)
    with subtest("without a WAN, DHCP serves the LAN while the router still waits to be online"):
        router.wait_for_unit("kea-dhcp4-server.service")
        state = router.succeed("systemctl show -P ActiveState systemd-networkd-wait-online.service").strip()
        assert state == "activating", f"Kea started only once wait-online was {state}"
        lease(media, "vlan20", "10.20.0")
        lease(tv, "vlan30", "10.30.0")

    # Let boot finish, so the switches below don't run into its pending jobs
    router.wait_until_succeeds("systemctl show -P ActiveState systemd-networkd-wait-online.service | grep -qvx activating", timeout=180)
    router.wait_for_unit("helios-discovery-relay.service")
    media.wait_for_unit("fake-jellyfin.service")
    media.wait_for_open_port(8096)
    router.wait_until_succeeds("journalctl -u helios-discovery-relay | grep -q 'family: listening on UDP 7359'", timeout=60)

    with subtest("the TV hears about the server its rule lets it reach"):
        router.succeed("journalctl -u helios-discovery-relay | grep -q 'announces 10.20.0.50:8096 to 10.30.0.50'")
        answer = None
        for _ in range(10):
            answer = ask(tv, "vlan30")
            if answer:
                break
        assert answer, "no reply to the discovery broadcast"
        assert answer["from"] == "10.30.0.1", answer
        assert answer["reply"] == {"Address": "http://10.20.0.50:8096", "Id": "0123456789abcdef",
                                   "Name": "Test media", "EndpointAddress": None}, answer

    with subtest("UDP 7359 is open only on the chosen network, and the relay runs unprivileged"):
        ruleset = router.succeed("nft list ruleset")
        assert 'iifname "family" udp dport 7359' in ruleset, ruleset
        assert 'iifname "trusted" udp dport 7359' not in ruleset
        assert 'iifname "wan" udp dport 7359' not in ruleset
        assert 'iifname "family" udp dport 5353' in ruleset, "mDNS reflection is on by default"
        assert ask(media, "vlan20") is None, "answered on a network nobody chose"
        pid = router.succeed("systemctl show -P MainPID helios-discovery-relay.service").strip()
        user = router.succeed(f"ps -o user= -p {pid}").strip()
        assert user and user != "root", user
        print(router.succeed("systemd-analyze security helios-discovery-relay.service | tail -1"))

    with subtest("with the rule off, the relay stays quiet"):
        switch("norule")
        router.wait_for_unit("helios-discovery-relay.service")
        router.wait_until_succeeds("journalctl -u helios-discovery-relay | grep -q 'stay quiet'", timeout=60)
        router.wait_until_succeeds("test $(journalctl -u helios-discovery-relay | grep -c 'family: listening on UDP 7359') -ge 2", timeout=60)
        assert ask(tv, "vlan30") is None, "answered without a rule"
        router.wait_until_succeeds("journalctl -u helios-discovery-relay | grep -q 'no firewall rule lets 10.30.0.50'", timeout=30)

    with subtest("with the relay off, the port is closed and nothing answers"):
        switch("off")
        router.fail("systemctl is-active helios-discovery-relay.service")
        ruleset = router.succeed("nft list ruleset")
        assert "dport 7359" not in ruleset
        assert "dport 5353" not in ruleset, "mDNS reflection off leaves 5353 open"
        # NixOS passes avahi its config from the store, not /etc/avahi
        conf = router.succeed("systemctl show -p ExecStart --value avahi-daemon.service | grep -om1 '/nix/store/[^ ;]*avahi-daemon[.]conf'").strip()
        router.succeed(f"grep -Eq '^allow-interfaces ?= ?lo$' {conf}")
        assert ask(tv, "vlan30") is None
  '';
}
