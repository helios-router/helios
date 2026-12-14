# HeliOS — a NixOS router. Import this directory (or the flake's
# nixosModules.default) and set helios.* in your site.nix.
{ lib, ... }:
{
  # The flake's nixosModules.default sets this to nixpkgs-unstable's packages,
  # for the few that need a security fix stable doesn't have yet (Authelia)
  _module.args.heliosUnstable = lib.mkDefault null;

  imports = [
    ./options.nix
    ./lagrange.nix       # Lagrange: interfaces, VLANs, mDNS, NTP
    ./galileo.nix        # Galileo: DHCP and local names
    ./heliopause.nix     # firewall (+ Magnetosphere enforcement)
    ./magnetosphere.nix  # DNS filtering (AdGuard Home)
    ./airlock.nix        # Airlock: admin user, SSH
    ./gate.nix           # passkey / two-factor sign-in gate in front of Cockpit (optional)
    ./admin-session.nix  # admin sessions: time limits, helios-ctl while signed in
    ./tailscale.nix      # admin exit + subnet router
    ./heliosphere.nix    # filtered family exit (optional)
    ./solar-wind.nix     # push notifications (ntfy)
    ./photosphere.nix    # Cockpit pages + helios-ctl + timers
    ./radius.nix         # Optional EAP-TLS service
    ./voyager.nix        # Voyager: QoS and UPnP
    ./discovery-relay.nix # apps finding servers on other networks, e.g. Jellyfin (optional)
    ./hubble.nix         # Hubble: watchdog and traffic stats
    ./pioneer.nix        # Pioneer: print server (optional)
    ./discovery.nix      # Discovery: AI log triage (optional)
    ./rosetta.nix        # Rosetta: hardware detection, UPS, LLDP, vulnerability scan
    ./recovery.nix       # restart failed services, alert when they stay down
  ];
}
