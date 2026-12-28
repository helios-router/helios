# HeliOS options. Everything specific to one household is set in your site.nix
# (copy templates/site.nix) and state.json — never in these modules.
{ config, lib, pkgs, ... }:

let
  inherit (lib) mkOption mkEnableOption types;
  cfg = config.helios;

  catalog = lib.importJSON ../pkgs/networks.json;
  drvCatalog = lib.importJSON ../pkgs/drivers.json;
  svcCatalog = lib.importJSON ../pkgs/services.json;
  dnsPresets = lib.importJSON ../pkgs/adguard-tiers.json;
  dnsResolvers = lib.importJSON ../pkgs/dns-resolvers.json;
  customDnsSlots = lib.range 1 32;
  # The sign-in page's own name and Let's Encrypt e-mail; helios-ctl checks the
  # same patterns (GATE_DOMAIN_RE, GATE_EMAIL_RE) before writing state.json
  gateDomainRegex = "([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?[.])+[a-z]{2,63}";
  gateEmailRegex = "[A-Za-z0-9._%+-]{1,64}@([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?[.])+[A-Za-z]{2,63}";
  dnsBackendPorts = lib.concatMap (tier: [ tier.dns tier.web ]) (builtins.attrValues dnsPresets)
    ++ map (name: dnsResolvers.${name}.dns) (builtins.attrNames (removeAttrs dnsResolvers [ "adguard" ]))
    ++ map (slot: 15300 + slot) customDnsSlots ++ map (slot: 15400 + slot) customDnsSlots;
  # Switchable services: site.nix gives the default, Photosphere (state.json
  # "services") can override it. Modules ask `cfg.internal.on "<id>"`.
  serviceDefaults = {
    notifications = cfg.solarWind.enable;
    vulnScan = true;
    printing = cfg.printing.enable;
    remote = cfg.heliosphere.enable;
    logwatch = cfg.logwatch.enable;
    gate = cfg.gate.enable;
  };
  on = id: ((state.services or { }).${id} or { }).enabled or serviceDefaults.${id};
  state = cfg.state;
  devices = state.devices or [ ];
  withIp = builtins.filter (d: (d.ip or null) != null) devices;

  # Networks come from state.json (edited in Photosphere → Networks); a site
  # without a "networks" list gets the five defaults. Each network's access is
  # its role's access with the network's own overrides on top.
  resolve = n: n // {
    ipv6 = n.ipv6 or null;
    access = (catalog.roles.${n.role} or (throw "network ${n.name}: unknown role ${n.role}")).access // (n.access or { });
  };
  networks = map resolve (state.networks or catalog.defaults);
  names = map (n: n.name) networks;
  configuredDnsTiers = state.dnsTiers or { };
  validDnsFiltering = filtering: builtins.isAttrs filtering
    && builtins.all (key: builtins.isBool (filtering.${key} or false))
      [ "filtering" "safeBrowsing" "parental" "safeSearch" "youtubeRestricted" ]
    && builtins.isList (filtering.blockedServices or [ ]) && lib.length (filtering.blockedServices or [ ]) <= 100
    && builtins.all (id: builtins.isString id && builtins.match "[a-z0-9_]{1,64}" id != null) (filtering.blockedServices or [ ]);
  validTier = id: tier: id != "site"
    && builtins.match "[a-z][a-z0-9-]{0,23}" id != null
    && builtins.isAttrs tier && builtins.isString (tier.label or null) && tier.label != ""
    && builtins.stringLength tier.label <= 96
    && builtins.isString (tier.resolver or null) && builtins.hasAttr tier.resolver dnsResolvers
    && (id != "default" || tier.resolver == "adguard")
    && (!(tier ? filtering) || (tier.resolver == "adguard" && validDnsFiltering tier.filtering))
    && (builtins.hasAttr id dnsPresets || (builtins.isInt (tier.slot or null) && lib.elem tier.slot customDnsSlots));
  validDnsTiers = lib.filterAttrs validTier configuredDnsTiers;
  dnsAssignments = cfg.dns.networkTiers // builtins.listToAttrs (map
    (n: lib.nameValuePair n.name n.dnsTier)
    (builtins.filter (n: n ? dnsTier) networks));
  knownDnsTier = id: builtins.isString id && (dnsPresets ? ${id} || validDnsTiers ? ${id});
  dnsNetworkTiers = lib.filterAttrs (_: id: knownDnsTier id && id != "default") dnsAssignments;
  # Per-device overrides (state.json devices[].dnsTier), matched by LAN interface and MAC.
  # An explicit "default" differs from inheriting on a VLAN that uses another tier.
  deviceDnsTiers = map (d: { iface = d.vlan; mac = lib.toLower d.mac; tier = d.dnsTier; })
    (builtins.filter (d: (d.dnsTier or null) != null && knownDnsTier d.dnsTier && lib.elem d.vlan names) devices);
  usedDnsTiers = lib.unique (builtins.attrValues dnsNetworkTiers ++ map (d: d.tier) deviceDnsTiers);
  implicitDnsTiers = lib.filterAttrs (id: _: id == "default" || lib.elem id usedDnsTiers) dnsPresets;
  dnsTiers = lib.mapAttrs (_: preset: preset // { resolver = "adguard"; }) implicitDnsTiers
    // lib.mapAttrs (id: tier:
      let ports = dnsPresets.${id} or { dns = 15300 + tier.slot; web = 15400 + tier.slot; };
      in { inherit (tier) label resolver; } // (if tier.resolver == "adguard" then
        { inherit (ports) dns web; } // lib.optionalAttrs (tier ? filtering) { inherit (tier) filtering; }
        else { inherit (dnsResolvers.${tier.resolver}) dns; })
    ) validDnsTiers;
  # Keep service listeners and published VLAN ports separate. Multiple VLANs
  # can use the same tier, with its original settings and client addresses.
  occupiedDnsPorts = dnsBackendPorts ++ [ 3493 5000 5351 5353 8080 8090 9089 9090 ]
    ++ hsPorts ++ lib.optional (on "notifications") cfg.solarWind.port;
  vlanPort = n: base: fallback:
    let preferred = base + n.vlan; in
    if n.vlan <= 999 && !(lib.elem preferred occupiedDnsPorts) then preferred else fallback + n.vlan;
  dnsNetworkPorts = builtins.listToAttrs (map (n:
    let tier = dnsTiers.${dnsNetworkTiers.${n.name} or "default"};
    in lib.nameValuePair n.name ({
      inherit (n) vlan;
      dns = vlanPort n 5300 16000;
    } // lib.optionalAttrs (tier ? web) { web = vlanPort n 3000 21000; })
  ) networks);
  dnsPublishedPorts = lib.concatMap (entry: [ entry.dns ] ++ lib.optional (entry ? web) entry.web)
    (builtins.attrValues dnsNetworkPorts);
  dnsPorts = dnsBackendPorts ++ dnsPublishedPorts;
  adguardTiers = lib.filterAttrs (_: tier: tier.resolver == "adguard") dnsTiers;
  activeProviders = lib.unique (builtins.filter (name: name != "adguard")
    (map (id: dnsTiers.${id}.resolver) usedDnsTiers));
  dnsUnits = map (name: [ "adguardhome${lib.optionalString (name != "default") "-${name}"}" "AdGuard Home (${adguardTiers.${name}.label})" ])
    (builtins.attrNames adguardTiers)
    ++ map (name: [ "helios-dns-${name}" "${dnsResolvers.${name}.label} DNS" ]) activeProviders;
  byName = lib.listToAttrs (map (n: lib.nameValuePair n.name n) networks);
  where = pred: map (n: n.name) (builtins.filter (n: pred n.access) networks);
  admins = where (a: a.admin);
  unique = l: lib.length (lib.unique l) == lib.length l;
  reserved = [ "wan" "lo" "trunk0" "rescue0" "tailscale0" "ifb4wan" "lan0" ];

  # Drivers and hardware (Photosphere → Hardware; see docs/drivers.md)
  hardware = state.hardware or [ ];
  driverOn = name: let d = drvCatalog.drivers.${name}; in
    (d.always or false) || ((state.drivers or { }).${name}.enabled or d.default);
  driverSettings = name: (state.drivers or { }).${name} or { };
  routerPorts = builtins.filter (p: (p.mode or "unused") != "unused")
    ((lib.findFirst (h: h.kind == "router") { } hardware).ports or [ ]);
  portNets = p: if p.mode == "access" then [ p.network ]
    else if p.mode == "trunk" then (if p.networks == "all" then names else p.networks) else [ ];
  macOf = p: lib.toLower (p.match.mac or "");

  # Heliosphere / Remote access settings with defaults (docs/heliosphere.md)
  hsState = state.heliosphere or { };
  hsIn = hsState.ingress or { };
  remote = {
    # lan = home networks that clients of this way in may reach (default: none)
    tailscale = { enabled = true; exitNode = true; hostname = "heliosphere"; lan = [ ]; } // (hsIn.tailscale or { });
    wireguard = { enabled = false; port = 51820; peers = [ ]; lan = [ ]; tunnel = "full"; keepalive = 25; mtu = null; } // (hsIn.wireguard or { });
    openvpn = { enabled = false; port = 1194; proto = "udp"; clients = [ ]; lan = [ ]; } // (hsIn.openvpn or { });
    proxy = { enabled = false; socksPort = 1080; httpPort = 3128; networks = [ ]; users = [ ]; } // (builtins.removeAttrs (hsIn.proxy or { }) [ "wan" ]);
    egress = { mode = "direct"; killswitch = true; proxy = null; } // (hsState.egress or { });
  };
  wanRemotePorts = lib.optional remote.wireguard.enabled remote.wireguard.port
    ++ lib.optional remote.openvpn.enabled remote.openvpn.port;
  hsPorts = wanRemotePorts
    ++ lib.optionals remote.proxy.enabled [ remote.proxy.socksPort remote.proxy.httpPort ];
  # Manual DNAT only matches WAN ingress, so only WAN-facing ports can conflict.
  portForwardReservedPorts = [ 68 546 ] ++ lib.optional cfg.tailscale.enable 41641;
  portForwards = import ./port-forwards.nix {
    inherit lib state byName;
    reservedPorts = portForwardReservedPorts ++ lib.optionals (on "remote") wanRemotePorts;
  };
in
{
  imports = [
    (lib.mkRemovedOptionModule [ "helios" "vlans" ] ''
      Networks (VLANs) now live in state.json so Photosphere can edit them:
      Photosphere → Networks, or a "networks" list as in templates/state.json.
      Without one, the five default networks are used.'')
    (lib.mkRemovedOptionModule [ "helios" "mediaServer" ] ''
      Media servers are now set per device in state.json, so Photosphere can edit them:
      Devices → edit the server → "Media server", or add to its entry
        "mediaServer": { "tcp": [ 8096 ], "udp": [ ], "networks": [ "family" ] }'')
  ];

  options.helios = {
    hostName = mkOption { type = types.str; default = "helios"; description = "Router hostname (also <hostName>.<domain>)."; };
    domain = mkOption { type = types.str; default = "home.arpa"; description = "Local DNS suffix handed out by DHCP. home.arpa is the standard for homes."; };
    timeZone = mkOption {
      type = types.nullOr types.str; default = null; example = "America/Chicago";
      description = "The router's time zone (an IANA name). Schedules (Log AI, its daily summary, the reboot window) use the router's local time. null: Photosphere's setting (System → Advanced), else UTC.";
    };

    gate = {
      enable = mkOption {
        type = types.bool;
        default = false;
        description = "Sign-in gate (Authelia + Caddy) in front of Cockpit: passkeys (preferred) or a code as the second factor. Usually switched on in Photosphere → System → Services.";
      };
      domain = mkOption {
        type = types.nullOr (types.strMatching gateDomainRegex);
        default = null;
        example = "helios.example.com";
        description = ''
          Your own name for the router's sign-in page, under a domain whose DNS is at
          `acme.dnsProvider` (Cloudflare, or deSEC, which also gives free
          yourname.dedyn.io names). The router gets a Let's Encrypt certificate for it (through a DNS
          record, so nothing is exposed), and browsers trust it without installing the
          router's own certificate. The router answers this name on your networks.
          Set the provider's API token in Photosphere → System → Account & sign-in (Passkey sign-in); it
          stays on the router, never in git. Until a certificate is issued, and if renewal keeps
          failing, the router's own certificate is used. Passkeys are tied to this name:
          changing it means registering them again.

          Usually set in Photosphere → System → Account & sign-in (state.json "gate").
          Set here, it wins over Photosphere, which then shows it read-only.
          null = Photosphere's setting, else <hostName>.<domain>.
        '';
      };
      acme.dnsProvider = mkOption {
        type = types.nullOr (types.enum [ "cloudflare" "desec" ]);
        default = null;
        description = "Where the domain's DNS is hosted: cloudflare, or desec (deSEC, free dedyn.io names). null = Photosphere's setting, else cloudflare. Set here, it wins over Photosphere.";
      };
      acme.email = mkOption {
        type = types.nullOr (types.strMatching gateEmailRegex);
        default = null;
        description = "Optional e-mail for the Let's Encrypt account (expiry warnings). null = Photosphere's setting. Set here, it wins over Photosphere.";
      };
      codeNotification = mkOption {
        type = types.nullOr (types.enum [ "code" "alert" "off" ]);
        default = null;
        description = ''
          When notifications are on, the sign-in page's one-time codes (asked for before
          adding a passkey or code) are also pushed to the admin-only topic
          (solarWind.topics.admin). "code" sends the code itself; "alert" only says one
          was asked for (each request also means someone used the admin password);
          "off" sends nothing ("Show latest code" in Photosphere always works).
          null = "alert" when solarWind.exposure is "proxy" (a server elsewhere
          terminates TLS and could read the code), else "code".
        '';
      };
    };

    admin = {
      user = mkOption { type = types.str; description = "Your login on the router (wheel, SSH)."; };
      sshKeys = mkOption { type = types.listOf types.str; default = [ ]; description = "Authorized SSH public keys (sk-ssh-ed25519 hardware keys recommended)."; };
    };

    configDir = mkOption {
      type = types.str;
      default = "/etc/nixos";
      description = "Writable checkout that holds state.json. Photosphere edits it, commits to git there and runs nixos-rebuild.";
    };
    stateFile = mkOption { type = types.str; default = "state.json"; description = "State file name inside configDir."; };
    state = mkOption {
      type = types.attrs;
      description = "Parsed state.json: set to `builtins.fromJSON (builtins.readFile ./state.json)` in site.nix.";
    };

    interfaces = {
      trunkMac = mkOption { type = types.str; description = "MAC of the NIC trunked to the switch (carries WAN + all VLANs)."; };
      rescueMac = mkOption { type = types.nullOr types.str; default = null; description = "MAC of a spare NIC used as an out-of-band rescue port (static IP, password SSH). null = none."; };
      rescueAddress = mkOption { type = types.str; default = "192.168.255.1"; description = "Rescue port address (/24). Plug a laptop in with .2."; };
      wanVlan = mkOption { type = types.ints.between 2 4094; default = 10; description = "VLAN the modem is on at the switch."; };
      wanMac = mkOption {
        type = types.nullOr (types.strMatching "([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}");
        default = null;
        description = ''
          MAC the router shows the modem on wan. null = the trunk NIC's MAC (trunkMac)
          when the modem is on the WAN VLAN, or the WAN port's own MAC when a router
          port is mapped as WAN. It stays the same when router ports change the
          layout. Many cable modems serve only the first MAC they see until they are
          power-cycled, so pin this to the MAC the modem already knows (`ip link show
          wan`) to change hardware or layout without a power-cycle.
        '';
      };
    };

    tailscale = {
      enable = mkOption { type = types.bool; default = true; };
      authKeyFile = mkOption { type = types.str; default = "/var/lib/tailscale/authkey"; };
      loginServer = mkOption {
        type = types.nullOr (types.strMatching "https://[^ ]+");
        default = null;
        example = "https://headscale.example.com";
        description = "Your own Headscale (or other) control server instead of Tailscale's. null = Tailscale's own. Used by the router and Heliosphere.";
      };
      tag = mkOption { type = types.str; default = "tag:helios"; description = "Tag advertised by the router node (must exist in your tailnet policy)."; };
      adminExit = mkOption { type = types.bool; default = true; description = "Advertise the router as an unfiltered exit node (restrict it to yourself in tailnet grants)."; };
      advertiseRoutes = mkOption { type = types.bool; default = true; description = "Advertise the networks with \"tailnet\" access as subnet routes."; };
    };

    heliosphere = {
      enable = mkEnableOption "Heliosphere, a second, DNS-filtered Tailscale exit node (NixOS container) for family use";
      tag = mkOption { type = types.str; default = "tag:heliosphere"; };
      authKeyFile = mkOption { type = types.str; default = "/var/lib/heliosphere/tailscale/authkey"; };
      publicHost = mkOption {
        type = types.nullOr types.str;
        default = null;
        example = "home.example.com";
        description = "Name or IP that WireGuard/OpenVPN client configs connect to. null = the WAN IP at the time a client is added (may change).";
      };
    };

    solarWind = {
      enable = mkOption { type = types.bool; default = true; description = "Notifications (internally \"Solar Wind\"): self-hosted ntfy push notifications."; };
      port = mkOption { type = types.port; default = 2586; };
      exposure = mkOption {
        type = types.enum [ "local" "proxy" "funnel" ];
        default = "local";
        description = ''
          How phones reach the notification server:
            local  — only from admin networks and Tailscale (no internet exposure)
            proxy  — a reverse proxy you run elsewhere (e.g. Caddy on a VPS) forwards to the router over Tailscale;
                     see templates/Caddyfile.solarwind
            funnel — Tailscale Funnel publishes it at https://<host>.<tailnet>.ts.net — no domain or VPS needed
        '';
      };
      publicUrl = mkOption { type = types.nullOr types.str; default = null; description = "URL phones subscribe to, e.g. https://alerts.example.com or https://helios.your-tailnet.ts.net. Required for proxy/funnel."; };
      iosRelay = mkOption { type = types.bool; default = false; description = "Let iPhones get instant push via ntfy.sh (only message IDs are relayed; content stays on your server)."; };
      topics = {
        flare = mkOption { type = types.str; default = "flare"; description = "Urgent topic: critical logs, trap hits, failures."; };
        aurora = mkOption { type = types.str; default = "aurora"; description = "Informational topic: internet back, AI log summaries, backups."; };
        admin = mkOption { type = types.str; default = "corona"; description = "Admin-only topic: sign-in codes and alerts from the passkey gate. Only the router (write) and the admin's phone login (read) have access; don't share that login with family phones."; };
        logwatch = mkOption { type = types.str; default = "photon"; description = "Admin-only, low-priority topic: Log AI's own verdict after every run (\"nothing unusual\", \"3 new patterns, likely harmless\"), or a one-line status when a run fails or is skipped. Same access as the admin topic. Turn it off in Photosphere → Log AI (\"Send each run's verdict\")."; };
      };
    };

    printing = {
      enable = mkEnableOption "a CUPS print server for USB printers, shared to networks with printing access";
      drivers = mkOption { type = types.listOf types.package; default = [ ]; description = "CUPS driver packages (leave empty for driverless/IPP-USB printers)."; };
      unfreeDrivers = mkOption { type = types.listOf types.str; default = [ ]; description = "Package names of proprietary drivers to allow, e.g. [ \"canon-cups-ufr2\" ]."; };
      ippUsb = mkOption { type = types.bool; default = true; description = "Enable ipp-usb for driverless USB printers."; };
    };

    logwatch = {
      enable = mkEnableOption "AI triage of journal warnings with a small local model";
      model = mkOption { type = types.str; default = "/var/lib/llm/model.gguf"; };
      backend = mkOption { type = types.enum [ "vulkan" "cpu" "cuda" "rocm" "remote" ]; default = "vulkan"; description = "Local llama.cpp container backend (Vulkan, CPU, NVIDIA CUDA, or AMD ROCm), or an existing remote server (remoteUrl)."; };
      remoteUrl = mkOption { type = types.nullOr types.str; default = null; description = "llama.cpp server URL when backend = remote."; };
      photosphereUrl = mkOption {
        type = types.nullOr types.str; default = null; example = "https://router.example.com:9090";
        description = "Where the Mute button on a Log AI notification opens Photosphere (no trailing /). Default: the passkey gate's address when it's on, else https://<hostName>.<domain>:9090.";
      };
      digest = {
        enable = mkOption {
          type = types.nullOr types.bool; default = null;
          description = "The daily summary: once a day, Log AI looks at the whole day before for connections. null: Photosphere's setting (default on).";
        };
        time = mkOption {
          type = types.nullOr (types.strMatching "([01][0-9]|2[0-3]):[0-5][0-9]"); default = null; example = "10:00";
          description = "When the daily summary runs (local time, plus up to 20 minutes). null: Photosphere's setting (default 10:00). Keep it in the daytime: an \"act now\" summary also goes to Flare, but only between 08:00 and 22:00.";
        };
      };
      fetch = {
        enable = mkOption {
          type = types.bool; default = true;
          description = ''
            Download the model into /var/lib/llm (helios-ai-model.service) when it isn't
            there yet, check its pinned sha256, and start Log AI once it's in place. The
            file name comes from the model in use: the Photosphere preset
            (Qwen3-1.7B-Q8_0.gguf by default), or helios.logwatch.model.
          '';
        };
        url = mkOption {
          type = types.nullOr types.str; default = null;
          example = "https://mirror.example.com/models/Qwen3-1.7B-Q8_0.gguf";
          description = ''
            Where to download the model from (http or https: the sha256 is checked either
            way). null: Hugging Face's copy of the selected preset. Set it, with sha256, to
            download a model helios.logwatch.model names, or to use a mirror.
          '';
        };
        sha256 = mkOption {
          type = types.nullOr (types.strMatching "[0-9a-f]{64}"); default = null;
          description = "The model file's sha256 (lowercase hex). null: the selected preset's pinned hash.";
        };
      };
    };

    internal = mkOption {
      type = types.attrs;
      internal = true;
      description = "Derived values shared between HeliOS modules.";
    };

    vulnixScanner = mkOption {
      type = types.str;
      internal = true;
      default = "${pkgs.callPackage ../pkgs/vulnix.nix { }}/bin/vulnix";
      defaultText = lib.literalMD "nixpkgs' vulnix with HeliOS's patch (pkgs/vulnix.nix)";
      description = ''
        The scanner helios-vulnix runs (with --system --closure --whitelist --json --cache-dir). The VM tests
        swap in a stand-in that asks the Nix daemon the same questions but needs no
        internet for the NVD feed.
      '';
    };
  };

  config = {
    # A headless router doesn't need the NixOS HTML manual (man pages stay). It's
    # also the heaviest thing to rebuild when the NixOS version string changes.
    documentation.nixos.enable = lib.mkDefault false;

    assertions = [
      { assertion = builtins.all (d: lib.elem (d.directDns or "inherit") [ "inherit" "block" "block-encrypted" ]
          && ((d.directDns or "inherit") == "inherit" || (builtins.match "([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}" (d.mac or "") != null
            && builtins.any (n: n.name == d.vlan && n.role != "mgmt") networks))) devices;
        message = "state.json devices: Direct DNS blocking requires a valid policy, MAC and non-management LAN"; }
      { assertion = builtins.all knownDnsTier (builtins.attrValues dnsAssignments);
        message = "DNS tier assignments must name Default, a legacy preset or a defined tier"; }
      { assertion = builtins.all (d: (d.dnsTier or null) == null || (knownDnsTier d.dnsTier
          && builtins.match "([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}" (d.mac or "") != null)) devices;
        message = "state.json devices: a DNS override must name Default, a legacy preset or a defined tier, on a device with a valid MAC"; }
      { assertion = configuredDnsTiers == validDnsTiers
          && unique (lib.mapAttrsToList (_: tier: tier.slot)
            (lib.filterAttrs (id: _: !(dnsPresets ? ${id})) validDnsTiers));
        message = "state.json dnsTiers: invalid tier definition or duplicate custom listener slot"; }
      { assertion = unique dnsPublishedPorts && !(builtins.any (port: lib.elem port occupiedDnsPorts) dnsPublishedPorts);
        message = "A VLAN DNS or AdGuard web port conflicts with another router service"; }
      { assertion = !(on "notifications") || !(lib.elem cfg.solarWind.port dnsPorts);
        message = "The notifications port conflicts with a reserved DNS or AdGuard web port"; }
      { assertion = cfg.tailscale.loginServer == null || cfg.solarWind.exposure != "funnel";
        message = "helios.solarWind.exposure = \"funnel\" needs Tailscale's own servers; with tailscale.loginServer (Headscale) use \"local\" or \"proxy\""; }
      { assertion = !(builtins.any (n: lib.elem n.prefix [ "10.60.0" "10.61.0" "10.62.0" ]) networks);
        message = "state.json networks: 10.60.0, 10.61.0 and 10.62.0 are reserved for Remote access (Heliosphere)"; }
      { assertion = unique hsPorts && !(builtins.any (p: lib.elem p ([ 22 67 123 443 2586 3493 5353 9090 41641 ] ++ dnsPorts)) hsPorts);
        message = "state.json heliosphere: ports must be distinct and not one the router itself uses"; }
      { assertion = builtins.all (m: builtins.all (n: lib.elem n names) remote.${m}.lan) [ "tailscale" "wireguard" "openvpn" ];
        message = "state.json heliosphere: a way in's \"lan\" names a network that doesn't exist"; }
      { assertion = !remote.proxy.enabled || (remote.proxy.users != [ ] && remote.proxy.networks != [ ]);
        message = "state.json heliosphere: the proxy needs at least one user and at least one network (it is never offered on the internet)"; }
      { assertion = lib.elem remote.egress.mode [ "direct" "wireguard" "openvpn" "proxy" ] && (remote.egress.mode != "proxy" || remote.egress.proxy != null);
        message = "state.json heliosphere: egress mode must be direct, wireguard, openvpn or proxy (proxy needs egress.proxy)"; }
      { assertion = builtins.all (x: builtins.match "[A-Za-z0-9_-]{1,64}" x.name != null) (state.printing.printers or [ ])
          && lib.length (builtins.filter (x: x.default or false) (state.printing.printers or [ ])) <= 1;
        message = "state.json printing: printer names are letters, digits, - and _ (max 64), and at most one is the default"; }
      { assertion = admins != [ ];
        message = "state.json networks: at least one network needs admin access, or you lock yourself out"; }
      { assertion = unique names && unique (map (n: n.vlan) networks) && unique (map (n: n.prefix) networks);
        message = "state.json networks: names, VLAN ids and prefixes must be unique"; }
      { assertion = !(lib.elem cfg.interfaces.wanVlan (map (n: n.vlan) networks));
        message = "state.json networks: VLAN ${toString cfg.interfaces.wanVlan} is the WAN VLAN"; }
      { assertion = builtins.all (n: builtins.match "[a-z][a-z0-9]{0,11}" n != null && !(lib.elem n reserved)) names;
        message = "state.json networks: names must be 1-12 lowercase letters/digits, not ${lib.concatStringsSep ", " reserved}"; }
      { assertion = builtins.all (d: lib.elem d.vlan names) devices;
        message = "state.json: a device is on a network that doesn't exist"; }
      { assertion = builtins.all (p: builtins.all (n: lib.elem n names) (portNets p)) routerPorts;
        message = "state.json hardware: a router port uses a network that doesn't exist"; }
      { assertion = lib.length (builtins.filter (p: p.mode == "wan") routerPorts) <= 1;
        message = "state.json hardware: only one router port can be the WAN port"; }
      { assertion = !(builtins.any (p: lib.elem (macOf p) (map lib.toLower ([ cfg.interfaces.trunkMac ] ++ lib.optional (cfg.interfaces.rescueMac != null) cfg.interfaces.rescueMac))) routerPorts);
        message = "state.json hardware: the trunk NIC and the rescue port can't be mapped as router ports"; }
      { assertion = builtins.all (p: (p.match ? mac) != (p.match ? name)) routerPorts;
        message = "state.json hardware: each router port matches either a MAC or a (switch-chip) port name"; }
      { assertion = builtins.all (n: builtins.all (t: lib.elem t names) (if n.access.reach == "all" then [ ] else n.access.reach)) networks;
        message = "state.json networks: \"reach\" names a network that doesn't exist"; }
      { assertion = cfg.solarWind.exposure == "local" || cfg.solarWind.publicUrl != null;
        message = "helios.solarWind.publicUrl is required when exposure is \"${cfg.solarWind.exposure}\""; }
      { assertion = cfg.solarWind.exposure != "funnel" || cfg.tailscale.enable;
        message = "helios.solarWind.exposure = \"funnel\" needs helios.tailscale.enable"; }
      { assertion = !(on "logwatch") || cfg.internal.logwatchBackend != "remote" || cfg.logwatch.remoteUrl != null;
        message = "helios.logwatch.remoteUrl is required when backend = \"remote\""; }
      { assertion = !(on "logwatch") || cfg.internal.logwatchBackend != "rocm" || pkgs.stdenv.hostPlatform.isx86_64;
        message = "The upstream llama.cpp ROCm container requires x86_64."; }
    ];

    helios.internal = rec {
      logwatchBackend = let saved = state.logwatch.backend or "site";
        in if saved == "site" then cfg.logwatch.backend else saved;
      inherit gateDomainRegex gateEmailRegex;
      inherit devices withIp;
      # Devices that serve media (state.json "mediaServer": { tcp, udp, networks })
      mediaServers = builtins.filter (d: (d.mediaServer or null) != null) withIp;
      ipsWhere = pred: map (d: d.ip) (builtins.filter pred withIp);
      # nft refuses "elements = { }", so only emit the line when there is something
      nftElems = ips: lib.optionalString (ips != [ ]) "elements = { ${lib.concatStringsSep ", " ips} }";
      inherit catalog networks names byName where admins;
      # mDNS reflection (Firewall → App discovery): networks with "mdns" access, unless
      # state.json "mdnsReflection" turns it off everywhere
      mdnsNetworks = if ((state.mdnsReflection or { }).enabled or true) then where (a: a.mdns) else [ ];
      # LAN-side UDP ports the router uses itself: a custom discovery app can't take one
      discoveryReservedPorts = [ 1812 1813 1900 3493 5351 5353 41641 51820 ] ++ dnsPorts;
      inherit drvCatalog hardware driverOn driverSettings routerPorts portNets remote on;
      upsDevices = builtins.filter (h: h.kind == "ups") hardware;
      # Interface name for a router port: switch-chip ports keep theirs, NICs get p<mac>
      inherit dnsNetworkTiers deviceDnsTiers dnsNetworkPorts dnsTiers adguardTiers dnsResolvers activeProviders dnsUnits;
      manualMappings = lib.concatMap (f: lib.optionals f.enabled f.mappings) portForwards;
      manualPublicPorts = lib.unique (map (m: m.publicPort) manualMappings);
      portIface = p: if p.mode == "wan" then "wan"
        else if p.match ? name then p.match.name else "p" + lib.replaceStrings [ ":" ] [ "" ] (macOf p);
      vlanOf = name: byName.${name}.vlan;
      gw = name: "${byName.${name}.prefix}.1";
      net = name: "${byName.${name}.prefix}.0/24";
      # The router's "home" address (first admin network): Cockpit, Solar Wind, its own name
      # (falls back so a config with no admin network reaches its assertion instead of crashing)
      adminGw = if admins != [ ] then gw (lib.head admins) else if names != [ ] then gw (lib.head names) else "127.0.0.1";
      solarWindUrl = "http://127.0.0.1:${toString cfg.solarWind.port}";
      solarWindTokenFile = "/var/lib/helios/solarwind-token";
      ifaces = [ "wan" ] ++ names
        ++ lib.optional cfg.tailscale.enable "tailscale0"
        ++ lib.optional (on "remote") "ve-heliosphere"
        ++ [ "trunk0" ];
    };

    # Everything helios-ctl / Photosphere need to know, generated from the options
    environment.etc."helios/config.json".text = builtins.toJSON {
      inherit (cfg) hostName domain configDir stateFile;
      radius = { enabled = cfg.radius.enable; inherit (cfg.radius) grants qualifiedDataVlans; };
      timeZone = { site = cfg.timeZone; saved = state.system.timeZone or null; applied = config.time.timeZone; };
      admin = { inherit (cfg.admin) user; sshKeys = builtins.length cfg.admin.sshKeys; totpDir = "/var/lib/helios/totp"; inherit (config.users) mutableUsers; };
      gate = cfg.internal.gate // { rescue = cfg.interfaces.rescueMac != null; };
      inherit (cfg.interfaces) wanVlan;
      networks = networks;
      roles = catalog.roles;
      accessHelp = catalog.access;
      defaultNetworks = catalog.defaults;
      driverCatalog = drvCatalog;
      recovery = { units = cfg.internal.recoveryUnits or [ ]; cooldownMin = 30; maxPerDay = 6; };
      serviceCatalog = svcCatalog;
      inherit serviceDefaults;
      nixosReleases = lib.importJSON ../pkgs/nixos-release.json;
      profileCatalog = lib.importJSON ../pkgs/profiles.json;
      firewallCatalog = lib.importJSON ../pkgs/firewall-catalog.json;
      firewallPolicy = true;
      firewallApplied = state.firewall or { };
      discoveryRelay = state.discoveryRelay or { };
      discoveryRelayCatalog = (lib.importJSON ../pkgs/discovery-relay.json).services;
      discoveryReservedPorts = [ 1812 1813 1900 3493 5351 5353 41641 51820 ] ++ dnsPorts;
      mdnsReflection = { enabled = (state.mdnsReflection or { }).enabled or true; };
      inherit portForwardReservedPorts;
      portForwardsApplied = portForwards;
      dns = { networkTiers = dnsNetworkTiers; networkPorts = dnsNetworkPorts; siteNetworkTiers = cfg.dns.networkTiers; tiers = dnsTiers;
        deviceOverrides = true; deviceTiers = lib.listToAttrs (map (d: lib.nameValuePair d.mac d.tier) deviceDnsTiers);
        presets = dnsPresets; resolvers = dnsResolvers; slots = customDnsSlots; reservedPorts = dnsPorts; };
      printing = {
        enabled = on "printing";
        catalog = (lib.importJSON ../pkgs/printing.json).drivers;
        # site.nix drivers (often proprietary), by package name, so Photosphere can list them
        siteDrivers = map lib.getName cfg.printing.drivers;
        testPage = "${pkgs.libcupsfilters}/share/cups/data/testprint";
      };
      logwatch = {
        enabled = on "logwatch";
        backend = cfg.internal.logwatchBackend;
        catalog = lib.importJSON ../pkgs/logwatch-models.json;
        mutes = lib.importJSON ../pkgs/logwatch-mutes.json;
        site = { inherit (cfg.logwatch) backend model remoteUrl; digest = { enabled = cfg.logwatch.digest.enable; inherit (cfg.logwatch.digest) time; }; };
        llama = lib.importJSON ../pkgs/llama-cpp.json;
      };
      inherit (cfg.interfaces) trunkMac rescueMac;
      detectFile = "/var/lib/helios-detect/hardware.json";
      vulnixSummary = "/var/lib/helios/vulnix-summary.json";
      ifaces = cfg.internal.ifaces;
      firewallTable = "heliopause";
      services = lib.filter (s: s != null) [
        [ "kea-dhcp4-server" "DHCP" ]
        [ "nftables" "Heliopause (firewall)" ]
        (if (state.qos.enabled or false) then [ "helios-sqm" "QoS" ] else null)
        (if (state.upnp.enabled or true) then [ "miniupnpd" "UPnP" ] else null)
        [ "chronyd" "NTP" ]
        (if cfg.tailscale.enable then [ "tailscaled" "Tailscale (admin exit)" ] else null)
        (if on "remote" then [ "container@heliosphere" "Remote access" ] else null)
        (if on "notifications" then [ "ntfy-sh" "Notifications (ntfy)" ] else null)
        (if on "printing" then [ "cups" "Printing" ] else null)
        (if on "logwatch" && cfg.internal.logwatchBackend != "remote" then [ "llama-cpp" "Log AI" ] else null)
        (if on "logwatch" then [ "logwatch.timer" "Log watcher" ] else null)
        [ "helios-uplink.timer" "Outage monitor" ]
        [ "helios-backup.timer" "Config backup" ]
        [ "helios-detect.timer" "Hardware detection" ]
        [ "helios-vulnix.timer" "Vulnerability scan" ]
        (if driverOn "lldp" then [ "lldpd" "Neighbour discovery (LLDP)" ] else null)
        (if driverOn "nut" && builtins.any (h: h.kind == "ups") hardware then [ "upsmon" "UPS monitor" ] else null)
      ] ++ dnsUnits;
      solarWind = {
        inherit (cfg.solarWind) exposure publicUrl topics;
        enable = on "notifications";
        url = cfg.internal.solarWindUrl;
        lanUrl = "http://${cfg.internal.adminGw}:${toString cfg.solarWind.port}";
        tokenFile = cfg.internal.solarWindTokenFile;
      };
      heliosphere = {
        enabled = on "remote";
        inherit (cfg.heliosphere) publicHost;
        dir = "/var/lib/heliosphere";
        container = "heliosphere";
        inherit (cfg.heliosphere) authKeyFile tag;
        wgSubnet = "10.61.0";
        ovpnSubnet = "10.62.0";
      };
      reservedNames = [ cfg.hostName "heliosphere" ];
      tailscale = { inherit (cfg.tailscale) enable authKeyFile tag loginServer; };
      # MAC maker table: Hardware → "Found on your network" names switches and APs by maker
      ouiFile = "${pkgs.nmap}/share/nmap/nmap-mac-prefixes";
    };
  };
}
