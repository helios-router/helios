# Validate the saved policy and resolve selectors to the routed paths Heliopause
# can see. Each path carries its ordered packet matches for conntrack revocation.
{ lib, I, state }:

let
  policy = state.firewall or { };
  A = import ./firewall-addresses.nix { inherit lib state; };
  isAddress = e: lib.elem (e.type or null) [ "address" "addressObject" ];
  catalog = lib.importJSON ../pkgs/firewall-catalog.json;
  rules = policy.rules or [ ];
  services = catalog.services ++ (policy.services or [ ]);
  groups = catalog.groups ++ (policy.groups or [ ]);
  ids = map (item: item.id);
  indexed = list: lib.listToAttrs (map (item: lib.nameValuePair item.id item) list);
  byService = indexed services;
  groupIds = ids groups;
  managed = builtins.filter (n: n.role != "mgmt") I.networks;
  names = map (n: n.name) managed;
  devices = builtins.filter (d: lib.elem d.vlan names) I.withIp;
  macOf = d: lib.toLower d.mac;
  unique = values: lib.length (lib.unique values) == lib.length values;
  safeId = value: builtins.isString value && builtins.match "[a-z][a-z0-9-]{0,63}" value != null
    && !(lib.elem value [ "any" "custom" ]);
  safeName = value: builtins.isString value && builtins.stringLength value <= 400
    && builtins.match ".*[^[:space:]].*" value != null;
  safeObject = item: builtins.isAttrs item && safeId (item.id or null) && safeName (item.name or null);
  matches = regex: value: if builtins.isString value then builtins.match regex value else null;
  portBounds = value:
    let parts = matches "([1-9][0-9]{0,4})(-([1-9][0-9]{0,4}))?" value;
    in parts != null && (
      let low = lib.toInt (builtins.elemAt parts 0);
          highText = builtins.elemAt parts 2;
          high = if highText == null then low else lib.toInt highText;
      in low <= high && high <= 65535);
  safeEntries = entries: builtins.isList entries && entries != [ ] && lib.length entries <= 32
    && builtins.all (entry: builtins.isAttrs entry && lib.elem (entry.proto or null) [ "tcp" "udp" "both" ]
      && portBounds (entry.ports or null)) entries;
  safeReservation = d:
    let prefix = I.byName.${d.vlan}.prefix + ".";
        host = lib.removePrefix prefix d.ip;
    in matches "([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}" (d.mac or null) != null && builtins.isString d.ip && lib.hasPrefix prefix d.ip
      && matches "[1-9][0-9]{0,2}" host != null && lib.toInt host < 255;
  matchingDevices = selector: builtins.filter (device:
    if selector.type == "device" then lib.elem (macOf device) selector.ids
    else builtins.any (id: lib.elem id selector.ids) (device.groups or [ ])) devices;
  safeEndpoint = destination: action: endpoint:
    builtins.isAttrs endpoint && builtins.isList (endpoint.ids or null)
    && lib.length endpoint.ids <= 64
    && (let
      kind = endpoint.type or null;
      keys = endpoint.ids;
      referenced =
        if kind == "network" then names
        else if kind == "device" then map macOf devices
        else groupIds;
    in
      if isAddress endpoint then A.validSelector endpoint && lib.elem (endpoint.scope or null)
        ([ "*" ] ++ names ++ lib.optional destination "wan")
      else if kind == "any" || (destination && lib.elem kind [ "wan" "router" ]) then keys == [ ]
      else lib.elem kind [ "network" "device" "group" ] && keys != [ ]
        && builtins.all (key: lib.elem key referenced) keys
        && (kind == "network" || builtins.all (d: safeReservation d
          && (action != "block" || !destination || I.byName.${d.vlan}.ipv6 == null)) (matchingDevices endpoint)));
  safeService = service: builtins.isAttrs service && (
    if (service.type or null) == "any" then true
    else if (service.type or null) == "custom" then safeEntries (service.entries or null)
    else (service.type or null) == "serviceObject" && builtins.isString (service.serviceId or null)
      && builtins.hasAttr service.serviceId byService);
  safeRule = rule: safeObject rule && builtins.isBool (rule.enabled or null) && builtins.isBool (rule.log or false)
    && lib.elem (rule.action or null) [ "allow" "block" ]
    && safeEndpoint false rule.action (rule.source or null)
    && safeEndpoint true rule.action (rule.destination or null) && safeService (rule.service or null);
  validate = builtins.isAttrs policy
    && builtins.isBool (policy.mediaMigrated or false)
    && (!(policy.mediaMigrated or false) || builtins.all (d:
      (d.mediaServer or null) == null && (d.mediaServers or null) == null) I.devices)
    && builtins.isList (policy.services or [ ]) && lib.length (policy.services or [ ]) <= 64
    && builtins.isList (policy.groups or [ ]) && lib.length (policy.groups or [ ]) <= 64
    && builtins.all (s: safeObject s && safeEntries (s.entries or null)) services && unique (ids services)
    && builtins.all safeObject groups && unique groupIds
    && builtins.all (d: builtins.isList (d.groups or [ ]) && lib.length (d.groups or [ ]) <= 64
      && builtins.all (key: lib.elem key groupIds) (d.groups or [ ])
      && ((d.groups or [ ]) == [ ] || (d.ip or null) != null && lib.elem d.vlan names && safeReservation d)) I.devices
    && builtins.isList rules && lib.length rules <= 128 && builtins.all safeRule rules && unique (ids rules);

  # An empty list means no path; an empty string matches both address families.
  # Existing device allows retain their IPv4 scope; explicit address destinations
  # also allow IPv6 by ingress MAC. Source blocks additionally
  # match IPv6 by ingress MAC, regardless of SLAAC address or delegated prefix.
  endpointMatches = direction: iface: action: other: endpoint:
    if iface == "__router" then lib.optional (endpoint.type == "router") ""
    else if endpoint.type == "router" then [ ]
    else if isAddress endpoint then
      let scope = endpoint.scope; xs = A.entries endpoint;
      in lib.optionals (scope == iface || (scope == "*" && lib.elem iface names))
        (lib.concatMap (version:
          let addresses = A.ofFamily version xs;
          in lib.optional (addresses != []) "${if version == 4 then "ip" else "ip6"} ${direction} ${A.nftSet addresses}"
        ) [4 6])
    else if endpoint.type == "any" then lib.optional (lib.elem iface names) ""
    else if endpoint.type == "wan" then lib.optional (iface == "wan") ""
    else if endpoint.type == "network" then lib.optional (lib.elem iface endpoint.ids) ""
    else let
      selected = builtins.filter (d: d.vlan == iface) (matchingDevices endpoint);
      addresses = lib.sort builtins.lessThan (lib.unique (map (d: d.ip) selected));
      macs = lib.sort builtins.lessThan (lib.unique (map macOf selected));
    in lib.optional (addresses != [ ]) "ip ${direction} { ${lib.concatStringsSep ", " addresses} }"
      ++ lib.optional (direction == "saddr" && (action == "block" || isAddress other) && macs != [ ] && (I.byName.${iface}.ipv6 != null || other.type == "wan" || (isAddress other && other.scope == "wan")))
        "meta nfproto ipv6 ether saddr { ${lib.concatStringsSep ", " macs} }"
      ++ lib.optional (direction == "saddr" && action == "block" && (other.type == "wan" || (isAddress other && other.scope == "wan")) && macs != [])
        "meta nfproto ipv4 ether saddr { ${lib.concatStringsSep ", " macs} }";

  serviceMatches = router: service:
    if service.type == "any" then [ "" ]
    else lib.unique (lib.concatMap (entry: map (proto: (if router then "meta l4proto ${proto} ct original proto-dst ${entry.ports}" else "${proto} dport ${entry.ports}"))
      (if entry.proto == "both" then [ "tcp" "udp" ] else [ entry.proto ]))
      (if service.type == "custom" then service.entries else byService.${service.serviceId}.entries));

  onPath = iif: oif: rule:
    let sources = endpointMatches "saddr" iif rule.action rule.destination rule.source;
        destinations = endpointMatches "daddr" oif rule.action rule.source rule.destination;
        family = match: if lib.hasPrefix "ip " match || lib.hasPrefix "meta nfproto ipv4 " match then 4
          else if lib.hasPrefix "ip6 " match || lib.hasPrefix "meta nfproto ipv6 " match then 6 else 0;
        compatible = a: b: family a == 0 || family b == 0 || family a == family b;
    in lib.optionals rule.enabled (lib.concatMap (source: lib.concatMap (destination: map (service: {
      inherit (rule) action;
      logId = if rule.log or false then rule.id else null;
      match = lib.concatStringsSep " " (builtins.filter (part: part != "") [ source destination service ]);
    }) (serviceMatches (oif == "__router") rule.service)) (builtins.filter (compatible source) destinations)) sources);
  paths = lib.listToAttrs (map (iif: lib.nameValuePair iif (lib.listToAttrs (map (oif:
    lib.nameValuePair oif (lib.concatMap (onPath iif oif) rules)
  ) (names ++ [ "wan" "__router" ])))) names);
  count = lib.foldl' (total: matchesOnPath: total + lib.length matchesOnPath) 0
    (lib.concatMap builtins.attrValues (builtins.attrValues paths));
in
assert builtins.seq A true;
assert lib.assertMsg validate "state.json firewall: invalid rule, service, group or endpoint (destination device/group blocks require IPv4-only networks; IPv6 destination identity is not reliable)";
assert lib.assertMsg (count <= 4096) "state.json firewall: policy expands to more than 4096 packet matches";
paths
