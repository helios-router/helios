# Solar Wind — self-hosted ntfy push notifications.
#
# Topics: "flare" (urgent) and "aurora" (informational). Access is deny-all by
# default; on first boot helios-solarwind-setup generates
#   - a publish-only token for the router's own alerts   (/var/lib/helios/solarwind-token)
#   - a read-only "phone" login for your phone(s)         (sudo helios-ctl notify-info)
# and hands them to ntfy through an environment file, never the Nix store.
#
# Exposure (helios.solarWind.exposure):
#   local  — admin networks and Tailscale only
#   proxy  — your reverse proxy elsewhere forwards to <router-tailscale-ip>:<port>
#   funnel — Tailscale Funnel publishes it at https://<host>.<tailnet>.ts.net
{ config, lib, pkgs, heliosUnstable, ... }:

let
  cfg = config.helios;
  sw = cfg.solarWind;
  envFile = "/var/lib/helios/solarwind.env";
  listen = if sw.exposure == "funnel" then "127.0.0.1:${toString sw.port}" else ":${toString sw.port}";
  baseUrl = if sw.publicUrl != null then sw.publicUrl else "http://${cfg.internal.adminGw}:${toString sw.port}";
  # ntfy from nixpkgs, built into a local image like AdGuard Home's, so it updates with
  # the weekly flake.lock bump. Stable nixpkgs lags far behind ntfy's releases, so the
  # newer of stable and unstable (heliosUnstable, set by the flake) is used. Never older
  # than ntfyMin: ntfy migrates its databases forward only, and routers already ran the
  # official v2.38.3 image.
  ntfyMin = "2.38.3";
  candidates = [ pkgs.ntfy-sh ] ++ lib.optional (heliosUnstable != null) heliosUnstable.ntfy-sh;
  ntfy = lib.foldl' (a: b: if lib.versionOlder a.version b.version then b else a) pkgs.ntfy-sh candidates;
  imageTag = ntfy.version + "-" + builtins.substring 0 12 (builtins.hashString "sha256" (toString ntfy));
  image = "localhost/helios-ntfy:${imageTag}";
  imageFile = pkgs.dockerTools.buildLayeredImage {
    name = "localhost/helios-ntfy";
    tag = imageTag;
    contents = [ ntfy pkgs.cacert ];      # cacert: the ntfy.sh relay (iosRelay)
    config.Env = [ "PATH=/bin" "SSL_CERT_FILE=/etc/ssl/certs/ca-bundle.crt" ];
    config.Entrypoint = [ (lib.getExe ntfy) ];
  };
  serverConfig = (pkgs.formats.yaml { }).generate "server.yml" config.services.ntfy-sh.settings;
  stateDir = "/var/lib/ntfy-sh";
  # Notification history (state.json "notifications".retention, set in Photosphere;
  # helios-ctl notify-retention-set checks the same bounds). ntfy only limits by age.
  retention = { days = 7; maxPerTopic = 1000; } // ((cfg.state.notifications or { }).retention or { });
  within = lo: hi: v: builtins.isInt v && v >= lo && v <= hi;
  daysOk = within 1 90 retention.days;
in
lib.mkIf (cfg.internal.on "notifications") {
  assertions = [
    {
      assertion = !config.services.ntfy-sh.enable;
      message = "HeliOS notifications run in Podman. Remove the native services.ntfy-sh.enable setting.";
    }
    {
      assertion = lib.versionAtLeast ntfy.version ntfyMin;
      message = "HeliOS notifications need ntfy ${ntfyMin} or newer (found ${ntfy.version}): an older ntfy can't read the databases a newer one wrote. Use the HeliOS flake, whose nixpkgs-unstable input provides it.";
    }
    {
      assertion = daysOk && within 25 5000 retention.maxPerTopic;
      message = "state.json notifications.retention: days must be 1-90 and maxPerTopic 25-5000";
    }
  ];
  services.ntfy-sh = {
    environmentFile = envFile;
    settings = {
      auth-file = lib.mkDefault "${stateDir}/user.db";
      cache-file = lib.mkDefault "${stateDir}/cache-file.db";
      attachment-cache-dir = lib.mkDefault "${stateDir}/attachments";
      base-url = baseUrl;
      listen-http = listen;
      behind-proxy = sw.exposure != "local";
      auth-default-access = "deny-all";
      enable-signup = false;
      enable-login = true;
      cache-duration = "${toString ((if daysOk then retention.days else 7) * 24)}h";
    } // lib.optionalAttrs sw.iosRelay { upstream-base-url = "https://ntfy.sh"; };
  };
  environment.etc."ntfy/server.yml".source = serverConfig;
  environment.systemPackages = [ (pkgs.writeShellScriptBin "ntfy" ''
    exec ${lib.getExe config.virtualisation.podman.package} exec helios-ntfy ntfy "$@"
  '') ];
  virtualisation.oci-containers.containers.helios-ntfy = {
    inherit image imageFile;
    serviceName = "ntfy-sh";
    pull = "never";
    cmd = [ "serve" ];
    environmentFiles = lib.optional (config.services.ntfy-sh.environmentFile != null)
      config.services.ntfy-sh.environmentFile;
    volumes = [ "${serverConfig}:/etc/ntfy/server.yml:ro" "${stateDir}:${stateDir}" ];
    extraOptions = [ "--network=host" "--read-only" "--security-opt=no-new-privileges" "--ulimit=nofile=20500:20500" ];
    capabilities = {
      ALL = false;
      NET_BIND_SERVICE = sw.port < 1024;
    };
  };

  # Generates users/tokens once (idempotent); ntfy starts only after that.
  systemd.services.helios-solarwind-setup = {
    description = "HeliOS notifications: generate ntfy users and tokens";
    wantedBy = [ "multi-user.target" ];
    before = [ "ntfy-sh.service" ];
    requiredBy = [ "ntfy-sh.service" ];
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
      ExecStart = "${config.helios.internal.helios-ctl}/bin/helios-ctl notify-setup";
    };
  };
  systemd.services.ntfy-sh = {
    unitConfig.ConditionPathExists = envFile;
    serviceConfig = {
      # systemd restores the old DynamicUser directory to /var/lib/ntfy-sh.
      StateDirectory = "ntfy-sh";
      StateDirectoryMode = "0700";
      LimitNOFILE = 20500;
    };
  };

  # Funnel: publish 127.0.0.1:<port> at https://<host>.<tailnet>.ts.net
  # (tailnet policy needs the "funnel" node attribute for this node — see template)
  systemd.services.helios-solarwind-funnel = lib.mkIf (sw.exposure == "funnel") {
    description = "HeliOS notifications via Tailscale Funnel";
    after = [ "tailscaled.service" "ntfy-sh.service" ];
    wants = [ "tailscaled.service" ];
    wantedBy = [ "multi-user.target" ];
    path = [ config.services.tailscale.package ];
    serviceConfig = { Type = "oneshot"; RemainAfterExit = true; Restart = "on-failure"; RestartSec = 30; };
    script = "tailscale funnel --bg --https=443 http://127.0.0.1:${toString sw.port}";
    preStop = "tailscale funnel --https=443 off || true";
  };
}
