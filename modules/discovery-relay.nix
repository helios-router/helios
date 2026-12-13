# Discovery relay (Photosphere → Firewall → App discovery). Apps: the built-in catalog
# (pkgs/discovery-relay.json) plus the admin's own (state.json "discoveryApps"). Some apps find their
# server by broadcasting a fixed question (Jellyfin: "Who is JellyfinServer?" to
# UDP 7359), which never crosses from one HeliOS network to another. The relay
# listens on the networks the admin picks for each service (state.json
# "discoveryRelay") and answers for a server only when the firewall rules already
# let the asking device reach it (pkgs/discovery_relay.py works that out from the
# same rules Heliopause applies). Services: pkgs/discovery-relay.json. Off by
# default; Heliopause opens each service's UDP port only on its chosen networks,
# and only while it's on.
{ config, lib, pkgs, ... }:

let
  cfg = config.helios;
  I = cfg.internal;
  state = cfg.state;
  builtin = (lib.importJSON ../pkgs/discovery-relay.json).services;
  custom = state.discoveryApps or [ ];
  catalog = builtin ++ (if builtins.isList custom then custom else [ ]);
  catalogIds = map (s: s.id or null) catalog;
  saved = state.discoveryRelay or { };
  settingsOf = id: saved.${id} or { };
  policy = state.firewall or { };
  # The networks firewall rules can name (modules/firewall-policy.nix): never management
  managed = builtins.filter (n: n.role != "mgmt") I.networks;
  managedNames = map (n: n.name) managed;
  # A custom app has the same shape as a built-in one (pkgs/discovery_relay.py catalog_problem
  # checks it again, in full, when the relay starts); its UDP port is never one the router uses
  text = limit: v: builtins.isString v && v != "" && builtins.stringLength v <= limit;
  int = v: builtins.isInt v;
  validApp = app: builtins.isAttrs app
    && builtins.all (k: lib.elem k [ "id" "name" "help" "port" "questions" "servers" "info" "reply" ]) (builtins.attrNames app)
    && builtins.isString (app.id or null) && builtins.match "[a-z][a-z0-9-]{0,31}" app.id != null
    && !(lib.elem app.id (map (b: b.id) builtin))
    && text 60 (app.name or null) && (!(app ? help) || builtins.isString app.help && builtins.stringLength app.help <= 200)
    && int (app.port or null) && app.port > 1024 && app.port <= 65535 && !(lib.elem app.port I.discoveryReservedPorts)
    && builtins.isList (app.questions or null) && app.questions != [ ] && lib.length app.questions <= 4
    && builtins.all (text 200) app.questions
    && builtins.isList (app.servers or null) && app.servers != [ ] && lib.length app.servers <= 4
    && builtins.all (p: builtins.isAttrs p && int (p.port or null) && p.port > 0 && p.port <= 65535
      && lib.elem (p.scheme or null) [ "http" "https" ]) app.servers
    && builtins.isAttrs (app.info or null) && builtins.isString (app.info.path or null)
    && builtins.match "/[A-Za-z0-9._~/-]{0,199}" app.info.path != null
    && builtins.all (k: builtins.isString (app.info.${k} or null) && builtins.match "[A-Za-z][A-Za-z0-9_]{0,63}" app.info.${k} != null) [ "id" "name" ]
    && builtins.isAttrs (app.reply or null) && app.reply != { } && lib.length (builtins.attrNames app.reply) <= 16
    && builtins.all (v: v == null || text 200 v) (builtins.attrValues app.reply);
  asked = lib.concatMap (app: map (q: "${toString app.port} ${q}") (app.questions or [ ])) catalog;
  validCatalog = builtins.isList custom && lib.length custom <= 16 && builtins.all validApp custom
    && lib.length (lib.unique catalogIds) == lib.length catalogIds
    && lib.length (lib.unique asked) == lib.length asked;
  validService = id: let st = settingsOf id; enabled = st.enabled or false; chosen = st.networks or [ ]; in
    builtins.isAttrs st
    && builtins.all (key: lib.elem key [ "enabled" "networks" ]) (builtins.attrNames st)
    && builtins.isBool enabled && builtins.isList chosen && lib.length chosen <= 16
    && builtins.all (n: builtins.isString n && lib.elem n managedNames) chosen
    && lib.length (lib.unique chosen) == lib.length chosen
    && (!enabled || chosen != [ ]);
  mdns = state.mdnsReflection or { };
  valid = validCatalog && builtins.isAttrs saved && builtins.all (id: lib.elem id catalogIds) (builtins.attrNames saved)
    && builtins.all validService catalogIds
    && builtins.isAttrs mdns && builtins.attrNames mdns == lib.intersectLists (builtins.attrNames mdns) [ "enabled" ]
    && builtins.isBool (mdns.enabled or true);
  listenOf = id: let st = settingsOf id; in if (st.enabled or false) then st.networks or [ ] else [ ];
  active = builtins.filter (s: listenOf s.id != [ ]) catalog;
  on = active != [ ];
  # Everything the relay needs, from the applied state (helios-ctl discovery_relay_input
  # builds the same thing for Photosphere's preview)
  input = pkgs.writeText "discovery-relay.json" (builtins.toJSON {
    relays = map (s: s // { listen = listenOf s.id; }) catalog;
    reservedPorts = I.discoveryReservedPorts;
    networks = map (n: { inherit (n) name prefix; }) managed;
    devices = map (d: { mac = lib.toLower d.mac; inherit (d) ip vlan; groups = d.groups or [ ]; })
      (builtins.filter (d: lib.elem d.vlan managedNames) I.withIp);
    rules = policy.rules or [ ];
    services = (lib.importJSON ../pkgs/firewall-catalog.json).services ++ (policy.services or [ ]);
    addresses = policy.addresses or [ ];
  });
  relay = pkgs.writeTextDir "discovery_relay.py" (builtins.readFile ../pkgs/discovery_relay.py);
in
{
  assertions = [{
    assertion = valid;
    message = "state.json discoveryApps / discoveryRelay / mdnsReflection: up to 16 custom apps shaped like pkgs/discovery-relay.json's (UDP port above 1024 and not one the router uses, no question another app answers); per app enabled (boolean) and networks (up to 16 distinct non-management network names, at least one when enabled); mdnsReflection.enabled a boolean";
  }];

  # Heliopause opens each service's UDP port on its networks
  # (one rule per network and port, however many apps share it: Jellyfin and Emby both use 7359)
  helios.internal.discoveryRelayPorts = lib.unique (lib.concatMap (s: map (n: { inherit (s) port; networks = [ n ]; }) (listenOf s.id)) active);

  systemd.services.helios-discovery-relay = lib.mkIf on {
    description = "Discovery relay (apps finding servers on other networks)";
    wantedBy = [ "multi-user.target" ];
    after = [ "network.target" ];
    serviceConfig = {
      ExecStart = "${pkgs.python3}/bin/python3 -I ${relay}/discovery_relay.py ${input}";
      Restart = "on-failure";
      RestartSec = 10;
      DynamicUser = true;
      # No capabilities: the catalog's ports are above 1024 and SO_BINDTODEVICE on an unbound socket needs none
      CapabilityBoundingSet = "";
      AmbientCapabilities = "";
      NoNewPrivileges = true;
      ProtectSystem = "strict";
      ProtectHome = true;
      PrivateTmp = true;
      PrivateDevices = true;
      PrivateUsers = true;
      PrivateIPC = true;
      ProtectHostname = true;
      ProtectClock = true;
      ProtectKernelTunables = true;
      ProtectKernelModules = true;
      ProtectKernelLogs = true;
      ProtectControlGroups = true;
      ProtectProc = "invisible";
      ProcSubset = "pid";
      RestrictAddressFamilies = [ "AF_INET" ];
      RestrictNamespaces = true;
      RestrictRealtime = true;
      RestrictSUIDSGID = true;
      LockPersonality = true;
      MemoryDenyWriteExecute = true;
      RemoveIPC = true;
      SystemCallArchitectures = "native";
      SystemCallFilter = [ "@system-service" "~@privileged @resources" ];
      UMask = "0077";
      # Talk only to the HeliOS networks: the askers and the servers it reads names from
      IPAddressDeny = "any";
      IPAddressAllow = map I.net managedNames;
      MemoryMax = "64M";
      TasksMax = 4;
    };
  };
}
