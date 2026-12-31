# Heliopause — the firewall, the edge of the solar system.
# Also carries Magnetosphere's enforcement rules (DNS hijack, anti-bypass),
# since nftables needs them in the same chains.
#
# Every rule below is generated from the networks in state.json and their
# access flags (see pkgs/networks.json for what each flag means). Nothing here
# knows a network by name.
{ config, lib, pkgs, ... }:

let
  cfg = config.helios;
  I = cfg.internal;
  net = I.net;
  where = I.where;

  quote = names: lib.concatMapStringsSep ", " (n: ''"${n}"'') names;
  # nft rejects an empty set, so a rule for "no networks" is simply left out
  on = names: rule: lib.optionalString (names != [ ]) ''iifname { ${quote names} } ${rule}'';
  lines = lib.concatStringsSep "\n          ";

  hs = I.on "remote";
  bl = lib.importJSON ../pkgs/blocklists.json;
  R = I.remote;   # Heliosphere's ways in (docs/heliosphere.md)
  hsIp = "10.60.0.2";
  proxyPorts = "{ ${toString R.proxy.socksPort}, ${toString R.proxy.httpPort} }";
  hsLan = lib.unique (lib.concatMap (m: lib.optionals R.${m}.enabled (builtins.filter (n: lib.elem n I.names) R.${m}.lan)) [ "tailscale" "wireguard" "openvpn" ]);
  ts = cfg.tailscale.enable;
  nonAdmin = where (a: !a.admin);
  filtered = lib.unique (where (a: a.filtered) ++ builtins.attrNames tierNetworks ++ lib.optional hs "ve-heliosphere");
  adminIfs = I.admins ++ [ "rescue0" ] ++ lib.optional ts "tailscale0";
  dnsTiers = I.dnsTiers;
  tierNetworks = I.dnsNetworkTiers;
  dnsNetworkPorts = I.dnsNetworkPorts;
  dnsProto = "meta l4proto { tcp, udp } th dport";
  dnsMatch = "${dnsProto} 53";
  networkTier = network: dnsTiers.${tierNetworks.${network} or "default"};
  tierPort = network: toString (networkTier network).dns;
  tierMatch = network: "${dnsProto} ${tierPort network} ct status dnat ct original proto-dst { 53, ${toString dnsNetworkPorts.${network}.dns} }";
  dnsAlias = network: ports: "fib daddr type local ${dnsProto} ${toString ports.dns} redirect to :${tierPort network}";
  webAlias = network: ports: lib.optionalString (ports ? web)
    "fib daddr type local tcp dport ${toString ports.web} redirect to :${toString (networkTier network).web}";
  aliases = renderAlias: lines (lib.mapAttrsToList renderAlias dnsNetworkPorts);
  tierRedirect = network: _: on [ network ] "${dnsMatch} redirect to :${tierPort network}";
  internet = where (a: a.internet) ++ lib.optional hs "ve-heliosphere";
  # Per-device DNS tiers (Devices → DNS tier) take precedence over the VLAN's tier:
  # matched by LAN interface and source MAC (IPv4 and IPv6), before the VLAN redirects.
  deviceDns = map (d: d // rec {
    port = toString dnsTiers.${d.tier}.dns;
    alias = toString dnsNetworkPorts.${d.iface}.dns;
    who = ''iifname "${d.iface}" ether saddr ${d.mac}'';
    # Every port-53 query goes to the device's tier when that tier filters, or the VLAN already hijacks DNS
    hijack = d.tier != "default" || lib.elem d.iface filtered;
    redirected = "ct status dnat ct original proto-dst { 53, ${alias} }";
  }) I.deviceDnsTiers;
  deviceNat = lines (lib.concatMap (d: [ "${d.who} fib daddr type local ${dnsProto} ${d.alias} redirect to :${d.port}" ]
    ++ lib.optional d.hijack "${d.who} ${dnsMatch} redirect to :${d.port}") deviceDns);
  # The device's own tier only, reached the way prerouting sends it. Anything else
  # aimed at a DNS listener (a query still riding a redirect from before the
  # override changed) is dropped, so the old tier stops answering at once.
  deviceIn = lib.concatMap (d: inp [ d.iface ] ("ether saddr ${d.mac} ${dnsProto} ${d.port}"
    + lib.optionalString (d.port != "53") " ${d.redirected}") "device DNS tier") deviceDns;
  deviceInDrop = lines (lib.concatMap (d: lib.optional (d.port != "53") "${d.who} ${dnsMatch} drop"
    ++ [ "${d.who} meta l4proto { tcp, udp } ${d.redirected} drop" ]) deviceDns);
  # Filtering tiers on a VLAN that doesn't filter get the same anti-bypass rules, for that device
  bypassDevices = builtins.filter (d: d.tier != "default" && !(lib.elem d.iface filtered)) deviceDns;
  onDevices = rule: lib.optionalString (bypassDevices != [ ])
    "iifname . ether saddr { ${lib.concatMapStringsSep ", " (d: ''"${d.iface}" . ${d.mac}'') bypassDevices} } ${rule}";
  # Filter every packet before DNAT, not just the first packet of a connection.
  # Matching ingress MAC also covers SLAAC/privacy addresses and changing prefixes.
  directDnsRules = lines (map (d:
    ''iifname "${d.vlan}" ether saddr ${lib.toLower d.mac} ${dnsProto} ${if d.directDns == "block-encrypted" then "{ 53, 853 }" else "53"} ct mark set ${revoked} drop'')
    (builtins.filter (d: lib.elem (d.directDns or "inherit") [ "block" "block-encrypted" ]) I.devices));
  # Port 53 on the router itself: VLANs with a tier only ever reach their tier's
  # port (prerouting), so a plain port-53 flow there predates a tier change
  plainDns = builtins.filter (n: !(tierNetworks ? ${n})) nonAdmin;

  # ------------------------------------------------------------ revocation
  # Every rule that accepts a connection tags it (conntrack mark) with a hash of
  # the rule itself. Replies pass only while their tag is still one of this
  # ruleset's, so when an Apply takes a permission away, the rule (and its tag)
  # is gone and the other side's packets stop too, at once, while connections
  # whose rule didn't change carry on untouched. Each packet the opening side
  # sends is first marked "revoked", then re-tagged by whichever rule still
  # allows it: a change no rule text shows (a device forgotten, or paused by MAC)
  # takes the connection's replies away as soon as that side sends anything.
  # ICMP errors about a connection ("related") pass only along its own path.
  tagOf = text: "0x8" + builtins.substring 0 7 (builtins.hashString "sha256" text);
  revoked = "0x7fffffff";     # never a tag (tags start at 0x80000000)
  # Every interface traffic can be forwarded to, for rules that name only where it comes from
  allIfs = lib.unique (I.ifaces ++ [ "rescue0" ]);
  policyPaths = import ./firewall-policy.nix { inherit lib I; inherit (cfg) state; };
  pathPolicy = iif: oif: (policyPaths.${iif} or { }).${oif} or [ ];
  pathSalt = iif: oif: lib.optionalString (pathPolicy iif oif != [ ])
    (" policy " + builtins.toJSON (pathPolicy iif oif));
  # A forward rule from one interface to another, tagged
  fwdWithSalt = salt: iif: oif: match: comment: rec {
    inherit iif oif;
    tag = tagOf "forward ${iif}>${oif} ${match}${salt}";
    line = ''iifname "${iif}" oifname "${oif}" ${match} ct mark set ${tag} accept   # ${comment}'';
  };
  fwd = iif: oif: fwdWithSalt (pathSalt iif oif) iif oif;
  # Render logging separately so reaching the log limit never changes the verdict.
  userFwd = lib.concatLists (lib.mapAttrsToList (iif: paths:
    lib.concatLists (lib.mapAttrsToList (oif: path: map (rule:
      let match = ''iifname "${iif}" oifname "${oif}" ${rule.match}'';
          logging = lib.optionalString (rule.logId != null)
            ''${match} ct state new limit rate 5/second log prefix "heliopause-rule ${builtins.substring 0 40 rule.logId}: "'';
          verdict = if rule.action == "allow" then fwd iif oif rule.match "custom policy"
            else { inherit iif oif; tag = null; line = "${match} drop"; };
      in verdict // { line = lines (lib.optional (logging != "") logging ++ [ verdict.line ]); }
    ) path) (builtins.removeAttrs paths [ "__router" ]))
  ) policyPaths);
  # From one interface to anywhere: one rule per known destination, and one for
  # the rest (no ICMP errors for those: their path isn't known)
  fwdAll = iif: comment: map (o: fwd iif o "" comment) (lib.remove iif allIfs)
    ++ lib.optional (pathPolicy iif iif != [ ]) (fwd iif iif "" comment)
    ++ [ rec { inherit iif; oif = null; tag = tagOf "forward ${iif}>*${pathSalt iif iif}";
      line = ''iifname "${iif}" ${lib.optionalString (pathPolicy iif iif != [ ]) ''oifname != "${iif}"''} ct mark set ${tag} accept   # ${comment}''; } ];
  # An input rule (to the router itself), one per interface, tagged
  inp = names: match: comment: map (n: rec {
    iif = n;
    tag = tagOf "input ${n} ${match}${pathSalt n "__router"}";
    line = ''iifname "${n}" ${match} ct mark set ${tag} accept   # ${comment}'';
  }) names;
  # A router Allow exempts a packet from subsequent custom blocks, but does
  # not grant access that the existing input rules would otherwise deny.
  userInput = lines (lib.concatMap (n: lib.concatMap (rule:
    let match = ''iifname "${n}" ${rule.match}'';
    in lib.optional (rule.logId != null)
      ''${match} ct state new limit rate 5/second log prefix "heliopause-rule ${builtins.substring 0 40 rule.logId}: "''
    ++ [ "${match} ${if rule.action == "allow" then "return" else "drop"}" ])
    (pathPolicy n "__router")) (builtins.attrNames policyPaths));
  render = rules: lines (map (r: r.line) rules);
  icmpTag = tagOf "input icmp";
  # The router's own connections, by the interface they leave on (for ICMP errors back)
  localTags = map (o: { oif = o; tag = tagOf "output ${o}"; }) allIfs;

  # Who may open connections to whom
  reachFwd = lib.concatMap (n:
    let r = n.access.reach; in
    if r == "all" then fwdAll n.name "${n.name} reaches every network"
    else map (t: fwd n.name t "" "reach") r) I.networks;

  # Media servers (state.json "mediaServer" on a device): media devices allowed to
  # use this server (their "mediaServers" list, or all servers when they have
  # none), plus the networks the server lists, may reach its ports.
  portSet = ps: "{ ${lib.concatMapStringsSep ", " toString ps} }";
  mediaFwd = lib.concatMap (d:
    let
      m = d.mediaServer;
      dst = lib.optional ((m.tcp or [ ]) != [ ]) "ip daddr ${d.ip} tcp dport ${portSet m.tcp}"
        ++ lib.optional ((m.udp or [ ]) != [ ]) "ip daddr ${d.ip} udp dport ${portSet m.udp}";
      nets = builtins.filter (n: lib.elem n I.names) (m.networks or [ ]);
      clients = builtins.filter (c: isMediaClient c && ((c.mediaServers or null) == null || lib.elem d.name c.mediaServers)) I.withIp;
      clientNets = lib.unique (map (c: c.vlan) clients);
      ipsOn = v: map (c: c.ip) (builtins.filter (c: c.vlan == v) clients);
    in
      lib.concatMap (v: map (r: fwd v d.vlan "ip saddr { ${lib.concatStringsSep ", " (ipsOn v)} } ${r}" d.name) dst) clientNets
      ++ lib.concatMap (n: map (r: fwd n d.vlan r d.name) dst) nets)
    I.mediaServers;
  mediaNets = lib.unique (map (d: d.vlan) (builtins.filter isMediaClient I.withIp));
  castFwd = lib.concatMap (c: map (m: fwd c m "ip daddr @media_clients" "casting to TVs") mediaNets) (where (a: a.cast));

  # Unnamed devices are restricted on networks with "quarantine" until you name
  # them. Matched by MAC (covers IPv4 and IPv6). Needs state.json
  # "restrictUnnamed": true (Photosphere → Devices) AND a named device on an admin
  # network, so neither a fresh install nor an upgrade locks its owner out;
  # Tailscale and the rescue port are never affected.
  armed = (cfg.state.restrictUnnamed or false)
    && builtins.any (d: (I.byName.${d.vlan}.access.admin or false)) I.devices;
  qNets = lib.optionals armed (where (a: a.quarantine or false));
  knownMacs = lib.unique (map (d: lib.toLower d.mac) I.devices);
  macElems = lib.optionalString (knownMacs != [ ]) "elements = { ${lib.concatStringsSep ", " knownMacs} }";
  blockedMacs = lib.unique (map (d: lib.toLower d.mac) (builtins.filter (d: d.blocked or false) I.devices));
  unknown = rule: on qNets "ether saddr != @known_macs ${rule}";

  isMediaClient = d: (d.media or false) && !(I.byName.${d.vlan}.access.admin or true);
  rescue = cfg.interfaces.rescueAddress;
  # Numeric: the ruleset is checked at build time, where the account doesn't exist
  caddyUid = let u = config.users.users.caddy.uid or null; in if u != null then u else config.ids.uids.caddy;
  rescueNet = "${lib.concatStringsSep "." (lib.take 3 (lib.splitString "." rescue))}.0/24";
  # Networks whose devices may open ports with UPnP / NAT-PMP (voyager.nix)
  upnpNets = lib.optionals ((cfg.state.upnp or { }).enabled or true)
    (builtins.filter (n: I.byName.${n}.role != "mgmt") (where (a: a.upnp)));
  # Keep manual NAT distinguishable even after its rule is removed. A label
  # survives the usual forward-chain reset of the connection mark.
  manualLabel = "0x1";
  sourceRestriction = m: lib.optionalString (m ? sourceEntries)
    " ct original ip saddr ${set m.sourceEntries}";
  manualFwd = map (m: fwd "wan" m.network
    "ct label & ${manualLabel} == ${manualLabel} ct status dnat ip daddr ${m.ip} ${m.proto} dport ${toString m.devicePort} ct original proto-dst ${toString m.publicPort}${sourceRestriction m}"
    "manual port forward") I.manualMappings;
  # A restricted reserved port is never handed to another WAN listener or UPnP
  # when its source fails. Check before DNAT on every original packet.
  manualGuard = lines (map (m: ''iifname "wan" meta nfproto ipv4 fib daddr type local ${m.proto} dport ${toString m.publicPort} ip saddr != ${set m.sourceEntries} drop'')
    (builtins.filter (m: m ? sourceEntries) I.manualMappings));
  manualNat = lines (map (m: ''iifname "wan" meta nfproto ipv4 fib daddr type local ${m.proto} dport ${toString m.publicPort}${sourceRestriction m} ct label set ${manualLabel} dnat ip to ${m.ip}:${toString m.devicePort}'') I.manualMappings);
  reservedForward = "meta nfproto ipv4 meta l4proto { tcp, udp } ct status dnat ct original proto-dst ${set (map toString I.manualPublicPorts)}";
  sw = cfg.solarWind;
  # The trap (set "trapped" below) drops every one of these from a non-admin
  # network; only how loudly it reports differs. Real admin ports: critical at
  # once. Web ports, which a phone or tablet may try on its gateway by itself
  # (an app's connectivity check or discovery, someone typing the router's
  # address): a lone hit is only a knock (Solar Wind's aurora topic, not flare).
  adminTrapPorts = [ 22 23 2222 8080 8090 9090 ] ++ lib.optional (I.on "notifications") sw.port;
  knockPorts = [ 80 443 ] ++ map (tier: tier.web) (builtins.attrValues I.adguardTiers)
    ++ lib.mapAttrsToList (_: ports: ports.web) (lib.filterAttrs (_: ports: ports ? web) dnsNetworkPorts);
  csv = ports: lib.concatMapStringsSep ", " toString (lib.unique ports);
  trapPorts = csv (adminTrapPorts ++ knockPorts);
  # A knock turns critical (logged "heliopause-trap: ") when, within the hour,
  # the device tries a third distinct trapped port (a sweep; http + https of the
  # same address is only two). More than knockBurst connection attempts on the
  # web ports in a row (more than knockBurst an hour, sustained) is usually an
  # app retrying in the background: one more knock, "heliopause-knock: repeated ",
  # and the device stays out of @trapped, so a try on an admin port or a sweep
  # in the same hour still alerts.
  knockBurst = 10;
  trapRules = [
    ''tcp dport { ${csv adminTrapPorts} } ip saddr != @trapped add @trapped { ip saddr } log prefix "heliopause-trap: " level warn''
    "tcp dport { ${csv knockPorts} } ip saddr . tcp sport != @knock_seen jump trap_knock"
  ];

  # Every accepting rule, in chain order
  quarantineFwd = map (n: fwdWithSalt (lib.optionalString (pathPolicy n "wan" != [ ]) " quarantine")
    n "wan" "" "unnamed device: internet") (builtins.filter (n: I.byName.${n}.access.internet) qNets);
  forwardRules = lib.optionals ts (fwdAll "tailscale0" "you over Tailscale reach every network")
    ++ reachFwd
    # Port forwards opened by UPnP/NAT-PMP: only to networks that may ask
    # (miniupnpd only maps for "upnp" networks), so a stray DNAT rule can't open
    # an admin network to the internet
    ++ map (n: fwd "wan" n "ct status dnat" "UPnP / NAT-PMP port forward") upnpNets
    # Remote access: the WireGuard / OpenVPN ports (heliopause-nat below)
    ++ lib.optional (hs && (R.wireguard.enabled || R.openvpn.enabled)) (fwd "wan" "ve-heliosphere" "ip daddr ${hsIp} ct status dnat" "remote access ports")
    # Remote access clients may reach the home networks their way in allows
    ++ lib.optionals hs (map (l: fwd "ve-heliosphere" l "" "remote access to a home network") hsLan)
    # Remote access proxy for chosen networks (never offered on the WAN: it isn't encrypted)
    ++ lib.optionals (hs && R.proxy.enabled) (map (n: fwd n "ve-heliosphere" "ip daddr ${hsIp} tcp dport ${proxyPorts}" "remote access proxy")
      (builtins.filter (n: lib.elem n I.names) R.proxy.networks))
    # Pinholes: media servers, and casting to media devices
    ++ mediaFwd ++ castFwd
    # Internet access; anything not allowed above never crosses networks
    ++ map (n: fwd n "wan" "" "internet") internet;
  allFwd = quarantineFwd ++ builtins.filter (r: r.tag != null) userFwd ++ manualFwd ++ forwardRules;
  fwdTags = lib.unique (map (r: r.tag) allFwd);
  # An ICMP error about a connection travels its path, either way
  fwdRelated = lib.unique (lib.concatMap (r: [ ''${r.tag} . "${r.oif}" . "${r.iif}"'' ''${r.tag} . "${r.iif}" . "${r.oif}"'' ])
    (builtins.filter (r: r.oif != null) allFwd));

  quarantineIn = lib.concatMap (n: inp [ n ] "meta l4proto { tcp, udp } th dport 53" "unnamed device: DNS"
    ++ lib.optionals (tierNetworks ? ${n}) (inp [ n ] (tierMatch n) "unnamed device: tier DNS")
    ++ inp [ n ] "udp dport { 67, 123, 547 }" "unnamed device: DHCP, NTP") qNets;
  radiusRules = lib.optionals cfg.radius.enable (lib.concatMap (address:
    inp [ cfg.radius.managementNetwork ] "ip saddr ${address} ip daddr ${I.gw cfg.radius.managementNetwork} udp dport 1812" "RADIUS AP")
    (builtins.attrNames cfg.radius.clients));
  inputRules = radiusRules ++ inp [ "wan" ] "udp dport 546" "DHCPv6-PD"
    ++ inp adminIfs "" "admin"
    ++ inp (plainDns ++ lib.optional hs "ve-heliosphere") "meta l4proto { tcp, udp } th dport 53" "DNS"
    ++ lib.concatMap (n: inp [ n ] (tierMatch n) "tier DNS") (builtins.attrNames tierNetworks)
    ++ inp nonAdmin "udp dport { 67, 123 }" "DHCP, NTP"
    ++ inp (where (a: !a.admin && a.printing)) "tcp dport 631" "printing"
    ++ inp (where (a: !a.admin && a.upnp)) "udp dport { 1900, 5351 }" "UPnP SSDP, NAT-PMP"
    ++ inp (where (a: !a.admin && a.upnp)) "tcp dport 5000" "miniupnpd control"
    ++ inp (builtins.filter (n: !I.byName.${n}.access.admin) I.mdnsNetworks) "udp dport 5353" "mDNS"
    ++ lib.concatMap (r: inp r.networks "udp dport ${toString r.port}" "discovery relay") (I.discoveryRelayPorts or [ ])
    ++ inp (builtins.filter (n: !I.byName.${n}.access.admin) (I.nutServerNets or [ ])) "tcp dport 3493" "UPS status for other machines (NUT)"
    ++ lib.optionals ts (inp [ "wan" ] "udp dport 41641" "Tailscale direct");
  allIn = quarantineIn ++ deviceIn ++ inputRules;
  inTags = lib.unique ([ icmpTag ] ++ map (r: r.tag) allIn);
  inRelated = lib.unique (map (r: ''${r.tag} . "${r.iif}"'') allIn ++ map (l: ''${l.tag} . "${l.oif}"'') localTags);
  set = elems: "{ ${lib.concatStringsSep ", " elems} }";
in
{
  networking.firewall.enable = false;
  networking.nftables = {
    enable = true;
    ruleset = ''
      table inet heliopause {
        # Public DNS / DoH resolvers filtered networks must not reach directly
        set doh_v4 { type ipv4_addr; flags interval; elements = { ${lib.concatStringsSep ", " bl.doh_v4} } }
        # Cloudflare WARP endpoints (verify current ranges before relying on this)
        set warp_v4 { type ipv4_addr; flags interval; elements = { ${lib.concatStringsSep ", " bl.warp_v4} } }
        set doh_v6 { type ipv6_addr; flags interval; elements = { ${lib.concatStringsSep ", " bl.doh_v6} } }
        set warp_v6 { type ipv6_addr; flags interval; elements = { ${lib.concatStringsSep ", " bl.warp_v6} } }
        # From state.json: devices marked "media" (TVs) — may reach media servers, may be cast to
        set media_clients { type ipv4_addr; ${I.nftElems (I.ipsWhere isMediaClient)} }
        # From state.json: devices cut off entirely ("blocked"). Photosphere's
        # Pause button also adds/removes elements live.
        set cutoff { type ipv4_addr; ${I.nftElems (I.ipsWhere (d: d.blocked or false))} }
        # The same devices by MAC, so a paused device can't carry on over IPv6 (SLAAC)
        set cutoff_mac { type ether_addr; ${lib.optionalString (blockedMacs != [ ]) "elements = { ${lib.concatStringsSep ", " blockedMacs} }"} }
        # Trap: anything on a non-admin network poking the router's admin or web
        # ports is dropped. Critical hits are logged once per hour per device
        # ("heliopause-trap:" → logwatch → Solar Wind flare); a lone web-port
        # hit is a knock ("heliopause-knock:", once per device and port per
        # hour, and once more for repeated tries → logwatch → aurora, the
        # informational topic). DNS/DHCP keep working.
        set trapped { type ipv4_addr; flags timeout; timeout 1h; }
        # Connection attempts already counted: a SYN that gets no answer is sent
        # again from the same source port, and that is still one attempt
        set knock_seen { type ipv4_addr . inet_service; flags timeout; timeout 3m; size 65536; }
        set knocked { type ipv4_addr; flags timeout; timeout 1h; }
        set knock_ports { type ipv4_addr . inet_service; flags timeout; timeout 1h; size 65536; }
        set knock_two { type ipv4_addr; flags timeout; timeout 1h; }        # knocked on two distinct ports
        set knock_rate { type ipv4_addr; flags dynamic, timeout; timeout 1h; size 65536; }
        set knock_repeat { type ipv4_addr; flags timeout; timeout 1h; }     # reported for repeated tries
        # Named devices (state.json); anything else on a "quarantine" network is restricted
        set known_macs { type ether_addr; ${macElems} }

        # Unnamed devices: DHCP, DNS and NTP from the router, nothing else (admin
        # ports hit the trap like on any other network)
        chain quarantine_in {
          ${render quarantineIn}
          ${lines trapRules}
          drop
        }
        # One new connection attempt on a web port (the caller drops the packet)
        chain trap_knock {
          add @knock_seen { ip saddr . tcp sport }
          ip saddr @trapped return
          ip saddr . tcp dport != @knock_ports ip saddr @knock_two add @trapped { ip saddr } log prefix "heliopause-trap: " level warn return
          ip saddr . tcp dport != @knock_ports ip saddr @knocked add @knock_two { ip saddr }
          # No return: the port must still be recorded below, or its next try looks like a new one
          update @knock_rate { ip saddr limit rate over ${toString knockBurst}/hour burst ${toString knockBurst} packets } ip saddr != @knock_repeat add @knock_repeat { ip saddr } log prefix "heliopause-knock: repeated " level warn
          ip saddr . tcp dport != @knock_ports log prefix "heliopause-knock: " level warn
          add @knocked { ip saddr }
          add @knock_ports { ip saddr . tcp dport }
        }
        # Unnamed devices: filtered internet only (where the network has internet), never other networks
        chain quarantine_fwd {
          meta l4proto { tcp, udp } th dport 853 reject
          ip daddr @doh_v4 reject
          ip daddr @warp_v4 reject
          ip6 daddr @doh_v6 reject
          ip6 daddr @warp_v6 reject
          udp dport 2408 reject
          ${render quarantineFwd}
          drop
        }

        ${lib.optionalString (manualGuard != "") ''
        chain manual_source_guard {
          type filter hook prerouting priority dstnat - 15; policy accept;
          ${manualGuard}
        }
        ''}
        chain direct_dns {
          type filter hook prerouting priority dstnat - 20; policy accept;
          ${directDnsRules}
        }
        chain router_policy {
          ${userInput}
        }
        chain input {
          type filter hook input priority filter; policy drop;
          iif lo accept
          # The rescue address only answers on the rescue port itself — otherwise
          # Linux would accept it from any VLAN and expose password SSH there.
          ip daddr ${rescue} iifname != "rescue0" drop
          # ...and the rescue subnet only ever comes from the rescue port: Caddy and
          # PAM skip the second factor for it by source address (gate.nix, airlock.nix)
          ip saddr ${rescueNet} iifname != "rescue0" drop
          # Non-admin networks only send from their own addresses (0.0.0.0: a DHCP
          # request before the device has one; IPv6: what the router routes back
          # there, link-local included; ICMPv6 left alone for neighbour discovery)
          ${lines (map (n: ''iifname "${n}" ip saddr != { ${net n}, 0.0.0.0 } drop'') nonAdmin)}
          ${on nonAdmin "meta nfproto ipv6 meta l4proto != ipv6-icmp fib saddr . iif oif missing drop"}
          # Replies to the router's own connections pass. Packets a client sends on
          # an open connection go through the rules below again (and the router's
          # answers are checked in "output"), so taking a network's admin access
          # away also cuts its open SSH / Cockpit sessions, both ways.
          ct state invalid drop
          # ICMP errors about a connection only from where that connection goes
          ct state related ct mark . iifname ${set inRelated} accept
          ct state related drop
          ct direction reply ct state established accept
          ct direction original ct mark set ${revoked}
          iifname "wan" icmp type echo-request limit rate over 10/second drop
          meta l4proto { icmp, ipv6-icmp } ct mark set ${icmpTag} accept
          ${lib.optionalString cfg.radius.enable ''
            ${render radiusRules}
            udp dport { 1812, 1813 } drop
          ''}
          ${unknown "jump quarantine_in   # not named yet"}
          ${lines (map (on nonAdmin) trapRules)}
          ${on nonAdmin "tcp dport { ${trapPorts} } drop"}
          jump router_policy
          ${render deviceIn}
          ${deviceInDrop}
          ${render inputRules}
        }

        chain output {
          type filter hook output priority filter; policy accept;
          ${lib.optionalString (I.on "gate") ''
          # Sign-in gate: Cockpit listens on localhost behind Caddy and believes the
          # client address Caddy sends (X-Forwarded-For, for the rescue-port rule).
          # Only Caddy (and root) may connect, so no local service account can skip
          # the gate or claim to be on the rescue port.
          oifname "lo" tcp dport ${toString I.gate.cockpitPort} meta skuid != { 0, ${toString caddyUid} } reject with tcp reset''}
          # The router's own connections, tagged by where they leave (ICMP errors back)
          ct state new ct mark set oifname map { ${lib.concatMapStringsSep ", " (l: ''"${l.oif}" : ${l.tag}'') localTags} }
          # The router's answers on connections a network may no longer open (admin
          # access taken away): nothing more, not even what the router was sending
          oifname != "lo" ct direction reply ct state established ct mark != ${set ([ "0x0" ] ++ inTags)} drop
        }
        chain forward {
          type filter hook forward priority filter; policy drop;
          # Blocked devices first, so pausing one also kills its open connections
          # (by MAC, for IPv6: the connection's replies stop once the device sends anything)
          ip saddr @cutoff ct mark set ${revoked} reject
          ether saddr @cutoff_mac ct mark set ${revoked} reject
          ip daddr @cutoff drop

          # Anti-spoofing, before connection tracking: conntrack matches a packet by
          # addresses and ports only, not the interface it came in on, so a spoofed
          # packet copying another network's open connection would otherwise pass
          # as "established". A non-admin network may only send from its own subnet
          # (IPv4), or from a prefix the router routes to it (IPv6: SLAAC prefixes
          # come from the ISP, so the routing table is the source of truth).
          ${lines (map (n: ''iifname "${n}" ip saddr != ${net n} drop'') nonAdmin)}
          ${on nonAdmin "meta nfproto ipv6 fib saddr . iif oif missing drop"}
          ip saddr ${rescueNet} iifname != "rescue0" drop
          ${lib.optionalString hs ''iifname "ve-heliosphere" ip saddr != 10.60.0.2 drop''}
          # Remote access is IPv4-only, and its filtering (inside the container too) only knows IPv4
          ${lib.optionalString hs ''iifname "ve-heliosphere" meta nfproto ipv6 drop''}

          # The side that opened a connection goes through the rules below on every
          # packet, and replies pass only while the rule that allowed the connection
          # is still in this ruleset (its tag, see "revocation" above), so a policy
          # change (reach, internet, quarantine, a port forward, remote access)
          # applies to connections that are already open, in both directions.
          ct state invalid drop
          # A dynamic mapping obtained during Apply cannot use a reserved
          # public port, including replies carrying an older UPnP tag.
          ${lib.optionalString (I.manualPublicPorts != [ ]) ''
          iifname "wan" ct direction original ${reservedForward} jump manual_port_owner
          oifname "wan" ct direction reply ${reservedForward} jump manual_port_owner
          ''}
          # ICMP errors about a connection only along that connection's path: a
          # forged one quoting another network's connection doesn't cross over
          ${lib.optionalString (fwdRelated != [ ]) "ct state related ct mark . iifname . oifname ${set fwdRelated} accept"}
          ct state related drop
          ct direction reply ct state established ct mark ${set ([ "0x0" ] ++ fwdTags)} accept
          ct direction reply ct state established drop
          ct direction original ct mark set ${revoked}

          # Devices not named yet on "quarantine" networks
          ${unknown "jump quarantine_fwd"}

          # Magnetosphere anti-bypass for filtered networks: DoT, direct DoH, WARP
          ${on filtered "meta l4proto { tcp, udp } th dport 853 reject"}
          ${on filtered "ip daddr @doh_v4 reject"}
          ${on filtered "ip daddr @warp_v4 reject"}
          ${on filtered "ip6 daddr @doh_v6 reject"}
          ${on filtered "ip6 daddr @warp_v6 reject"}
          ${on filtered "udp dport 2408 reject"}
          ${onDevices "meta l4proto { tcp, udp } th dport 853 reject"}
          ${onDevices "ip daddr @doh_v4 reject"}
          ${onDevices "ip daddr @warp_v4 reject"}
          ${onDevices "ip6 daddr @doh_v6 reject"}
          ${onDevices "ip6 daddr @warp_v6 reject"}
          ${onDevices "udp dport 2408 reject"}

          ${render userFwd}
          ${render manualFwd}
          iifname "wan" ct label & ${manualLabel} == ${manualLabel} drop
          ${render forwardRules}
        }
        ${lib.optionalString (I.manualPublicPorts != [ ]) ''
        chain manual_port_owner {
          ${lines (map (m: "ct label & ${manualLabel} == ${manualLabel} meta l4proto ${m.proto} ct original proto-dst ${toString m.publicPort}${sourceRestriction m} return") I.manualMappings)}
          drop
        }
        ''}
      }

      table inet heliopause-nat {
        set known_macs { type ether_addr; ${macElems} }
        ${lib.optionalString (I.manualMappings != [ ]) ''
        chain manual_prerouting {
          type nat hook prerouting priority dstnat - 10;
          ${manualNat}
        }
        ''}
        chain prerouting {
          type nat hook prerouting priority dstnat;
          # Device DNS tiers first, then published VLAN ports (client addresses preserved, tier listeners reused).
          ${deviceNat}
          ${aliases (network: ports: on [ network ] (dnsAlias network ports))}
          ${aliases (network: ports: lib.optionalString (ports ? web) (on adminIfs (webAlias network ports)))}
          # Magnetosphere: hijack hard-coded DNS on filtered networks (and from unnamed devices) back to AdGuard
          ${lib.concatStringsSep "\n" (lib.mapAttrsToList tierRedirect tierNetworks)}
          ${unknown "${dnsMatch} redirect to :53"}
          ${on filtered "${dnsMatch} redirect to :53"}
          # Remote access: WireGuard / OpenVPN ports on the WAN go to Heliosphere (the proxy is LAN-only)
          ${lib.optionalString (hs && R.wireguard.enabled) ''iifname "wan" udp dport ${toString R.wireguard.port} dnat ip to ${hsIp}   # WireGuard''}
          ${lib.optionalString (hs && R.openvpn.enabled) ''iifname "wan" ${R.openvpn.proto} dport ${toString R.openvpn.port} dnat ip to ${hsIp}   # OpenVPN''}
          # Gadgets get their time from the router, whatever server they hard-code
          ${on (where (a: a.forceNtp)) "udp dport 123 redirect to :123"}
        }
        chain output {
          type nat hook output priority dstnat;
          ${aliases dnsAlias}
          ${aliases webAlias}
        }
        chain postrouting {
          type nat hook postrouting priority srcnat;
          oifname "wan" meta nfproto ipv4 masquerade
          ${lib.optionalString ts ''iifname "tailscale0" oifname "wan" meta nfproto ipv6 masquerade   # exit-node IPv6''}
        }
      }
    '';
  };
}
