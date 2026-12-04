{
  description = "HeliOS — a NixOS router: VLAN tiers, DNS filtering, Tailscale exits, a Cockpit UI and self-hosted push alerts";

  # nixpkgs is only used for the installer ISO and CI checks; your router's
  # flake brings its own (templates/flake.nix sets helios.inputs.nixpkgs.follows).
  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-25.11";
  # Only for packages whose security fixes stable doesn't have yet (Authelia,
  # see modules/gate.nix). Everything else comes from the router's nixpkgs.
  inputs.nixpkgs-unstable.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs = { self, nixpkgs, nixpkgs-unstable }:
    let
      system = "x86_64-linux";
      # The modules, plus nixpkgs-unstable's packages for the ones that need it
      heliosModule = { pkgs, ... }: {
        imports = [ ./modules ];
        _module.args.heliosUnstable = nixpkgs-unstable.legacyPackages.${pkgs.stdenv.hostPlatform.system};
      };
      lib = nixpkgs.lib;
      # The site template with its CHANGE-ME values filled by placeholders
      example = lib.nixosSystem {
        inherit system;
        modules = [
          self.nixosModules.default
          ./templates/site.nix
          {
            helios.admin.user = lib.mkForce "admin";
            helios.interfaces.trunkMac = lib.mkForce "02:00:00:00:00:01";
            fileSystems."/" = { device = "/dev/disk/by-label/nixos"; fsType = "ext4"; };
            fileSystems."/boot" = { device = "/dev/disk/by-label/ESP"; fsType = "vfat"; };
            boot.loader.systemd-boot.enable = true;
            system.stateVersion = "25.11";
          }
        ];
      };
      # The installer image carries everything a standard install needs, and
      # offers to download updates during the install when it finds internet
      installerArgs = { heliosSrc = self; nixpkgsSrc = nixpkgs; unstableSrc = nixpkgs-unstable; offlinePaths = import ./installer/offline.nix { inherit self nixpkgs system; }; };
      installer = lib.nixosSystem { inherit system; modules = [ (import ./installer/iso.nix installerArgs) ]; };
      # The offline image's contents come from the build graph, which needs
      # --impure; a pure evaluation (nix flake check) gets a stub that says so
      impure = builtins ? currentSystem;
      needsImpure = nixpkgs.legacyPackages.${system}.runCommand "installer-iso-needs-impure" { } ''
        echo "The offline installer image needs impure evaluation: nix build --impure .#installer-iso" >&2
        exit 1
      '';
      # The same installer without the image contents: evaluates purely, for
      # `nix flake check` (not built as an image)
      installer-check = lib.nixosSystem {
        inherit system;
        modules = [ (import ./installer/iso.nix (installerArgs // { offlinePaths = [ ]; })) ];
      };
    in
    {
      nixosModules.default = heliosModule;
      nixosModules.helios = heliosModule;
      templates.default = {
        path = ./templates;
        description = "A HeliOS site: configuration.nix, site.nix and state.json to fill in";
      };

      nixosConfigurations = { inherit example; } // lib.optionalAttrs impure { inherit installer; };
      legacyPackages.${system} = {
        vmTests = import ./tests/vm { inherit self installerArgs; pkgs = nixpkgs.legacyPackages.${system}; };
        # The real firewall rulesets tests/netns/firewall.py loads into namespaces
        heliopauseRulesets = import ./tests/netns/rulesets.nix { inherit lib example; pkgs = nixpkgs.legacyPackages.${system}; };
      };
      packages.${system} = {
        installer-iso = if impure then installer.config.system.build.isoImage else needsImpure;
        default = self.packages.${system}.installer-iso;
      };
      # `nix flake check`: the template evaluates and its firewall/system builds
      checks.${system} = {
        example = example.config.system.build.toplevel;
        # The same site with passkey sign-in on and its own domain: builds Authelia
        # (from the unstable pin) and Caddy with a DNS plugin (Cloudflare, the default)
        example-gate = (example.extendModules {
          modules = [ { helios.gate.enable = lib.mkForce true; helios.gate.domain = "helios.example.com"; } ];
        }).config.system.build.toplevel;
        # The sign-in page's name from Photosphere (state.json "gate"), site.nix
        # winning value by value, an invalid state value ignored with a warning; and
        # the gate's fixed settings (session-cookie-only authz, no HTTP/3, the
        # Authorization header kept from the gate's decision). Evaluation only.
        gate-config = let
          gateCfg = extra: (example.extendModules { modules = [ ({ lib, ... }: {
            helios.gate.enable = lib.mkForce true;
            helios.state = lib.mkForce (example.config.helios.state // {
              gate = { domain = "gate.example.org"; dnsProvider = "desec"; acmeEmail = "not an e-mail"; };
            });
          }) extra ]; }).config;
          fromState = gateCfg { };
          fromSite = gateCfg { helios.gate.domain = "site.example.com"; };
          json = c: (builtins.fromJSON (builtins.unsafeDiscardStringContext c.environment.etc."helios/config.json".text)).gate;
          a = json fromState;
          b = json fromSite;
          caddy = fromState.services.caddy;
          authz = fromState.services.authelia.instances.helios.settings.server.endpoints.authz.forward-auth;
          checks = {
            "state name" = a.ownDomain == "gate.example.org" && a.fqdn == "gate.example.org" && a.sources.domain == "state";
            "state provider" = a.dnsProvider == "desec" && a.sources.dnsProvider == "state";
            "bad e-mail ignored" = a.acmeEmail == null && a.sources.acmeEmail == null
              && lib.any (w: lib.hasInfix "gate.acmeEmail ignored" w) fromState.warnings;
            "site wins" = b.ownDomain == "site.example.com" && b.sources.domain == "site" && b.dnsProvider == "desec";
            "cookie-only authz" = authz.authn_strategies == [ { name = "CookieSession"; } ] && authz.implementation == "ForwardAuth";
            "no HTTP/3" = lib.hasInfix "protocols h1 h2" caddy.globalConfig;
            "header kept from the gate" = lib.hasInfix "header_up -Authorization" caddy.extraConfig;
            "socket handover" = fromState.systemd.services ? helios-cockpit-listen && example.config.systemd.services ? helios-cockpit-listen;
          };
          failed = builtins.attrNames (lib.filterAttrs (_: ok: !ok) checks);
        in nixpkgs.legacyPackages.${system}.runCommand "gate-config-check" { } (
          if failed == [ ] then "touch $out" else throw "gate-config: ${lib.concatStringsSep ", " failed}");
        installer = installer-check.config.system.build.toplevel;
        # The modem sees one WAN MAC whatever the router ports make the layout:
        # moving wan from lan0 (a bridge with its own MAC) to trunk0 once left a
        # cable modem bound to the old MAC and the house without IPv4
        wan-mac = let
          ext = ms: (example.extendModules { modules = ms; }).config;
          withPorts = ports: extra: ext [ extra { helios.state = lib.mkForce (example.config.helios.state
            // { hardware = [ { id = "router"; kind = "router"; inherit ports; } ]; }); } ];
          net = c: c.systemd.network;
          wan = c: { netdev = (net c).netdevs."20-wan".netdevConfig.MACAddress or null;
                     network = (net c).networks."40-wan".linkConfig.MACAddress or null; };
          trunk = "02:00:00:00:00:01";
          pin = "02:00:00:00:00:aa";
          plain = example.config;
          bridged = withPorts [ { match.name = "lan1"; mode = "access"; network = "trusted"; } ] { };
          pinned = ext [ { helios.interfaces.wanMac = lib.mkForce "02:00:00:00:00:AA"; } ];
          wanPort = withPorts [ { match.name = "wan1"; mode = "wan"; } ] { };
          wanPortPinned = withPorts [ { match.name = "wan1"; mode = "wan"; } ]
            { helios.interfaces.wanMac = lib.mkForce pin; };
          checks = [
            [ "plain layout: wan has the trunk NIC's MAC" (wan plain == { netdev = trunk; network = trunk; }) ]
            [ "bridged layout: wan keeps the trunk NIC's MAC" (wan bridged == { netdev = trunk; network = trunk; }) ]
            [ "bridged layout: lan0 has the trunk NIC's MAC"
              ((net bridged).netdevs."15-lan0".netdevConfig.MACAddress == trunk
                && (net bridged).networks."31-lan0".linkConfig.MACAddress == trunk) ]
            [ "wanMac pins wan's MAC" (wan pinned == { netdev = pin; network = pin; }) ]
            [ "a WAN port keeps its own MAC by default"
              (!((net wanPort).links."11-port-wan".linkConfig ? MACAddress) && wan wanPort == { netdev = null; network = null; }) ]
            [ "wanMac pins a WAN port's MAC"
              ((net wanPortPinned).links."11-port-wan".linkConfig.MACAddress == pin && (wan wanPortPinned).network == pin) ]
          ];
          failed = map builtins.head (builtins.filter (c: !(builtins.elemAt c 1)) checks);
        in if failed == [ ] then nixpkgs.legacyPackages.${system}.runCommand "wan-mac" { } "touch $out"
           else throw "wan-mac: ${lib.concatStringsSep "; " failed}";
        # Log AI's per-run verdict: on by default (ExecStopPost posts it to the admin-only
        # "photon" topic), off with state.json logwatch.verdicts = false. Evaluation only.
        logwatch-verdicts = let
          withLw = lw: (example.extendModules { modules = [ { helios.state = lib.mkForce (example.config.helios.state // {
            services = (example.config.helios.state.services or { }) // { logwatch.enabled = true; notifications.enabled = true; };
            logwatch = lw;
          }); } ]; }).config;
          hooked = c: lib.any (lib.hasInfix "logwatch-report") (lib.toList c.systemd.services.logwatch.serviceConfig.ExecStopPost);
          on = withLw { };
          off = withLw { verdicts = false; };
          topics = (builtins.fromJSON (builtins.unsafeDiscardStringContext on.environment.etc."helios/config.json".text)).solarWind.topics;
          checks = [
            [ "on by default" (hooked on) ]
            [ "off in state.json" (!hooked off) ]
            [ "photon topic" (topics.logwatch == "photon") ]
          ];
          failed = map builtins.head (builtins.filter (c: !(builtins.elemAt c 1)) checks);
        in if failed == [ ] then nixpkgs.legacyPackages.${system}.runCommand "logwatch-verdicts" { } "touch $out"
           else throw "logwatch-verdicts: ${lib.concatStringsSep "; " failed}";
        # Flare mutes and warm-up: pkgs/logwatch-mutes.nix accepts and refuses the same
        # mutes as helios-ctl (tests/fixtures/logwatch-mute-cases.json, which
        # tests/test_helios_ctl.py runs through helios-ctl), the shipped defaults pass,
        # and state.json's mutes and warm-up reach the unit. Evaluation only.
        logwatch-mutes = let
          mutes = import ./pkgs/logwatch-mutes.nix { inherit lib; };
          cases = lib.importJSON ./tests/fixtures/logwatch-mute-cases.json;
          withLw = lw: (example.extendModules { modules = [ { helios.state = lib.mkForce (example.config.helios.state // {
            services = (example.config.helios.state.services or { }) // { logwatch.enabled = true; notifications.enabled = true; };
            logwatch = lw;
          }); } ]; }).config;
          fan = builtins.elemAt cases.valid 1;
          lw = { mutes = [ fan { id = "u-hand"; message = "(broken"; } ]; disabledMutes = [ "avahi" ]; warmup = { count = 7; }; };
          c = withLw lw;
          env = c.systemd.services.logwatch.environment;
          tsv = lib.splitString "\n" (mutes.tsv (mutes.effective lw));
          conf = builtins.fromJSON (builtins.unsafeDiscardStringContext c.environment.etc."helios/config.json".text);
          badWarmup = withLw { warmup = { count = 1; }; };
          checks = [
            [ "valid cases accepted" (lib.all (m: mutes.muteProblem m == null) cases.valid) ]
            [ "invalid cases refused" (lib.all (m: mutes.muteProblem m != null) cases.invalid) ]
            [ "defaults pass" (lib.all (d: mutes.muteProblem d == null) mutes.catalog.defaults) ]
            [ "user's first" (lib.hasPrefix "${fan.id}\taurora\tkernel\t" (builtins.head tsv)) ]
            [ "disabled default left out" (!lib.any (lib.hasPrefix "avahi\t") tsv) ]
            [ "other defaults kept" (lib.any (lib.hasPrefix "heliopause-knock\taurora\t\t") tsv) ]
            [ "bad mute left out, with a warning" ((mutes.userMutes lw).valid == [ fan ]
              && lib.any (lib.hasInfix "logwatch.mutes: u-hand") c.warnings) ]
            [ "warm-up from state.json" (env.WARMUP == "on" && env.WARMUP_COUNT == "7" && env.WARMUP_RUNS == "3") ]
            [ "bad warm-up refused" (lib.any (x: !x.assertion && lib.hasInfix "warmup.count" x.message) badWarmup.assertions) ]
            [ "mute button url" (lib.hasSuffix ":9090/photosphere#mutes/" env.MUTE_URL) ]
            [ "severe and watch lists" (env ? SEVERE_FILE && env ? WATCH_FILE && !(env ? NOISE_FILE)) ]
            [ "custom prompt file, a bad one warned about" (env ? PROMPT_FILE
              && lib.any (lib.hasInfix "logwatch.prompt: prompt must be 20 to 2000") (withLw { prompt = "short"; }).warnings
              && !lib.any (lib.hasInfix "logwatch.prompt") (withLw { prompt = "You watch a small office router. Alert on disk errors."; }).warnings) ]
            [ "shadow mode on by default, off from state.json" (env.SHADOW == "on" && env ? MODEL_NAME
              && (withLw { shadow = false; }).systemd.services.logwatch.environment.SHADOW == "off") ]
            [ "helios-ctl gets the catalog" (conf.logwatch.mutes.defaults == mutes.catalog.defaults) ]
          ];
          failed = map builtins.head (builtins.filter (x: !(builtins.elemAt x 1)) checks);
        in if failed == [ ] then nixpkgs.legacyPackages.${system}.runCommand "logwatch-mutes" { } "touch $out"
           else throw "logwatch-mutes: ${lib.concatStringsSep "; " failed}";
        # Caddy with each DNS plugin the gate's own-domain certificate can use
        caddy-cloudflare = nixpkgs.legacyPackages.${system}.callPackage ./pkgs/caddy-dns.nix { provider = "cloudflare"; };
        caddy-desec = nixpkgs.legacyPackages.${system}.callPackage ./pkgs/caddy-dns.nix { provider = "desec"; };
      };
    };
}
