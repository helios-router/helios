# Router-on-a-stick end to end: every machine sits on one test segment (vlan 1)
# that plays the switch trunk; isp and the clients tag their own 802.1Q VLANs.
{ self }:

let common = import ./common.nix; in
{
  name = "helios-router";

  nodes = {
    isp = common.isp;
    trusted = { pkgs, ... }: {
      imports = [ (common.client 20) ];
      environment.systemPackages = [ pkgs.dig ];
    };
    iot = { pkgs, ... }: {
      imports = [ (common.client 40) ];
      environment.systemPackages = [ pkgs.dig ];
    };
    router = { lib, pkgs, ... }: {
      imports = [ (common.router self) ];
      helios.dns.networkTiers = { iot = "lab"; trusted = "public"; };
      helios.state = lib.mkOverride 40 ((builtins.fromJSON (builtins.readFile ../../templates/state.json)) // {
        # Generous rates: SQM (and its ifb4wan) runs without slowing the tests.
        qos = { enabled = true; down = "1gbit"; up = "1gbit"; };
        dnsTiers = {
          lab = { label = "Lab"; resolver = "adguard"; slot = 1; };
          public = { label = "Public"; resolver = "quad9"; slot = 2; };
        };
      });
      helios.printing.enable = lib.mkOverride 40 true;
      # A one-page PDF for the CUPS filter chain, and a JetDirect-style
      # listener on loopback that keeps whatever the socket backend sends.
      environment.etc."helios-print-test.pdf".source = pkgs.runCommand "helios-print-test.pdf"
        { nativeBuildInputs = [ pkgs.ghostscript ]; } ''
        gs -q -dNOPAUSE -dBATCH -dSAFER -sDEVICE=pdfwrite -sOutputFile="$out" \
          -c "/Helvetica findfont 24 scalefont setfont 72 720 moveto (HeliOS print test) show showpage"
      '';
      systemd.services.fake-printer = {
        serviceConfig = {
          ExecStart = "${pkgs.netcat}/bin/nc -lk 127.0.0.1 9100";
          StandardInput = "null";
          StandardOutput = "truncate:/var/lib/fake-printer.out";
        };
      };
      helios.solarWind.enable = lib.mkOverride 40 true;
      environment.systemPackages = [ pkgs.curl ];
      # Podman unpacks the service images onto the guest disk.
      virtualisation.diskSize = 4096;
      # The private WAN segment has no public probes. Keep the outage monitor
      # from recycling the healthy simulated DHCP lease during the boot checks.
      systemd.timers.helios-uplink.wantedBy = lib.mkForce [ ];
      # Load this virtual watchdog before the fallback timer, independent of
      # how quickly the CI guest processes udev events while unpacking images.
      boot.kernelModules = [ "i6300esb" ];
      virtualisation.qemu.options = [ "-device i6300esb" ];
    };
  };

  testScript = common.leaseHelper + ''
    import time

    start_all()

    with subtest("router boots, services up, trunk renamed, WAN leased"):
        router.wait_for_unit("multi-user.target")
        for u in ["nftables.service", "kea-dhcp4-server.service", "systemd-networkd.service"]:
            router.wait_for_unit(u)
        router.succeed("ip link show trunk0")
        router.fail("ip link show eth1")
        router.succeed("ip -d link show wan | grep -q 'vlan protocol 802.1Q id 10'")
        router.succeed("ip link show wan | grep -q 'wan@trunk0'")
        # The modem's MAC binding must survive layout changes: wan uses the trunk NIC's
        mac = lambda i: router.succeed(f"cat /sys/class/net/{i}/address").strip()
        assert mac("wan") == mac("trunk0"), f"wan MAC {mac('wan')} != trunk0 MAC {mac('trunk0')}"
        wan_ip = lease(router, "wan", "192.0.2")
        print(f"router WAN lease: {wan_ip}")

    with subtest("the router resolves through its own AdGuard, with public fallbacks, and has git"):
        router.wait_until_succeeds("grep -q '^nameserver 127.0.0.1' /etc/resolv.conf", timeout=30)
        print(router.succeed("cat /etc/resolv.conf"))
        servers = router.succeed("grep '^nameserver' /etc/resolv.conf").split()[1::2]
        assert servers == ["127.0.0.1", "9.9.9.9", "1.1.1.1"], servers
        router.succeed("grep -q '^options.*timeout:2' /etc/resolv.conf")
        router.succeed("command -v git")

    with subtest("Cockpit finds Photosphere"):
        router.succeed("test -f /etc/cockpit/share/cockpit/photosphere/manifest.json")
        # The bridge a sign-in starts, from the same package as Cockpit's own pages
        shell = router.succeed("readlink -f /etc/cockpit/share/cockpit/shell").strip()
        pages = router.succeed(f"{shell}/../../../bin/cockpit-bridge --packages")
        print(pages)
        assert "photosphere" in pages, "Cockpit does not list Photosphere"

    with subtest("watchdog: systemd uses the available hardware watchdog"):
        router.fail("systemctl is-failed --quiet systemd-modules-load.service")
        router.wait_until_succeeds("test -e /dev/watchdog0", timeout=60)
        ident = router.succeed("cat /sys/class/watchdog/watchdog0/identity").strip()
        assert "6300" in ident, f"expected the i6300ESB watchdog, got {ident!r}"
        router.wait_until_succeeds("grep -qx active /sys/class/watchdog/watchdog0/state", timeout=60)
        router.fail("lsmod | grep -q '^softdog'")

    with subtest("ntfy starts offline and preserves credentials and cached messages across restart"):
        router.wait_for_unit("ntfy-sh.service")
        router.wait_for_open_port(2586)
        router.succeed("podman container inspect helios-ntfy")
        router.fail("curl -fsS -m 10 -d unauthorized http://127.0.0.1:2586/flare")
        router.succeed("helios-ctl notify-test flare")
        router.succeed("systemctl restart ntfy-sh.service")
        router.wait_for_open_port(2586)
        router.succeed("helios-ctl notify-recent | grep -F 'This is a test flare notification from HeliOS.'")

    with subtest("miniupnpd starts first time (waits for the LAN VLANs)"):
        router.wait_for_unit("miniupnpd.service")
        restarts = router.succeed("systemctl show -p NRestarts --value miniupnpd.service").strip()
        assert restarts == "0", f"miniupnpd needed {restarts} restart(s) to come up"
        # The failure handler is loaded (OnFailure= references it) but must never have run
        ran = router.succeed("systemctl show -p ExecMainStartTimestampMonotonic --value 'helios-unit-failed@miniupnpd.service.service'").strip()
        assert ran in ("", "0"), f"helios-unit-failed ran for miniupnpd (started at {ran})"
        # ...and it never missed a LAN interface or its address. Its lines about "ext interface
        # wan" are fine: the WAN may still be coming up, and miniupnpd follows its address.
        lan_trouble = r"""error getting address for interface|interface "[^"]+" (has no|is down|is not configured)|can't parse "[^"]*" as a valid|Cannot get index for network interface"""
        journal = router.succeed("journalctl -b --no-pager -o cat -u miniupnpd.service")
        missed = [line for line in journal.splitlines() if re.search(lan_trouble, line)]
        assert not missed, f"miniupnpd started before its LAN interfaces were ready: {missed}"

    with subtest("WAN DHCP doesn't rename the router (ISP lease carries a hostname)"):
        assert router.succeed("hostname").strip() == "router"
        router.fail("journalctl -b --no-pager -o cat -u systemd-networkd.service | grep -qi 'could not set hostname'")

    with subtest("SQM: ifb4wan comes up without udev link warnings, also on restart"):
        router.wait_for_unit("helios-sqm.service")
        router.succeed("tc qdisc show dev ifb4wan | grep -q cake")
        # A QoS edit restarts helios-sqm, which deletes and re-adds ifb4wan
        router.succeed("systemctl restart helios-sqm.service")
        router.succeed("ip link show ifb4wan && udevadm settle")
        router.succeed("udevadm info /sys/class/net/ifb4wan | grep -q 'ID_NET_LINK_FILE=.*10-ifb.link'")
        router.fail("journalctl -b --no-pager -o cat -u systemd-udevd.service | grep -E 'ifb[0-9]*wan' | grep -Eqi 'could not set|failed to set'")

    with subtest("DHCP on trusted and iot"):
        trusted_ip = lease(trusted, "vlan20", "10.20.0")
        last = int(trusted_ip.split(".")[3])
        assert 100 <= last <= 250, f"trusted got {trusted_ip}, outside .100-.250"
        trusted.succeed("ip route show default | grep -q 'via 10.20.0.1 dev vlan20'")
        iot_ip = lease(iot, "vlan40", "10.40.0")
        iot.succeed("ip route show default | grep -q 'via 10.40.0.1 dev vlan40'")
        print(f"trusted={trusted_ip} iot={iot_ip}")

    with subtest("Only the requested AdGuard containers start and the provider tier resolves local names"):
        for tier in ("", "-lab"):
            router.wait_for_unit(f"adguardhome{tier}.service")
            router.succeed(f"podman container inspect helios-adguardhome{tier}")
        for tier in ("family", "kids", "strict", "public"):
            router.fail(f"podman container exists helios-adguardhome-{tier}")
        router.wait_for_unit("helios-dns-quad9.service")
        # No @server: dig takes resolv.conf's first nameserver, the router's own AdGuard
        router.wait_until_succeeds("dig +time=2 +tries=1 router.home.arpa | grep -q 'SERVER: 127.0.0.1#53'", timeout=30)
        query = "dig +time=2 +tries=1 +short router.home.arpa"
        trusted.wait_until_succeeds(f"{query} @10.20.0.1 | grep -qx 10.20.0.1", timeout=30)
        iot.wait_until_succeeds(f"{query} @192.0.2.1 | grep -qx 10.20.0.1", timeout=30)
        iot.succeed(f"{query} +tcp @10.40.0.1 | grep -qx 10.20.0.1")
        iot.fail(f"{query} -p 15301 @10.40.0.1")
        iot.succeed(f"{query} -p 5340 @10.40.0.1 | grep -qx 10.20.0.1")
        trusted.succeed(f"{query} -p 5320 +tcp @10.20.0.1 | grep -qx 10.20.0.1")
        iot.fail(f"{query} -p 5320 @10.40.0.1")
        iot.fail("nc -z -w 2 10.40.0.1 15401")
        iot.fail("nc -z -w 2 10.40.0.1 3040")
        trusted.succeed("curl -fsS --max-time 5 http://10.20.0.1:3040/ >/dev/null")
        router.succeed("systemctl stop adguardhome-lab.service")
        iot.fail(f"{query} @10.40.0.1")
        trusted.succeed(f"{query} @10.20.0.1 | grep -qx 10.20.0.1")
        router.succeed("systemctl start adguardhome-lab.service")
        router.succeed("systemctl stop helios-dns-quad9.service")
        trusted.fail(f"{query} @10.20.0.1")
        router.succeed("systemctl start helios-dns-quad9.service")

    with subtest("CUPS runs in Podman and accepts host queue administration"):
        router.wait_for_unit("cups.service")
        router.succeed("podman container inspect helios-cups")
        router.wait_until_succeeds("CUPS_SERVER=/run/cups/cups.sock lpstat -r | grep -qx 'scheduler is running'")
        router.succeed("CUPS_SERVER=/run/cups/cups.sock lpadmin -p smoke -E -v socket://192.0.2.1:9100 -m raw")
        router.succeed("CUPS_SERVER=/run/cups/cups.sock lpstat -p smoke")
        trusted.succeed("curl -fsS http://10.20.0.1:631/")
        router.fail("curl -kfsS https://127.0.0.1:631/admin/")
        router.succeed('curl -kfsS -u "print-admin:$(cat /var/lib/helios/cups-password)" https://127.0.0.1:631/admin/')
        iot.fail("nc -z -w 2 10.40.0.1 631")

    with subtest("CUPS filters can use the spool: a PDF goes through the real filter chain"):
        # The layout cupsd expects. Filters and backends run as cups:lp, so a
        # 0700 root:root spool or cache stops every job ("Permission denied").
        lp_gid = router.succeed("getent group lp | cut -d: -f3").strip()
        for path, want in [("/var/spool/cups", "710 0"), ("/var/spool/cups/tmp", "1770 0"),
                           ("/var/cache/cups", "770 0"), ("/var/lib/cups/ppd", "755 0")]:
            got = router.succeed(f"stat -c '%a %u %g' {path}").strip()
            assert got == f"{want} {lp_gid}", f"{path}: {got}"
        # An install made by an earlier version is corrected by tmpfiles.
        router.succeed("chown root:root /var/spool/cups /var/cache/cups && chmod 0700 /var/spool/cups /var/cache/cups")
        router.succeed("systemd-tmpfiles --create --prefix=/var/spool/cups --prefix=/var/cache/cups")
        router.succeed(f"test \"$(stat -c '%a %g' /var/spool/cups /var/cache/cups | tr '\\n' ' ')\" = '710 {lp_gid} 770 {lp_gid} '")

        cups = "CUPS_SERVER=/run/cups/cups.sock"
        router.succeed("systemctl start fake-printer.service")
        router.wait_until_succeeds("ss -ltnH 'sport = :9100' | grep -q 127.0.0.1")
        # Generic PCL needs PDF -> raster (ghostscript) -> rastertohp, run as cups:lp.
        router.succeed(f"{cups} lpadmin -p chain -E -v socket://127.0.0.1:9100 -m drv:///sample.drv/generpcl.ppd")
        job = router.succeed(f"{cups} lp -d chain /etc/helios-print-test.pdf").split()[3]
        try:
            router.wait_until_succeeds(f"{cups} lpstat -W completed -o chain | grep -q '^{job} '", timeout=180)
        except Exception:
            print(router.execute(f"{cups} lpstat -l -p chain; {cups} lpstat -l -o; journalctl -u cups --no-pager | tail -n 60")[1])
            raise
        router.succeed(f"{cups} lpstat -p chain | grep -q 'is idle'")
        router.succeed("test -s /var/lib/fake-printer.out")
        router.fail("journalctl -u cups --no-pager | grep -q 'Job.*Permission denied'")
        router.succeed(f"{cups} lpadmin -x chain")
        router.succeed("systemctl stop fake-printer.service")

    with subtest("CUPS device discovery runs without the failing driverless-fax backend"):
        router.succeed("CUPS_SERVER=/run/cups/cups.sock timeout 120 lpinfo -v")
        router.fail("journalctl -u cups --no-pager | grep -q driverless-fax")

    with subtest("internet through the router (NAT)"):
        isp.wait_for_unit("internet.service")
        isp.wait_for_open_port(80)
        # isp has no route to 10.0.0.0/8, so an answer proves masquerading
        isp.fail("ip route get 10.20.0.100 | grep -q via")
        trusted.succeed("curl -fsS --max-time 10 http://192.0.2.1/ | grep -q helios-test-internet")
        iot.succeed("curl -fsS --max-time 10 http://192.0.2.1/ | grep -q helios-test-internet")

    with subtest("isolation: iot cannot reach trusted, trusted reaches iot"):
        trusted.succeed(f"ping -c 2 -W 2 {iot_ip}")
        iot.fail(f"ping -c 2 -W 2 {trusted_ip}")

    with subtest("trap: a lone web-port hit is a knock, an admin port is critical"):
        # Start clean: earlier subtests poked trapped ports from iot too
        for s in ("trapped", "knocked", "knock_ports", "knock_two", "knock_rate", "knock_repeat", "knock_seen"):
            router.succeed(f"nft flush set inet heliopause {s}")
        trap = lambda kind, port: f"journalctl -k -o cat | grep -q 'heliopause-{kind}: .*SRC={iot_ip} .*DPT={port} '"
        iot.fail("nc -z -w 2 10.40.0.1 80")
        router.wait_until_succeeds(trap("knock", 80), timeout=10)
        router.fail(trap("trap", 80))
        # Logged at warning, where logwatch reads (it sends knocks to aurora, traps to flare)
        router.succeed(f"journalctl -k -p warning -o cat | grep -q 'heliopause-knock: .*SRC={iot_ip} .*DPT=80 '")
        router.fail(f"nft list set inet heliopause trapped | grep -qF {iot_ip}")
        iot.fail("nc -z -w 2 10.40.0.1 22")
        router.wait_until_succeeds(trap("trap", 22), timeout=10)
        router.succeed(f"journalctl -k -p warning -o cat | grep -q 'heliopause-trap: .*SRC={iot_ip} .*DPT=22 '")
        router.succeed(f"nft list set inet heliopause trapped | grep -qF {iot_ip}")

    with subtest("admin access: SSH from trusted only"):
        router.wait_for_unit("sshd.service")
        trusted.succeed("nc -z -w 5 10.20.0.1 22")
        iot.fail("nc -z -w 5 10.40.0.1 22")
        iot.fail("nc -z -w 5 10.20.0.1 22")

    with subtest("anti-spoofing comes before connection tracking"):
        # trusted opens a UDP flow to the internet; iot then sends a packet that
        # copies it (trusted's address and ports). Conntrack ignores the interface,
        # so with "established" accepted first the copy would reach the internet.
        isp.succeed("rm -f /tmp/udp.log; (timeout 60 python3 -u -c 'import socket\ns=socket.socket(socket.AF_INET,socket.SOCK_DGRAM)\ns.bind((\"192.0.2.1\",9000))\nwhile True:\n d,a=s.recvfrom(99); print(d.decode(),flush=True)' > /tmp/udp.log 2>&1 &)")
        time.sleep(1)
        send = "python3 -c 'import socket,sys\ns=socket.socket(socket.AF_INET,socket.SOCK_DGRAM)\ns.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1)\ns.bind((sys.argv[1],5000)); s.sendto(sys.argv[2].encode(),(\"192.0.2.1\",9000))'"
        trusted.succeed(f"{send} {trusted_ip} legit-flow")
        iot.succeed(f"ip addr add {trusted_ip}/32 dev vlan40")
        iot.succeed(f"{send} {trusted_ip} spoofed-flow")
        iot.succeed(f"ip addr del {trusted_ip}/32 dev vlan40")
        time.sleep(2)
        udp_seen = isp.succeed("cat /tmp/udp.log")
        assert "legit-flow" in udp_seen, f"trusted's own UDP flow didn't reach the internet: {udp_seen!r}"
        assert "spoofed-flow" not in udp_seen, "a spoofed packet rode trusted's open connection out of iot"

    with subtest("taking a permission away cuts connections that are already open"):
        # trusted reaches iot; open a TCP connection, then remove that rule live
        # (as a rebuild would): the next data from trusted must not get through
        iot.succeed("rm -f /tmp/tcp.log; (timeout 60 python3 -u -c 'import socket\ns=socket.socket(); s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1); s.bind((\"0.0.0.0\",7000)); s.listen(1)\nc,_=s.accept()\nfor l in c.makefile(): print(l.strip(),flush=True)' > /tmp/tcp.log 2>&1 &)")
        time.sleep(1)
        trusted.succeed(f"(timeout 30 python3 -u -c 'import socket,time\ns=socket.create_connection((\"{iot_ip}\",7000)); s.sendall(b\"before\\n\")\nwhile not __import__(\"os\").path.exists(\"/tmp/go\"): time.sleep(0.1)\ns.sendall(b\"after\\n\"); time.sleep(3)' >/dev/null 2>&1 &)")
        iot.wait_until_succeeds("grep -q before /tmp/tcp.log", timeout=15)
        # trusted's reach is one tagged rule per destination plus one for the rest
        handles = router.succeed("nft -a list chain inet heliopause forward | grep '^\\s*iifname \"trusted\" .*accept' | sed 's/.*# handle //'").split()
        assert handles, "trusted's reach rules not found"
        for handle in handles:
            router.succeed(f"nft delete rule inet heliopause forward handle {handle}")
        trusted.succeed("touch /tmp/go")
        time.sleep(3)
        assert "after" not in iot.succeed("cat /tmp/tcp.log"), "an open connection outlived the permission that allowed it"
        router.succeed("systemctl restart nftables.service")
        trusted.succeed(f"ping -c 2 -W 2 {iot_ip}")   # back as configured

    with subtest("ruleset contains the heliopause tables"):
        rules = router.succeed("nft list ruleset")
        assert "table inet heliopause {" in rules, "table inet heliopause missing"
        assert "table inet heliopause-nat {" in rules, "table inet heliopause-nat missing"
  '';
}
