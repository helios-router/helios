# EAP-TLS only. Enrollment and maximum VLAN grants are owner-managed in site.nix;
# the applied Devices state selects a network within that independent grant.
{ config, lib, pkgs, ... }:
let
  cfg = config.helios;
  r = cfg.radius;
  I = cfg.internal;
  settings = pkgs.writeText "helios-radius-policy.json" (builtins.toJSON {
    networks = map (n: { inherit (n) name vlan role access; }) I.networks;
    devices = map (d: { inherit (d) mac vlan; }) I.devices;
    inherit (r) grants qualifiedDataVlans;
    clients = builtins.attrNames r.clients;
    bind = I.gw r.managementNetwork;
  });
  validAddress = a: builtins.match "[0-9]{1,3}\\.[0-9]{1,3}\\.[0-9]{1,3}\\.[0-9]{1,3}" a != null;
in {
  options.helios.radius = {
    enable = lib.mkEnableOption "EAP-TLS network access authorization";
    qualifiedDataVlans = lib.mkOption {
      type = lib.types.listOf (lib.types.ints.between 1 4094);
      default = [];
      description = "Independently qualified and locally approved dynamic SSID data VLAN IDs (never management).";
    };
    managementNetwork = lib.mkOption { type = lib.types.str; default = "mgmt"; };
    # Values deliberately boolean, not secrets. Each AP gets its own secret in clients.json.
    clients = lib.mkOption { type = lib.types.attrsOf lib.types.bool; default = {}; };
    grants = lib.mkOption {
      type = lib.types.attrsOf (lib.types.submodule {
        options = {
          mac = lib.mkOption { type = lib.types.str; };
          networks = lib.mkOption { type = lib.types.attrsOf (lib.types.ints.between 1 4094); };
        };
      });
      default = {};
      description = "Owner-approved certificate common names, device record MAC and exact network/VLAN grants.";
    };
  };
  config = lib.mkIf r.enable {
    assertions = [
      { assertion = lib.elem r.managementNetwork I.admins; message = "RADIUS must bind to an admin network."; }
      { assertion = builtins.attrNames r.clients != [] && lib.all (a: validAddress a &&
          lib.hasPrefix (I.byName.${r.managementNetwork}.prefix + ".") a && r.clients.${a})
          (builtins.attrNames r.clients);
        message = "RADIUS clients must be explicit IPv4 addresses on the management network."; }
      { assertion = lib.all (id: builtins.match "[a-z0-9-]{1,64}" id != null &&
          builtins.match "[0-9a-fA-F]{2}(:[0-9a-fA-F]{2}){5}" r.grants.${id}.mac != null)
          (builtins.attrNames r.grants);
        message = "Invalid RADIUS identity or device record MAC."; }
    ];
    systemd.services.helios-radius = {
      description = "HeliOS EAP-TLS authorization";
      wantedBy = [ "multi-user.target" ];
      after = [ "network-online.target" ];
      wants = [ "network-online.target" ];
      restartTriggers = [ settings ];
      serviceConfig = {
        DynamicUser = true;
        RuntimeDirectory = "helios-radius";
        RuntimeDirectoryMode = "0700";
        UMask = "0077";
        LoadCredential = [
          "server-key:/var/lib/helios/radius/server.key"
          "server-cert:/var/lib/helios/radius/server.pem"
          "client-ca:/var/lib/helios/radius/client-ca.pem"
          "clients:/var/lib/helios/radius/clients.json"
          "revoked:/var/lib/helios/radius/revoked.json"
          "enrolled:/var/lib/helios/radius/enrolled.json"
        ];
        ExecStartPre = [
          "${pkgs.python3}/bin/python3 ${../pkgs/radius-policy.py} ${settings} %d/clients /run/helios-radius ${pkgs.freeradius}"
          "${pkgs.freeradius}/bin/radiusd -C -l stdout -d /run/helios-radius"
        ];
        ExecStart = "${pkgs.freeradius}/bin/radiusd -f -l stdout -d /run/helios-radius";
        NoNewPrivileges = true;
        LimitCORE = 0;
        PrivateTmp = true;
        ProtectSystem = "strict";
        ProtectHome = true;
        RestrictAddressFamilies = [ "AF_INET" "AF_UNIX" "AF_NETLINK" ];
      };
    };
    systemd.tmpfiles.rules = [ "d /var/lib/helios/radius 0700 root root -" "f /var/lib/helios/radius/revoked.json 0600 root root - []" "f /var/lib/helios/radius/enrolled.json 0600 root root - {}" ];
  };
}
