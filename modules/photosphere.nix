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
    ++ lib.optional config.virtualisation.podman.enable config.virtualisation.podman.package
    ++ lib.optional (cfg.internal.driverOn "lldp") pkgs.lldpd)
    + lib.optionalString (cfg.internal.driverOn "lldp") ":${pkgs.lldpd}/sbin"
    + ":/run/current-system/sw/bin";

  helios-ctl = pkgs.writeShellScriptBin "helios-ctl" ''
    export PATH=${runtimePath}:$PATH
    ${lib.optionalString (cfg.internal.on "printing") "export CUPS_SERVER=/run/cups/cups.sock"}
    export HELIOS_SELF=/run/current-system/sw/bin/helios-ctl
    export PYTHONPATH=${pkgs.writeTextDir "aethon.py" (builtins.readFile ../pkgs/aethon.py)}:${pkgs.writeTextDir "discovery_relay.py" (builtins.readFile ../pkgs/discovery_relay.py)}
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

  environment.systemPackages = [ helios-ctl ];
  systemd.tmpfiles.rules = [ "d /var/lib/helios 0750 root root -" ];

  # Cockpit: https://<trusted gateway>:9090 — reachable from admin networks and Tailscale only
  services.cockpit = {
    enable = true;
    # Since NixOS 26.11 Cockpit only finds pages listed here, not in systemPackages
    plugins = [ photosphere ];
    package = lib.mkDefault (pkgs.callPackage ../pkgs/cockpit-theme/package.nix {
      heliosIcon = ../pkgs/photosphere/helios-icon.png;
    });
    port = 9090;
    openFirewall = false;
    allowed-origins = [
      "https://${cfg.internal.adminGw}:9090"
      "https://${cfg.hostName}:9090"
      "https://${cfg.hostName}.${cfg.domain}:9090"
    ];
  };

  # Backport Cockpit PR 23426. Its internal sockets need their dynamic group
  # before they listen, so the group service must not wait for basic.target.
  systemd.units."cockpit-wsinstance-socket-user.service" = {
    overrideStrategy = "asDropin";
    text = ''
      [Unit]
      DefaultDependencies=no
    '';
  };

  # The bridge reads menu overrides from XDG_CONFIG_DIRS (/etc/xdg on NixOS).
  # Keep Logs, Services and Terminal in the built-in menu and leave direct URLs available.
  environment.etc = lib.mapAttrs' (name: override:
    lib.nameValuePair "xdg/cockpit/${name}.override.json" { text = builtins.toJSON override; }
  ) {
    systemd.menu.index = null;
    users.menu.index = null;
    networkmanager.menu.index = null;
    storaged.menu.index = null;
    kdump.tools.index = null;
    packagekit.tools.index = null;
    apps.tools.index = null;
    selinux.tools.index = null;
    sosreport.tools.index = null;
  } // {
    # Public assets for the pre-authentication sign-in page.
    "cockpit/branding/apple-touch-icon.png".source = ../pkgs/photosphere/helios-icon.png;
    "cockpit/branding/branding.css".text = ''
      .login-pf {
        --pf-t--global--color--brand--default: #0066cc;
        --pf-t--global--color--brand--hover: #004080;
      }
      .pf-v6-theme-dark .login-pf {
        --pf-t--global--color--brand--default: #73bcf7;
        --pf-t--global--color--brand--hover: #a6d6fb;
      }
      .login-pf #brand::before { content: "HeliOS"; }
      .login-pf #badge {
        background: url("apple-touch-icon.png") center / contain no-repeat;
        inline-size: 72px;
        block-size: 72px;
      }
    '';
  };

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

  # NixOS release upgrades restart into the new release once (helios-ctl release-restart).
  # At boot: note which release came up, and give AdGuard its old settings back, before it
  # starts, when it's the old one. A few minutes later, say so on Solar Wind.
  systemd.services.helios-release = {
    description = "HeliOS: result of a NixOS release upgrade";
    wantedBy = [ "multi-user.target" ];
    before = map (tier: if tier == "default" then "adguardhome.service" else "adguardhome-${tier}.service")
      (builtins.attrNames cfg.internal.adguardTiers);
    after = [ "systemd-tmpfiles-setup.service" ];
    # Only at boot: a rebuild must not run it against a half-switched system
    restartIfChanged = false;
    serviceConfig = { Type = "oneshot"; RemainAfterExit = true; ExecStart = "${helios-ctl}/bin/helios-ctl release-boot"; };
  };
  systemd.services.helios-release-notice = {
    description = "HeliOS: announce the result of a NixOS release upgrade";
    serviceConfig = { Type = "oneshot"; ExecStart = "${helios-ctl}/bin/helios-ctl release-notice"; };
  };
  systemd.timers.helios-release-notice = {
    wantedBy = [ "timers.target" ];
    timerConfig.OnBootSec = "3min";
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
