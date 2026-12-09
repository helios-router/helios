# Airlock: the one controlled way in.
# Admin access: your user, SSH (keys only; password only on the physical rescue port).
# Cockpit sign-in: password, plus a one-time code once two-factor sign-in is on
# (Photosphere → System → Account & sign-in). The code's secret lives in
# /var/lib/helios/totp/<user>, root-only; deleting that file turns it off
# again (from SSH, the console or the installer's recovery shell).
{ config, lib, pkgs, ... }:

let
  cfg = config.helios;
  rescue = cfg.interfaces.rescueMac != null;
  rescueNet = "${lib.concatStringsSep "." (lib.take 3 (lib.splitString "." cfg.interfaces.rescueAddress))}.0/24";
  # pam_access: "allowed" = signing in from the rescue subnet
  rescueAccess = pkgs.writeText "helios-rescue-access.conf" ''
    + : ALL : ${rescueNet}
    - : ALL : ALL
  '';
in
{
  users.users.${cfg.admin.user} = {
    isNormalUser = true;
    extraGroups = [ "wheel" ];
    openssh.authorizedKeys.keys = cfg.admin.sshKeys;
  };

  # Reachable only from admin networks, Tailscale and the rescue port — Heliopause never exposes it on WAN.
  services.openssh = {
    enable = true;
    openFirewall = false;
    settings = {
      PasswordAuthentication = false;
      KbdInteractiveAuthentication = false;
      PermitRootLogin = "no";
      X11Forwarding = false;
      MaxAuthTries = 3;
    };
    extraConfig = lib.optionalString (cfg.interfaces.rescueMac != null) ''
      Match LocalAddress ${cfg.interfaces.rescueAddress}
        PasswordAuthentication yes
    '';
  };

  # TOTP for Cockpit only: SSH is key-only, and Cockpit's "administrative access"
  # (sudo) and the console keep the password alone, so a lost phone never locks
  # you out of the box itself. allowNullOTP: no secret file = no code asked.
  # The rescue port skips the code: Cockpit there (and its password SSH, above)
  # takes the admin password only. It needs someone at the router, who could
  # also use the console.
  security.pam.services.cockpit = {
    googleAuthenticator = { enable = true; allowNullOTP = true; };
    # Check the password first and stop there if it's wrong (NixOS makes this
    # step "optional"). Then wrong passwords from anyone on an admin network
    # don't use up the code's rate limit (3 tries / 30 s) and lock you out.
    rules.auth.unix-early.control = lib.mkForce "requisite";
    rules.auth.google_authenticator.settings = {
      secret = "/var/lib/helios/totp/\${USER}";
      user = "root";
    };
    # From the rescue subnet, jump over the code check (the next rule). Cockpit
    # sees the client's address directly, or from Caddy's X-Forwarded-For when
    # the gate is on (Cockpit then listens on localhost only). Elsewhere this rule
    # just doesn't match and sign-in goes on to the code; quiet_log keeps that from
    # logging "access denied" (an error, which Log AI reads) on every sign-in.
    rules.auth.helios_rescue = lib.mkIf rescue {
      order = config.security.pam.services.cockpit.rules.auth.google_authenticator.order - 1;
      control = "[success=1 default=ignore]";
      modulePath = "${config.security.pam.package}/lib/security/pam_access.so";
      settings = { accessfile = "${rescueAccess}"; nodefgroup = true; quiet_log = true; };
    };
  };
  systemd.tmpfiles.rules = [ "d /var/lib/helios/totp 0700 root root -" ];

  security.sudo.execWheelOnly = true;
  # Only admins may talk to the Nix daemon, plus the weekly vulnerability scan's own
  # account (rosetta.nix), which reads the system's closure. Never trusted-users.
  nix.settings.allowed-users = [ "@wheel" "helios-vulnix" ];
}
