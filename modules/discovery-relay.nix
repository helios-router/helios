# Discovery relay (Photosphere → Firewall → App discovery). Some apps find their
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
  catalog = (lib.importJSON ../pkgs/discovery-relay.json).services;
  catalogIds = map (s: s.id) catalog;
  saved = state.discoveryRelay or { };
  settingsOf = id: saved.${id} or { };
  policy = state.firewall or { };
  # The networks firewall rules can name (modules/firewall-policy.nix): never management
  managed = builtins.filter (n: n.role != "mgmt") I.networks;
  managedNames = map (n: n.name) managed;
  validService = id: let st = settingsOf id; enabled = st.enabled or false; chosen = st.networks or [ ]; in
    builtins.isAttrs st
    && builtins.all (key: lib.elem key [ "enabled" "networks" ]) (builtins.attrNames st)
    && builtins.isBool enabled && builtins.isList chosen && lib.length chosen <= 16
    && builtins.all (n: builtins.isString n && lib.elem n managedNames) chosen
    && lib.length (lib.unique chosen) == lib.length chosen
    && (!enabled || chosen != [ ]);
  valid = builtins.isAttrs saved && builtins.all (id: lib.elem id catalogIds) (builtins.attrNames saved)
    && builtins.all validService catalogIds;
  listenOf = id: let st = settingsOf id; in if (st.enabled or false) then st.networks or [ ] else [ ];
  active = builtins.filter (s: listenOf s.id != [ ]) catalog;
  on = active != [ ];
  # Everything the relay needs, from the applied state (helios-ctl discovery_relay_input
  # builds the same thing for Photosphere's preview)
  input = pkgs.writeText "discovery-relay.json" (builtins.toJSON {
    relays = map (s: s // { listen = listenOf s.id; }) catalog;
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
    message = "state.json discoveryRelay: only services from pkgs/discovery-relay.json, each with enabled (boolean) and networks (up to 16 distinct non-management network names, at least one when enabled)";
  }];

  # Heliopause opens each service's UDP port on its networks
  helios.internal.discoveryRelayPorts = map (s: { inherit (s) port; networks = listenOf s.id; }) active;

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
