# NixOS VM tests: nix build path:.#vmTests.<name> -L
{ self, pkgs, installerArgs }:
{
  router = pkgs.testers.runNixOSTest (import ./router.nix { inherit self; });
  aethon = pkgs.testers.runNixOSTest (import ./aethon.nix { inherit self; });
  hardening = pkgs.testers.runNixOSTest (import ./hardening.nix { inherit self; });
  passkey = pkgs.testers.runNixOSTest (import ./passkey.nix { inherit self; });
  killswitch = pkgs.testers.runNixOSTest (import ./killswitch.nix { inherit self; });
  discovery-relay = pkgs.testers.runNixOSTest (import ./discovery-relay.nix { inherit self; });
  admin-session = pkgs.testers.runNixOSTest (import ./admin-session.nix { inherit self; });
  release-upgrade = pkgs.testers.runNixOSTest (import ./release-upgrade.nix { inherit self; });
  offline-install = pkgs.testers.runNixOSTest (import ./offline-install.nix { inherit installerArgs; });
}
