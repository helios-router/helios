# Lagrange: interfaces and VLANs, the fixed points everything else sits on.
# Interfaces, VLANs, mDNS reflection, NTP. DHCP and local names: galileo.nix.
# Router-on-a-stick: one NIC trunked to a managed switch carries the WAN
# (modem on a switch port in VLAN helios.interfaces.wanVlan) and all LAN VLANs.
{ config, lib, pkgs, ... }:

let
  cfg = config.helios;
  I = cfg.internal;
  lans = I.byName;                 # state.json networks (Photosphere → Networks)
  hasRescue = cfg.interfaces.rescueMac != null;
  tzWanted = if cfg.timeZone != null then cfg.timeZone else (cfg.state.system.timeZone or null);
  tzOk = z: builtins.isString z && builtins.match "[A-Za-z_]+(/[A-Za-z0-9_+-]+){0,2}" z != null
    && builtins.pathExists "${pkgs.tzdata}/share/zoneinfo/${z}";
  tz = if tzOk tzWanted then tzWanted else "UTC";

  # Router ports (Photosphere → Hardware → This router's ports). With any port
  # mapped as access or trunk, the trunk NIC and those ports join a VLAN-aware
  # bridge, lan0, and the network interfaces sit on lan0 instead of trunk0.
  # With none, the layout is the plain router-on-a-stick one.
  ports = I.routerPorts;
  wanPort = lib.findFirst (p: p.mode == "wan") null ports;
  bridged = builtins.filter (p: p.mode == "access" || p.mode == "trunk") ports;
  useBridge = bridged != [ ];
  wanVlan = cfg.interfaces.wanVlan;
  wanOnTrunk = wanPort == null;           # modem behind the switch, as a VLAN on the trunk
  # A VLAN takes its parent's MAC, and networkd gives a bridge its own made-up
  # one, so moving wan between trunk0 and lan0 changed the MAC the modem sees, and
  # a cable modem stays bound to the old one until it is power-cycled. Pin it: the
  # trunk NIC's MAC on both layouts (or helios.interfaces.wanMac). lan0 takes the
  # trunk NIC's MAC too, so the LAN gateways keep theirs across layouts as well.
  trunkMac = lib.toLower cfg.interfaces.trunkMac;
  wanMac = if cfg.interfaces.wanMac != null then lib.toLower cfg.interfaces.wanMac
    else if wanOnTrunk then trunkMac else null;
  macLink = mac: lib.optionalAttrs (mac != null) { MACAddress = mac; };
  vlanIds = map I.vlanOf (lib.attrNames lans);
  tagged = ids: map (id: { VLAN = id; }) ids;
  portVlans = p:
    if p.mode == "access" then let id = I.vlanOf p.network; in [{ VLAN = id; PVID = id; EgressUntagged = id; }]
    else tagged (map I.vlanOf (I.portNets p) ++ lib.optional ((p.wan or false) && wanOnTrunk) wanVlan);
  # Rename by permanent MAC so names survive reboots and USB re-plugs;
  # switch-chip (DSA) ports keep their kernel names unless they're the WAN port.
  portLink = p:
    if p.match ? mac then { matchConfig.PermanentMACAddress = lib.toLower p.match.mac; linkConfig.Name = I.portIface p; }
    else { matchConfig.OriginalName = p.match.name; linkConfig.Name = I.portIface p; };
  # A router port mapped as WAN keeps its own MAC unless wanMac pins another
  portLinkFor = p: lib.recursiveUpdate (portLink p)
    (lib.optionalAttrs (p.mode == "wan") { linkConfig = macLink wanMac; });
in
{
  networking.hostName = cfg.hostName;
  # The time zone: site.nix helios.timeZone, else Photosphere's (state.json
  # system.timeZone), else UTC. A name tzdata doesn't know is ignored with a warning.
  time.timeZone = tz;
  warnings = lib.optional (tzWanted != null && tz != tzWanted) "helios time zone ${builtins.toJSON tzWanted} isn't a known zone (using UTC)";
  networking.useNetworkd = true;
  networking.useDHCP = false;
  systemd.network.enable = true;

  boot.kernel.sysctl = {
    "net.ipv4.conf.all.forwarding" = true;
    "net.ipv6.conf.all.forwarding" = true;
    # Hardening
    "net.ipv4.conf.all.rp_filter" = 2;              # loose: plays nice with Tailscale
    "net.ipv4.conf.default.rp_filter" = 2;
    "net.ipv4.conf.all.accept_redirects" = 0;
    "net.ipv4.conf.default.accept_redirects" = 0;
    "net.ipv6.conf.all.accept_redirects" = 0;
    "net.ipv6.conf.default.accept_redirects" = 0;
    "net.ipv4.conf.all.send_redirects" = 0;
    "net.ipv4.conf.all.accept_source_route" = 0;
    "net.ipv6.conf.all.accept_source_route" = 0;
    "net.ipv4.conf.all.log_martians" = 1;
    "net.ipv4.tcp_syncookies" = 1;
    "net.ipv4.icmp_echo_ignore_broadcasts" = 1;
    "kernel.dmesg_restrict" = 1;
    "kernel.kptr_restrict" = 2;
  };

  # ---------------------------------------------------------------- links
  # Names pinned by MAC so a USB NIC never swaps places with an onboard one
  systemd.network.links =
    { "10-trunk" = { matchConfig.PermanentMACAddress = cfg.interfaces.trunkMac; linkConfig.Name = "trunk0"; }; }
    // lib.optionalAttrs hasRescue {
      "10-rescue" = { matchConfig.PermanentMACAddress = cfg.interfaces.rescueMac; linkConfig.Name = "rescue0"; };
    }
    // lib.listToAttrs (map (p: lib.nameValuePair "11-port-${I.portIface p}" (portLinkFor p)) ports);

  systemd.network.netdevs =
    lib.optionalAttrs wanOnTrunk {
      "20-wan" = { netdevConfig = { Kind = "vlan"; Name = "wan"; MACAddress = wanMac; }; vlanConfig.Id = wanVlan; };
    }
    // lib.optionalAttrs useBridge {
      "15-lan0" = {
        netdevConfig = { Kind = "bridge"; Name = "lan0"; MACAddress = trunkMac; };
        bridgeConfig = { VLANFiltering = true; DefaultPVID = "none"; STP = false; };
      };
    }
    // lib.mapAttrs' (name: v: lib.nameValuePair "20-${name}" {
         netdevConfig = { Kind = "vlan"; Name = name; };
         vlanConfig.Id = v.vlan;
       }) lans;

  systemd.network.networks =
    {
      "30-trunk" = if useBridge then {
        matchConfig.Name = "trunk0";
        networkConfig = { Bridge = "lan0"; LinkLocalAddressing = "no"; };
        bridgeVLANs = tagged (vlanIds ++ lib.optional wanOnTrunk wanVlan);
        linkConfig.RequiredForOnline = "enslaved";
      } else {
        matchConfig.Name = "trunk0";
        vlan = lib.optional wanOnTrunk "wan" ++ lib.attrNames lans;
        networkConfig.LinkLocalAddressing = "no";
        linkConfig.RequiredForOnline = "carrier";
      };
      "40-wan" = {
        matchConfig.Name = "wan";
        # A rebuild that restarts networkd must not drop the internet: keep the
        # addresses and routes networkd learned (DHCP, RA, PD) when it stops, and
        # don't hand the lease back. Otherwise every apply re-runs DHCP with the
        # ISP, which can take a cable modem minutes.
        networkConfig = { DHCP = "yes"; IPv6AcceptRA = true; KeepConfiguration = "dynamic-on-stop"; };
        # The router's name is HeliOS's (helios.hostName), never the ISP's. A
        # lease carrying a hostname made networkd ask hostnamed to rename the
        # router, which is refused and logged "Could not set hostname: Access
        # denied" on every lease, including the renewal after an update.
        dhcpV4Config = { SendRelease = false; UseHostname = false; };
        dhcpV6Config = { WithoutRA = "solicit"; PrefixDelegationHint = "::/56"; SendRelease = false; UseHostname = false; };
        # Also set here: networkd applies a .network's MAC to a link that already
        # exists, which the netdev's doesn't (an upgrade or an apply keeps wan)
        linkConfig = { RequiredForOnline = "routable"; } // macLink wanMac;
      };
    }
    // lib.optionalAttrs useBridge {
      # The bridge itself carries every VLAN so the network interfaces on it see their traffic
      "31-lan0" = {
        matchConfig.Name = "lan0";
        vlan = lib.optional wanOnTrunk "wan" ++ lib.attrNames lans;
        bridgeVLANs = tagged (vlanIds ++ lib.optional wanOnTrunk wanVlan);
        networkConfig = { LinkLocalAddressing = "no"; ConfigureWithoutCarrier = true; };
        linkConfig = { RequiredForOnline = "carrier"; MACAddress = trunkMac; };
      };
    }
    // lib.listToAttrs (map (p: lib.nameValuePair "32-port-${I.portIface p}" {
         matchConfig.Name = I.portIface p;
         networkConfig = { Bridge = "lan0"; LinkLocalAddressing = "no"; ConfigureWithoutCarrier = true; };
         bridgeVLANs = portVlans p;
         linkConfig.RequiredForOnline = "no";
       }) bridged)
    // lib.optionalAttrs hasRescue {
      # Plug a laptop in here (give it .2/24) if the trunk NIC or the switch
      # ever dies — SSH in and fix things without the network.
      "35-rescue" = {
        matchConfig.Name = "rescue0";
        address = [ "${cfg.interfaces.rescueAddress}/24" ];
        networkConfig.ConfigureWithoutCarrier = true;
        linkConfig.RequiredForOnline = "no";
      };
    }
    // lib.mapAttrs' (name: v: lib.nameValuePair "50-${name}" {
         matchConfig.Name = name;
         address = [ "${v.prefix}.1/24" ];
         networkConfig = {
           ConfigureWithoutCarrier = true;
         } // lib.optionalAttrs (v.ipv6 != null) {
           DHCPPrefixDelegation = true;   # carve a /64 from the ISP's delegated prefix
           IPv6SendRA = true;             # SLAAC + advertise the router as DNS
         };
         dhcpPrefixDelegationConfig = lib.mkIf (v.ipv6 != null) { SubnetId = v.ipv6; };
         linkConfig.RequiredForOnline = "no";
       }) lans;

  # networkd never deletes a netdev whose file went away, and won't move a VLAN
  # that already exists onto a new parent. So when router ports switch the layout
  # between plain (VLANs on trunk0) and bridged (VLANs on lan0), the running
  # VLANs stay on the old parent and every network goes dark until a reboot.
  # On a layout change, drop the VLANs on the wrong parent (and an unused lan0),
  # then let networkd build them again where they belong.
  systemd.services.helios-net-layout = let
    parent = if useBridge then "lan0" else "trunk0";
    vlans = lib.optional wanOnTrunk "wan" ++ lib.attrNames lans;
  in {
    description = "HeliOS: move VLANs to the current interface layout";
    after = [ "systemd-networkd.service" ];
    wants = [ "systemd-networkd.service" ];
    wantedBy = [ "multi-user.target" ];
    restartTriggers = [ parent (lib.concatStringsSep "," vlans) ];
    path = [ pkgs.iproute2 pkgs.jq config.systemd.package ];
    serviceConfig = { Type = "oneshot"; RemainAfterExit = true; };
    script = ''
      changed=0
      for v in ${lib.escapeShellArgs vlans}; do
        cur=$(ip -j link show dev "$v" 2>/dev/null | jq -r '.[0].link // empty')
        if [ -n "$cur" ] && [ "$cur" != ${parent} ]; then
          echo "$v is on $cur, expected ${parent}: recreating it"
          ip link del dev "$v"
          changed=1
        fi
      done
      ${lib.optionalString (!useBridge) ''
        if ip link show dev lan0 >/dev/null 2>&1; then
          echo "lan0 is no longer used: removing it"
          ip link del dev lan0
          changed=1
        fi
      ''}
      if [ "$changed" = 1 ]; then
        networkctl reload
        networkctl reconfigure ${parent}
        # Kea's sockets stay on the deleted interfaces until it starts again
        # (its start waits for the new ones: modules/galileo.nix)
        systemctl try-restart --no-block kea-dhcp4-server.service
      fi
    '';
  };

  # Printer discovery and casting across networks with "mdns" access (all off when
  # state.json "mdnsReflection" is off: Firewall → App discovery). Reflecting
  # mDNS into a network leaks LAN names there. An empty allowInterfaces would mean
  # "every interface", so fall back to lo when no network opts in.
  services.avahi = let m = I.mdnsNetworks; in {
    enable = true;
    reflector = lib.length m > 1;
    allowInterfaces = if m == [ ] then [ "lo" ] else m;
  };

  # git: /etc/nixos is a git flake (nix needs git to read it, also for manual updates)
  environment.systemPackages = with pkgs; [ tcpdump nftables ethtool dnsutils wakeonlan git ];
  # helios-ctl update runs `nix flake update helios`
  nix.settings.experimental-features = [ "nix-command" "flakes" ];

  # NTP for the LAN
  services.chrony = {
    enable = true;
    extraConfig = lib.concatMapStrings (n: "allow ${cfg.internal.net n}\n") cfg.internal.names;
  };
}
