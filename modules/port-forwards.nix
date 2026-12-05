# Resolve and validate manual IPv4 port mappings before generating nftables
# rules and miniupnpd permissions. Only checked addresses and ports reach nft.
{ lib, state, byName, reservedPorts }:

let
  A = import ./firewall-addresses.nix { inherit lib state; };
  forwards = state.portForwards or [ ];
  catalog = lib.importJSON ../pkgs/firewall-catalog.json;
  apps = catalog.services ++ ((state.firewall or { }).services or [ ]);
  devices = state.devices or [ ];
  byMac = lib.groupBy (d: lib.toLower d.mac) devices;
  byApp = lib.listToAttrs (map (app: lib.nameValuePair app.id app.entries) apps);
  unique = values: lib.length (lib.unique values) == lib.length values;
  matches = pattern: value: builtins.isString value && builtins.match pattern value != null;
  port = value: builtins.isInt value && value >= 1 && value <= 65535;
  internalPort = entry: matches "[1-9][0-9]{0,4}" (entry.ports or null) && port (lib.toInt entry.ports);
  resolve = f:
    let
      candidates = if builtins.isString (f.device or null) then byMac.${f.device} or [ ] else [ ];
      device = if lib.length candidates == 1 then lib.head candidates else null;
      network = if device != null then byName.${device.vlan} or null else null;
      prefix = network.prefix + ".";
      host = lib.removePrefix prefix device.ip;
      service = f.service or { };
      entries =
        if (service.type or null) == "custom" then service.entries or null
        else if (service.type or null) == "serviceObject" && builtins.isString (service.serviceId or null)
        then byApp.${service.serviceId} or null else null;
      external = f.externalPort or null;
      confirmAdmin = f.confirmAdmin or false;
      error = "state.json portForwards: invalid forward ${if builtins.isString (f.name or null) then f.name else "(unnamed)"}";
      restriction = f.source or null;
      sourceEntries = if restriction == null then null else A.ofFamily 4 (A.entries restriction);
      mappings = lib.unique (lib.concatMap (entry: map (proto: {
        inherit proto;
        network = device.vlan;
        ip = device.ip;
        devicePort = lib.toInt entry.ports;
        publicPort = if external == null then lib.toInt entry.ports else external;
      } // lib.optionalAttrs (restriction != null) { inherit sourceEntries; }) (if entry.proto == "both" then [ "tcp" "udp" ] else [ entry.proto ])) entries);
      valid =
        builtins.isAttrs f && matches "[a-z][a-z0-9-]{0,63}" (f.id or null) && !(lib.elem f.id [ "any" "custom" ])
        && matches ".*[^[:space:]].*" (f.name or null) && builtins.stringLength f.name <= 400
        && builtins.isBool (f.enabled or null) && builtins.isBool confirmAdmin
        && matches "([0-9a-f]{2}:){5}[0-9a-f]{2}" (f.device or null)
        && device != null && network != null && network.role != "mgmt"
        && (!network.access.admin || confirmAdmin)
        && builtins.isString (device.ip or null) && lib.hasPrefix prefix device.ip
        && lib.length (builtins.filter (d: (d.ip or null) == device.ip) devices) == 1
        && matches "[1-9][0-9]{0,2}" host && (let n = lib.toInt host; in n > 1 && n < 255);
    in
    assert lib.assertMsg valid "${error} (use a reserved device outside management; admin networks require confirmation)";
    assert lib.assertMsg (builtins.isAttrs service && builtins.isList entries && entries != [ ] && lib.length entries <= 32
      && builtins.all (entry: builtins.isAttrs entry && lib.elem (entry.proto or null) [ "tcp" "udp" "both" ]
        && internalPort entry) entries) "${error} (use individual TCP/UDP ports)";
    assert lib.assertMsg (external == null || (port external && lib.length (lib.unique (map (e: e.ports) entries)) == 1)) "${error} (a custom public port requires a single device port)";
    assert lib.assertMsg (restriction == null || (A.validSelector restriction && sourceEntries != []))
      "${error} (IPv4 forwarding needs a valid IPv4 source restriction)";
    assert lib.assertMsg (builtins.all (m: !(lib.elem m.publicPort reservedPorts)) mappings) "${error} (public port reserved)";
    {
      inherit (f) id name device enabled;
      service = if service.type == "custom" then { inherit entries; type = "custom"; } else {
        inherit (service) type serviceId;
      };
      mappings = lib.sort (a: b: a.devicePort < b.devicePort || (a.devicePort == b.devicePort && a.proto < b.proto)) mappings;
    } // lib.optionalAttrs (external != null) { externalPort = external; }
      // lib.optionalAttrs confirmAdmin { confirmAdmin = true; }
      // lib.optionalAttrs (restriction != null) { source = restriction; };
  result = map resolve forwards;
  ports = lib.concatMap (f: lib.optionals f.enabled (lib.unique (map (m: m.publicPort) f.mappings))) result;
in
assert lib.assertMsg (builtins.isList forwards && lib.length forwards <= 64) "state.json portForwards must be a list of at most 64 entries";
assert lib.assertMsg (unique (map (f: f.id) result)) "state.json portForwards: duplicate IDs";
assert lib.assertMsg (unique ports) "state.json portForwards: an enabled public port is used by more than one forward";
result
