# Photosphere — HeliOS's pages in Cockpit, the helios-ctl backend behind them,
# and the small timers they report on (outage monitor, nightly config backup).
{ config, lib, pkgs, ... }:

let
  cfg = config.helios;

  runtimePath = lib.makeBinPath (with pkgs; [
    git iproute2 nftables iputils vnstat nix systemd coreutils ntfy-sh
    # Remote access: OpenVPN PKI and proxy passwords, WireGuard keys, client QR codes
    openssl wireguard-tools qrencode openvpn
    # Admin account: chpasswd (only on the system path with mutable users)
    shadow
  ] ++ lib.optional cfg.tailscale.enable config.services.tailscale.package
    ++ lib.optional config.virtualisation.podman.enable config.virtualisation.podman.package)
    + ":/run/current-system/sw/bin";

  helios-ctl = pkgs.writeShellScriptBin "helios-ctl" ''
    export PATH=${runtimePath}:$PATH
    ${lib.optionalString (cfg.internal.on "printing") "export CUPS_SERVER=/run/cups/cups.sock"}
    export HELIOS_SELF=/run/current-system/sw/bin/helios-ctl
    # Admin account: checks the current password against its shadow hash
    export HELIOS_LIBCRYPT=${lib.getLib pkgs.libxcrypt}/lib/libcrypt.so.2
    exec ${pkgs.python3.withPackages (ps: [ ps.bcrypt ])}/bin/python3 ${../pkgs/helios-ctl.py} "$@"
  '';

  photosphere = pkgs.runCommand "cockpit-photosphere" { } ''
    mkdir -p $out/share/cockpit
    cp -r ${../pkgs/photosphere} $out/share/cockpit/photosphere
  '';
in
{
  helios.internal.helios-ctl = helios-ctl;
  # helios-ctl as root for the admin while signed in to Cockpit (admin-session.nix)
  helios.admin.session = { user = cfg.admin.user; command = "${helios-ctl}/bin/helios-ctl"; };

  environment.systemPackages = [ helios-ctl photosphere ];
  systemd.tmpfiles.rules = [ "d /var/lib/helios 0750 root root -" ];

  # Cockpit: https://<trusted gateway>:9090 — reachable from admin networks and Tailscale only
  services.cockpit = {
    enable = true;
    port = 9090;
    openFirewall = false;
    allowed-origins = [
      "https://${cfg.internal.adminGw}:9090"
      "https://${cfg.hostName}:9090"
      "https://${cfg.hostName}.${cfg.domain}:9090"
    ];
  };

  # Cockpit's own menu, trimmed to what HeliOS doesn't cover (Logs, Services, Terminal).
  # Hidden pages still open by URL. Keys come from each package's manifest.json.
  # Cockpit's bridge reads overrides from $XDG_CONFIG_DIRS/cockpit, and NixOS
  # sessions set that to /etc/xdg:... (not /etc), so they go under /etc/xdg.
  environment.etc."xdg/cockpit/systemd.override.json".text = builtins.toJSON { menu.index = null; };   # Overview
  environment.etc."xdg/cockpit/users.override.json".text = builtins.toJSON { menu.index = null; };     # Accounts
  environment.etc."xdg/cockpit/kdump.override.json".text = builtins.toJSON { tools.index = null; };    # Kernel dump
  # HeliOS colours and name in Cockpit's shell and sign-in page (served without
  # sign-in, so nothing private goes here)
  environment.etc."cockpit/branding/apple-touch-icon.png".source = ../pkgs/photosphere/helios-icon.png;
  environment.etc."cockpit/branding/branding.css".text = ''
    :root {
      --ct-color-host-accent: #0066cc;
      --pf-t--global--color--brand--default: #0066cc;
      --pf-t--global--color--brand--hover: #004080;
    }
    .pf-v6-theme-dark {
      --ct-color-host-accent: #73bcf7;
      --pf-t--global--color--brand--default: #73bcf7;
      --pf-t--global--color--brand--hover: #a6d6fb;
    }
    #brand::before { content: "HeliOS"; }
    #badge { background-image: url("apple-touch-icon.png"); background-size: contain; background-repeat: no-repeat; width: 72px; height: 72px; }
  '';

  # Outage monitor: two missed checks in a row = outage; logged for History and
  # announced on Solar Wind (aurora) once the internet is back.
  systemd.services.helios-uplink = {
    description = "HeliOS internet uplink check";
    serviceConfig = { Type = "oneshot"; ExecStart = "${helios-ctl}/bin/helios-ctl uplink-check"; };
  };
  systemd.timers.helios-uplink = {
    wantedBy = [ "timers.target" ];
    timerConfig = { OnBootSec = "1min"; OnUnitActiveSec = "30s"; AccuracySec = "1s"; };
  };

  # Nightly snapshot of settings that live outside Nix (AdGuard's UI changes),
  # committed in configDir and pushed if a git remote is set.
  systemd.services.helios-backup = {
    description = "HeliOS config backup";
    serviceConfig = { Type = "oneshot"; ExecStart = "${helios-ctl}/bin/helios-ctl backup"; };
  };
  systemd.timers.helios-backup = {
    wantedBy = [ "timers.target" ];
    timerConfig = { OnCalendar = "*-*-* 03:17"; Persistent = true; RandomizedDelaySec = "10min"; };
  };
}
