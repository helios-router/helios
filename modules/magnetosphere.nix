# Magnetosphere: DNS listeners share the host network so AdGuard sees client IPs.
# Heliopause owns access to the listeners and selects tiers in prerouting.
{ config, lib, pkgs, ... }:

let
  cfg = config.helios;
  tiers = cfg.internal.adguardTiers;
  providers = cfg.internal.dnsResolvers;
  providerService = name: let provider = providers.${name}; in {
    description = "${provider.label} DNS forwarding for HeliOS tiers";
    wantedBy = [ "multi-user.target" ];
    after = [ "nftables.service" ];
    requires = [ "nftables.service" ];
    partOf = [ "nftables.service" ];
    serviceConfig = {
      DynamicUser = true;
      ProtectSystem = "strict";
      ProtectHome = true;
      NoNewPrivileges = true;
      ExecStart = lib.escapeShellArgs ([
        (lib.getExe pkgs.dnsproxy) "--listen=::" "--port=${toString provider.dns}"
        "--upstream=${provider.upstream}" "--hosts-files=${config.environment.etc.hosts.source}"
        "--cache"
      ] ++ map (address: "--bootstrap=${address}") provider.bootstrap);
    };
  };
  package = pkgs.adguardhome;
  tag = lib.getVersion package + "-" + builtins.substring 0 12 (builtins.hashString "sha256" (toString package));
  image = "localhost/helios-adguard:${tag}";
  imageFile = pkgs.dockerTools.buildLayeredImage {
    name = "localhost/helios-adguard";
    inherit tag;
    contents = [ pkgs.cacert ];
    config.Env = [ "SSL_CERT_FILE=/etc/ssl/certs/ca-bundle.crt" ];
    config.Entrypoint = [ (lib.getExe package) ];
  };
  python = pkgs.python3.withPackages (ps: [ ps.bcrypt ps.pyyaml ]);
  # The router's own lookups when AdGuard can't answer: one plain address per provider
  routerFallbackDns = map (name: builtins.head providers.${name}.bootstrap) [ "quad9" "cloudflare" ];
  unit = tier: if tier == "default" then "adguardhome" else "adguardhome-${tier}";
  stateDir = tier: "/var/lib/helios-adguard/${tier}";
in
{
  options.helios.dns.networkTiers = lib.mkOption {
    type = lib.types.attrsOf (lib.types.strMatching "[a-z][a-z0-9-]{0,23}");
    default = { };
    example = { home = "family"; children = "kids"; };
    description = "DNS tier by network name. The tier policy applies to every device on an assigned network.";
  };

  config = {
    assertions = [{
      assertion = !config.services.adguardhome.enable;
      message = "HeliOS runs AdGuard Home in Podman. Remove the native services.adguardhome.enable setting.";
    }] ++ lib.mapAttrsToList (network: _: {
      assertion = lib.elem network cfg.internal.names && (cfg.internal.dnsTiers ? ${cfg.dns.networkTiers.${network}} || lib.elem cfg.dns.networkTiers.${network} [ "family" "kids" "strict" ]);
      message = "helios.dns.networkTiers: unknown network or DNS tier for ${network}";
    }) cfg.dns.networkTiers;
    services.resolved.enable = false;
    networking.nameservers = [ "127.0.0.1" ];
    # With networkd, NixOS hands networking.nameservers only to resolved, which is
    # off here, so resolvconf wrote a resolv.conf with no nameserver and the router
    # couldn't resolve anything itself (`nix flake update` failed). Give resolvconf
    # the list directly: AdGuard first, then two public resolvers. glibc moves on
    # when AdGuard refuses (not started, wizard not done) or answers SERVFAIL
    # (its upstreams are failing), so updates and NTP keep working.
    networking.resolvconf = {
      enable = true;
      extraConfig = ''
        name_servers='${lib.concatStringsSep " " ([ "127.0.0.1" ] ++ routerFallbackDns)}'
        # openresolv drops every non-local server once a local one (127.*) is listed
        resolv_conf_local_only=NO
      '';
      extraOptions = [ "timeout:2" ];
    };
    virtualisation.oci-containers.backend = "podman";
    virtualisation.oci-containers.containers = lib.mapAttrs' (tier: ports:
      lib.nameValuePair ("helios-" + unit tier) {
        inherit image imageFile;
        serviceName = unit tier;
        pull = "never";
        extraOptions = [
          "--network=host" "--read-only" "--no-hosts" "--security-opt=no-new-privileges"
        ];
        capabilities = {
          ALL = false;
          NET_BIND_SERVICE = true;
          NET_RAW = true; # ARP lookup for per-device profiles
        };
        volumes = [
          "${stateDir tier}:/work"
          "${config.environment.etc.hosts.source}:/etc/hosts:ro"
        ];
        cmd = [
          "--no-check-update" "--work-dir" "/work" "--config" "/work/AdGuardHome.yaml"
          "--web-addr" "0.0.0.0:${toString ports.web}"
        ];
      }) tiers;

    systemd.services = lib.mapAttrs' (tier: ports:
      let filtering = pkgs.writeText "helios-dns-${tier}-filtering.json" (builtins.toJSON (ports.filtering or null));
      in lib.nameValuePair (unit tier) {
        after = [ "nftables.service" "systemd-tmpfiles-setup.service" ];
        requires = [ "nftables.service" ];
        partOf = [ "nftables.service" ];
        serviceConfig = {
          ExecStartPre = lib.mkBefore [
            "${python}/bin/python3 ${../pkgs/adguard-init.py} ${tier} ${toString ports.dns} ${toString ports.web} ${toString package.schema_version} ${filtering}"
          ];
          Restart = lib.mkForce "on-failure";
        };
      }) tiers // lib.listToAttrs (map (name: lib.nameValuePair "helios-dns-${name}" (providerService name))
        cfg.internal.activeProviders) // {
        helios-dns-profiles = {
          wantedBy = [ "multi-user.target" ];
          after = [ "adguardhome.service" ];
          wants = [ "adguardhome.service" ];
          serviceConfig = { Type = "oneshot"; RemainAfterExit = true; };
          script = ''
            for _ in $(seq 20); do
              if ${pkgs.curl}/bin/curl -s --max-time 1 -o /dev/null http://127.0.0.1:${toString tiers.default.web}/control/status; then
                exec ${cfg.internal.helios-ctl}/bin/helios-ctl adguard-sync
              fi
              sleep 1
            done
            exit 1
          '';
        };
      };
  };
}
