# NixOS VM tests: nix build path:.#vmTests.<name> -L
{ self, pkgs, installerArgs }:
{
  asuswrt = pkgs.testers.runNixOSTest ./asuswrt.nix;
  router = pkgs.testers.runNixOSTest (import ./router.nix { inherit self; });
  hardening = pkgs.testers.runNixOSTest (import ./hardening.nix { inherit self; });
  passkey = pkgs.testers.runNixOSTest (import ./passkey.nix { inherit self; });
  killswitch = pkgs.testers.runNixOSTest (import ./killswitch.nix { inherit self; });
  admin-session = pkgs.testers.runNixOSTest (import ./admin-session.nix { inherit self; });
  offline-install = pkgs.testers.runNixOSTest (import ./offline-install.nix { inherit installerArgs; });
}
