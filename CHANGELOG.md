# Changelog

Notable changes to HeliOS. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/). Until the first tagged release, routers
track `main` through the flake, and the commit hash is the version.

## [Unreleased]

### Added
- **Ready-made commands for the access point.** In **Devices → Hardware**, **AP commands** on a
  paired Aethon AP writes the exact commands to run on the AP over SSH: sign in, allow HeliOS to
  move a Wi-Fi network to one of your networks or rename it, take that back, or unassign a
  network. Photosphere fills in the AP's address, its management VLAN and HeliOS's address on
  it, so for the first grant you only type in the uplink name the AP prints. Each command has a
  Copy button. Nothing is sent to the AP from there: only the AP's owner can grant changes.
- **Several Wi-Fi networks on one VLAN (alpha).** With Aethon 0.1.0-alpha.5 or later on the AP,
  Photosphere also offers a granted network that another guest Wi-Fi network already uses, so
  both bands of a guest network (for example its 2.4 GHz and 5 GHz slots) can share one VLAN.
  The preview says which Wi-Fi network already uses it; only the one being moved drops off
  briefly. HeliOS keeps the move only when a device on that Wi-Fi network itself gets an
  address on the VLAN: devices on the other band don't count. Older Aethon agents still give
  each VLAN to one Wi-Fi network.
- **Change access points from Photosphere (alpha).** In **Devices → Hardware**, an AP running
  Aethon 0.1.0-alpha.4 or later lists its Wi-Fi networks. Where you allowed it on the AP with
  `aethon grant`, you can move a guest Wi-Fi network onto one of your networks (for example, a
  guest network onto IoT) and rename Wi-Fi networks. A move is checked before it's kept:
  HeliOS confirms it only once a device on that Wi-Fi gets an address on the new network, or
  you choose to keep it with nobody connected. Otherwise the AP undoes it by itself within two
  minutes. Once confirmed, the AP keeps the network on its VLAN after reboots and Wi-Fi
  restarts. A rename restarts all Wi-Fi on that AP, and devices must rejoin by the new name.
  New names must be visible text, with no space at either end. Hidden characters in Wi-Fi
  names an AP reports, such as invisible or direction-changing ones, are shown as `⟨U+XXXX⟩`.
  HeliOS can never change what you granted or move a network back to the AP's main LAN.
  See [Access points and Aethon](https://github.com/helios-router/helios/wiki/Access-Points-and-Aethon).
- **NixOS release upgrades from Photosphere**, on **System → Updates**. A new NixOS release is
  a major upgrade, so it has its own card, apart from regular updates. The card shows when
  your release stops getting security fixes, what can go wrong if you upgrade and what
  happens if you stay, and asks you to confirm both that you read this and that you can
  reach the router. HeliOS builds the new release first, without changing anything. You then
  choose when to restart into it. Until you select **Keep**, any restart goes back to the old
  release, and AdGuard's settings go back with it. **Overview** warns 60 days before
  support ends. No more editing `flake.nix` over SSH.
- Sort by column in Photosphere. On Devices, click a header (Device, Maker, Network,
  Address, DNS Profile, Firewall groups, Seen) to sort, click again to reverse, and a
  third time for the usual order; on a phone, use **Sort by** above the list. Addresses
  sort by number, so `.9` comes before `.10`. The Mutes table, UPnP open ports and the
  Hardware tab's "Found on your network" list sort too. Your browser remembers each
  choice. Firewall rules aren't sortable: their order is the order they're checked in.
- **Firewall → App discovery**: HeliOS can help apps find a server on another network.
  Turn on **Help apps find Jellyfin** (or **Emby**) and pick the networks to answer on. A
  Jellyfin app (Roku, Android TV, phones) searching from one of them then finds a server on
  another network, so you no longer type its address by hand. It never opens access by
  itself: HeliOS announces a server only to the devices your firewall rules already let
  reach it on the app's port (first match wins, as in the rules), and stays quiet
  otherwise. Off by default; its UDP port opens only on the networks you pick, and only
  while it's on.
- **Custom discovery apps**: add your own app on the same page (**Add custom app**) for
  anything that finds its server with a fixed UDP question and a JSON answer. Its port
  can't be one the router uses, and it follows your rules the same way.
- **mDNS reflection** (printers, AirPlay, Chromecast) now has its own card on App
  discovery: one switch turns it off everywhere, and the network ticks are the same as each
  network's "mDNS" access. It stays on by default, so nothing changes until you switch it.

### Changed
- An app that keeps retrying the router's web page no longer sends an urgent alert.
  When a device on a non-admin network makes more than ten tries on the router's web
  ports, you now get a quiet notice (Aurora) instead of a critical Flare. Those tries
  also no longer hide the device's other attempts for an hour: a try on an admin port
  (SSH, Cockpit and the rest) or on a third different port still raises a critical
  Flare. Everything that was blocked before still is.
- **One entry per access point in Hardware.** The separate *Aethon & Wi-Fi authorization* card
  is gone: each access point in **Switches and access points** now carries its Aethon badge,
  Wi-Fi table (**Move**, **Rename**), **Survey**, **AP commands** and pairing buttons. Adding an
  access point opens Aethon's **Set up** straight away. On an AP HeliOS can change through
  Aethon, the checklist lists only its wired ports. Survey now only shows what the AP reports;
  which network each Wi-Fi network should be on is set in the AP's **Edit**.
- **HeliOS updates now bring NixOS security fixes too.** An update moves the router to the
  NixOS packages that HeliOS version was tested with. Before, those packages stayed as they
  were until you updated them by hand. HeliOS leaves a customised `nixpkgs` input alone and
  never moves it to older packages.
- HeliOS now builds on NixOS 26.11. The 25.11 release stopped getting security fixes at the
  end of June 2026. New installs use 26.11 automatically. On an existing router, do
  this over SSH, not from Photosphere: it needs a restart, and going back to 25.11 stops
  DNS unless you restore AdGuard's settings.
  1. Back them up: `sudo cp -a /var/lib/helios-adguard /var/lib/helios-adguard.before-26.11`
  2. In `/etc/nixos/flake.nix`, change `nixpkgs.url` to `github:NixOS/nixpkgs/nixos-26.11`.
  3. `cd /etc/nixos && sudo nix flake update nixpkgs helios && sudo nixos-rebuild boot`
  4. `sudo git -C /etc/nixos -c user.name=helios -c user.email=helios@localhost commit -m "Move to NixOS 26.11" -- flake.nix flake.lock`
  5. `sudo reboot`
- The Aethon controller connection is tested to negotiate the post-quantum key exchange
  X25519MLKEM768 with agents that support it, and to keep working with older agents that
  only offer classical key exchange. Nothing to do; the pinned certificate check is unchanged.
- Firewall rules: the order controls are tidier. The drag grip sits beside the position
  number, centred, with the up and down arrows directly beneath the number.
- **Reordering firewall rules works by drag on phones too.** Each rule has a grip you can
  drag with a mouse, finger or pen, with a line showing where it lands and the page
  scrolling at the edges. It also works while the list is filtered to one device. Type a
  number in a rule's position box to move it in one step; the ↑/↓ buttons stay.

### Fixed
- The weekly **vulnerability scan reported CVEs that NixOS had already patched**, such as
  one in libssh2: the scanner (vulnix) couldn't see the patches of packages built the newer
  way. It now can. Seven matches checked by hand that don't apply to the router (avahi,
  bison, brotli, git, glibc, unbound and zlib) are also left out.
- Log AI counts a program's crash as one warning that names the program. It used to read the
  whole stack trace as warnings (29 "new" ones from one crashing printer-driver helper).
- Log AI's daily summary leaves out findings that only restate a counter with nothing to
  do, such as a phone's normal web knock.
- Photosphere no longer keeps running an old version after HeliOS updates. Cockpit lets
  browsers keep its pages for a long time, so after an update the browser could run the old
  Photosphere against the new router until a hard refresh (Ctrl+Shift+R). Photosphere now
  notices that its cached files are out of date and reloads itself once with the new ones.
- **Survey** on an Aethon AP in **Devices → Hardware** now shows its Wi-Fi networks and their
  **Move** buttons as soon as it finishes, without reloading the page. Once the last survey
  is more than 5 minutes old, the card says so and asks for a new one.
- Log AI's daily summary now says when the router went off without shutting down (a power
  cut, a hang or a reset). On 2026-12-24 it called the journal file left open by a power cut
  "corruption" and suggested checking the disk.
- Log AI: harmless notices at every boot (kernel hardware and firmware notes, D-Bus, lldpd,
  systemd-oomd, ntfy) are muted, and lines that quote a Nix store path no longer count as
  new after each update.
- Photosphere shows up in Cockpit again on NixOS 26.11. After the move to 26.11, signing in
  only showed Cockpit's own pages and Photosphere was "not found". The router itself
  and `helios-ctl` over SSH were not affected.
- Devices on your networks get their addresses soon after the router starts, even when the
  internet is down or the modem is slow. DHCP used to wait up to two minutes for the
  internet connection first. It also picks up by itself when the switch starts more slowly
  than the router, as after a power cut.
- Remote access through an upstream proxy (SOCKS5 or HTTP) works again on NixOS 26.11. Its
  newer `tun2socks` refused the options HeliOS started it with, so the tunnel never came up.
  HeliOS also turns down its logging, because the new version logs the proxy's password.
- Log AI's daily summary drops a finding whose title names nothing in the lines it cites,
  or that repeats a finding you marked wrong. On 2026-12-16 the model copied "Nix daemon
  refusing its user" from the feedback note on an earlier wrong finding and pinned it on
  the firewall fact.
- A USB printer switched on or plugged in after the print server started is now picked
  up by itself: HeliOS restarts CUPS when one appears, so you no longer restart it by
  hand. It waits for jobs that are printing to finish first; a job still waiting for
  its printer doesn't count.
- Log AI: AdGuard Home's "creating dhcpv6 server" warning at every start is muted (its
  DHCP server is off; Kea hands out leases), and the daily summary no longer repeats an
  example from its own instructions as a finding ("Nix daemon refuses its user" on 2026-12-13).
- The weekly **vulnerability scan reported build tools** that never run on the router
  (a Go bootstrap compiler, Ruby, ShellCheck, ...): vulnix followed every package's build
  inputs. It now scans only what's installed in the running system (`vulnix --closure`),
  so the list and the "new critical/high" notification are about the router itself.
- Log AI turned one AdGuard Home upstream outage into dozens of "new" warnings: each
  DNS-over-HTTPS error quotes its own query, so every name looked up was a pattern of its
  own (29 in one hour on 2026-12-12, too many for the daily summary's model to answer).
  The query is now replaced with `...`, so one outage is one pattern per AdGuard instance.
- The daily summary could give a successful run as the reason a HeliOS tool failed
  ("log check failed: {"ok":true,...}"). It now quotes only an error line, or else how
  the unit ended (for example "it ended with result 'timeout'").
- Log AI no longer lists routine print-server lines as new warnings: CUPS's HTTP access
  log (print jobs, the admin page, adding a printer), a browser refusing the CUPS page's
  self-signed certificate, CUPS looking for colord (which the print server doesn't run),
  and its notice that PPD printer drivers are deprecated. Failed sign-ins to the CUPS
  admin page still show up. All are default mutes under System → Mutes.
- On a phone, the Hardware page was wider than the screen, cutting off text and the
  Set up buttons. Cards now fit the screen and wide tables scroll inside them; this also
  fixes the same overflow on the Services page.
- On a phone, the Printing, Networks and System → Mutes pages scrolled sideways. Their
  wide tables now scroll inside their cards.
- Log AI no longer reports two harmless lines as warnings: ntfy's periodic "Server stats"
  line (its counters are named `*_failure`, and Podman files it as an error) and AdGuard
  Home dropping a malformed DNS packet from a device ("buffer size too small"). Both are
  default mutes you can switch off under System → Mutes.
- Log AI's daily summary could list a warning with no text (and a large count): the
  blank lines inside multi-line log messages were counted as one empty pattern. They're
  now dropped before Log AI looks at the lines.
- `helios-vulnix.service`: allow access to `/nix/var/nix/daemon-socket` under
  `ProtectSystem=strict` so `vulnix --system` can query the Nix store, and
  treat `vulnix` exit code 1 as a failure instead of running `vulnix-report`
  on an empty report.
- The weekly **vulnerability scan never ran** on routers with the default hardening:
  the Nix daemon only accepts `@wheel` (`allowed-users`) and refused the scan's
  dynamic user. The scan now runs as its own system user `helios-vulnix`, allowed to
  talk to the daemon (never a trusted user), with the same sandbox and its own home
  and cache. A failed NVD download is retried twice. A scan that still can't run is
  reported as "vulnerability scan couldn't run: <reason>" (one notification, and on
  Photosphere → Hardware with the last successful scan), instead of a parse error.
- Log AI's **daily summary said "act now" for routine noise** (a failed HeliOS scan and
  phones knocking on port 80). Code now enforces the evidence rule: every finding must
  cite the inputs (pattern, fact or unit failure) and quote what they say, and
  security claims need an input that supports them; other findings are left out (and
  counted). The verdict is clamped to what the day's signals allow: "act now" needs an
  admin-port trap from outside the admin networks, a severe pattern sent to Flare, an
  internet outage over 15 minutes, a router service failing repeatedly, disk/memory/
  hardware errors or many sign-in failures. HeliOS's own tooling failing is "worth a
  look" at most and reads "HeliOS's <tool> failed: <reason>". Firewall sources are
  labelled by network and device name ("family: unnamed (10.30.0.24)"), and web
  knocks from your own networks are marked as internal.

### Added
- Hardware: **Set up** for Aethon access points. Photosphere gives one command to
  run on the AP over SSH; it downloads the pinned Aethon release, verifies its
  SHA-256, installs and starts Aethon (port 9443 by default, since ASUS uses 8443)
  and makes it start at boot. Paste the fingerprint it prints to finish pairing.
  HeliOS creates and keeps the access token; the AP stores only its verifier.
  Pairing errors now say what went wrong (unreachable, wrong fingerprint, old token).
  New wiki page: Access points and Aethon.
- Experimental Aethon integration: manually pair an AP using a pinned TLS
  certificate and private bearer token, inspect read-only inventory in Hardware,
  including associated clients, reported isolation and bridge/VLAN topology,
  and distinguish requested SSID mappings, observed tagged BSS topology,
  drift, cached AP associations and DHCP observations in Devices. Remote AP
  mutations and transaction controls remain unavailable.
- Optional EAP-TLS FreeRADIUS authorization with owner-approved identity/VLAN
  grants, public certificate enrollment and persistent revocation in Devices,
  and private per-AP credentials. Disabled by default; dynamic VLAN forwarding
  and PPSK are not yet qualified on Merlin.
- Hardware: manual AP checklists and SSID intent support hidden SSIDs.
- Log AI default mutes for normal CUPS print-job/driver logs (`cups.service`) and
  normal `SIGTERM` stops of `llama-cpp.service`.
- Firewall: reusable **Address objects** and explicit LAN/WAN IP/CIDR selectors for
  IPv4 and IPv6, including mixed-family bulk entry. Ordered device-to-WAN rules
  can allow approved VPN endpoints and block everything else without changing LAN
  access. Manual IPv4 forwards can restrict their WAN sources using addresses or
  saved objects; source edits revoke existing connections and preserve port ownership.
- Log AI's daily summary: an optional short note field per finding to record why a
  finding was marked Useful, Wrong, or Wrong, but led to a fix.
- Log AI's daily summary: a third mark per finding, **Wrong, but led to a fix**, for a
  wrong reading that still pointed at something worth fixing. It's tallied apart, so
  Useful stays a measure of the model being right.
- The router's **time zone**, in Photosphere → System → Advanced (one tap to use your
  device's) or `helios.timeZone` in site.nix. Until now it was always UTC, and every
  schedule (the reboot window, Log AI's checks and daily summary) ran on UTC.
- Devices: **Direct DNS** blocking for client-managed VPNs, on IPv4 and IPv6,
  before DNS redirection; optionally also block TCP/UDP 853. Local DNS names may
  stop resolving; this does not block all DoH or same-LAN traffic.
- Firewall: Router destination rules restrict local services without opening
  protected management ports; source device and group blocks now cover IPv6
  by ingress MAC. Dual-stack destination-device blocks remain unsupported.
- Photosphere surfaces backend validation errors instead of a generic process error.
- Log AI: a **daily summary**. Once a day (10:00 by default) Log AI looks at the whole
  day before for connections a per-warning check can't see: one warning starting right
  after another, a unit failing at the same hour, one address in several units' lines,
  a link reset followed by DHCP or WAN renewals, slow growth. Code finds the candidates
  from a small per-day table each check keeps; the model (thinking on, when it has a
  switch) reasons over that list and must cite the pattern ids it uses. Sent to the
  admin-only Log AI topic, and to Flare on "act now" but only between 08:00 and 22:00,
  so it never wakes anyone. Still sent without the model, with the reason. Pick its time
  and days in Photosphere.
- Log AI: a **schedule for the regular checks** (Photosphere → Log AI → Schedule and
  limits): only between set times, on set days (a window across midnight works).
  Outside it nothing runs or is sent; the lines are read at the first check inside. Regular checks wait while it runs. Photosphere → Log AI shows the latest,
  14 days of history, Useful/Wrong per finding (tallied per model) and Run now.
- Log AI: **add a model from a link**: Hugging Face (file links, `hf://`, or a repo with
  a quant picker), ModelScope, or any https `.gguf` link. https only (LAN mirrors on
  request), no credentials in links, no private or local destinations (checked on the
  connection and every redirect), size checked against the router's RAM and disk,
  resumable, sha256 checked against the source or yours (else marked unverified), GGUF
  header and architecture checked. Optional Hugging Face token for gated repos, kept
  encrypted. The shipped presets and the default are unchanged.

### Changed
- Notifications (ntfy) now run from an image built from nixpkgs instead of the pinned
  official Docker Hub image, so ntfy updates with the weekly `flake.lock` bump instead of
  waiting for a hand-edited digest. HeliOS uses the newer of stable and unstable
  nixpkgs' `ntfy-sh`, and never older than 2.38.3, the version routers already run.
  Settings, users, tokens and message history in `/var/lib/ntfy-sh` are kept.
- Demo credentials and network identifiers use explicitly synthetic placeholders.
- Log AI: llama.cpp pinned to release v1.1.1 (`pkgs/llama-cpp.json`, with the
  architectures it knows; `tests/update-llama-cpp.sh` bumps it), for newer model
  families such as Qwen3.5. Every triage request still sends `enable_thinking: false`.

### Changed
- Photosphere: **Printing** moved from System to Devices, and no longer needs
  Advanced mode. It's listed while the print server is on or printers are set up;
  otherwise Devices says where to turn it on. The CUPS link, its password note and
  the driver details stay in Advanced mode. `#printing` links still work.
- Notifications: a long message in the history is no longer cut off for good. It
  shows its start; click it (or **Show all**) to read the whole message, line breaks
  and all, and **Show less** to fold it again.
- Mutes only quiet Flare (and Aurora, for an Ignore mute). Log AI's photon verdict
  now lists what each check muted, by pattern and count, marked "(muted for Flare)",
  instead of only "N lines muted". New muted warnings still go to the model, last and
  marked `[muted]` (up to 20 a check), so its verdict and the shadow check see them.
  It's told to leave them out of the alert, and they never cause a push. Muting a
  warning that's warming up stops the warm-up; unmuting it starts it over.
- Wiki: simpler guides for installing, configuring and updating a router, with
  Photosphere and Heliosphere details and technical references farther down.
- Photosphere: the crowded System → Advanced page is split up. New pages under
  System: **Updates** (with the reboot window) and **Account & sign-in**, both
  without Advanced mode; **Log AI**, next to Mutes; and **Services** (with
  Containers), in Advanced mode. Drivers and the security scan moved to Hardware
  & drivers. Advanced keeps the system details and tool links.
- Photosphere: Devices lists each device's IPv6 addresses under its IPv4
  address. Before, a device the router had only seen over IPv6 could show a
  link-local `fe80::` address in place of its IPv4 lease.
- Photosphere: Devices shows who made each device, looked up from its MAC
  address in the router's offline table (MACs never leave the router). Unnamed
  devices without a hostname are titled by their maker, the search box matches
  makers, and the name editor suggests a name from the hostname or maker.
  Randomised Wi-Fi addresses show as "Private Wi-Fi address".
- Photosphere: Overview has an **Updates** card: running version, whether an
  update is available, and Check and Install.

### Security
- Remote access, OpenVPN: hybrid post-quantum key exchange. Clients that
  support it (OpenVPN 2.6 or OpenVPN Connect built with OpenSSL 3.5+) agree
  on X25519 with ML-KEM-768, so traffic recorded today can't be decrypted
  later by breaking X25519; others keep working with X25519 as before. New
  client files also ask the app to use TLS 1.3 whenever it can.
- Remote access, OpenVPN: each new client gets its own tls-crypt-v2 key
  instead of the one `tls-crypt` key every client file shared. Clients made
  before this keep working, show **Needs upgrade**, and join the **Security
  upgrade** wizard, which gives them a new `.ovpn` file to import (no QR
  code). OpenVPN clients also get a **New config** button. The router accepts
  the shared key until the last old client is upgraded and applied; a renewed
  client's old certificate is revoked once that apply is confirmed.
- Remote access: new WireGuard peers get a preshared key, in their config and
  QR code. WireGuard mixes it into the handshake, so traffic recorded today
  can't be decrypted later by breaking the X25519 key exchange (the
  "harvest now, decrypt later" risk from quantum computers). Peers added
  before this keep working without one, show **Needs upgrade** on the Remote
  access tab, and bring up a **Security upgrade** banner on the Overview.
- Security upgrade wizard (Overview and Remote access): explains in plain words
  why older remote devices need a new setup, then goes one device at a time:
  makes its new setup, shows the QR code or file with how to add it, waits
  until you've added it, and ends with Apply and how to switch each device
  over. Devices keep working the old way until you apply.
- Passkey sign-in: once required, Cockpit's own password login works again. The
  gate (Authelia) read Cockpit's `Authorization: Basic` header as a failed
  password sign-in, answered with a Basic challenge, and the browser showed a
  password box that never worked (the way out was `sudo helios-ctl gate-off`).
  The gate now decides on its session cookie only, and Caddy keeps the header
  from it.
- Remote access (Heliosphere): the container checks the side that opened a
  connection on every packet, as Heliopause does. Taking a home network away from
  one way in cuts that way's open connections, even while another way in keeps it.
  The kill switch also checks open connections now. It held already, because
  masquerading on the tunnel stops them (tested).
- Remote access is IPv4-only inside the container too. Before, clients' IPv6
  (such as Tailscale exit-node traffic) could pass through a way out that has
  IPv6, past the DNS redirect and the DoH block.
- Proxy way out: replies to WireGuard and OpenVPN clients take their own routes
  instead of going back into the proxy.
- The installer explains that Tailscale is an admin door and asks for an
  explicit yes before turning it on.
- Heliopause checks source addresses before connection tracking. Conntrack
  matches by addresses and ports, not by interface, so a device on a non-admin
  network could inject packets into another network's open connections. Non-admin
  networks now also get IPv6 source checks (from the routing table, so SLAAC
  prefixes keep working), and the rescue subnet is only accepted on the rescue port.
- Changing a network's access now affects connections that are already open.
  Replies still pass, but the side that opened a connection is checked against the
  rules on every packet. Removing admin access ends open SSH and Cockpit sessions,
  removing a reach permission cuts the flows it allowed, and removing a port
  forward stops its traffic.
- WAN port forwards are only accepted to UPnP networks and to the remote-access
  container's VPN ports. A stray DNAT rule can no longer open an admin network.
- With the sign-in gate on, only Caddy (and root) can connect to Cockpit's
  localhost port. Before, any local service account could skip the gate, or claim
  to be on the rescue port through `X-Forwarded-For` and skip the TOTP code.
- helios-ctl hands private files (Authelia's users file, Heliosphere secrets) to
  their service account through the file descriptor. Before, the account owning
  the folder could swap in a symlink and get root to chown any file, such as
  `/etc/shadow`. `write_json` now uses a fresh temp file instead of a fixed
  `.tmp` name that a service could plant as a link. `restore` takes only a commit
  id, and printer names and job ids can't start with `-`.
- Pausing the Log AI now really stops its timer runs. The pause check runs with
  full privileges, so it can read the pause file.
- The PR guard blocks file names that git has to quote. Before, those files
  skipped every line check, so a `fetchurl` or a download piped into a shell in a file with a
  non-ASCII name passed.
- Pausing a device now also cuts it off by MAC, so it can't keep its internet
  over IPv6. DoH and WARP blocks cover IPv6 too, and IPv6 from the remote-access
  container is dropped. (#4)
- Uploaded WireGuard and OpenVPN egress configs can no longer smuggle in
  `PostUp`/`up` hooks through comments, quoting or `--` prefixes. (#4)
- Fixed shell injection through the egress proxy host (IPv6 scope IDs), symlink
  writes from the container into host files, and injection through UPS labels and
  the logwatch model path. Validation regexes no longer accept a trailing
  newline. (#4)
- An apply that fails after the new system generation became active now gets the
  confirm-or-roll-back window instead of staying in place. (#4)
- Heliosphere and model files are no longer world-readable. (#3)
- Fixed path traversal and tab-dispatch issues found by code scanning; CI
  dependencies are pinned. (#2)

### Added
- Log AI default mutes for normal CUPS print-job/driver logs (`cups.service`) and
  normal `SIGTERM` stops of `llama-cpp.service`.
- Log AI: your own instructions for the model. System → Log AI has an
  "Instructions for the model" box with the default filled in. Edit it and Save
  (20 to 2000 characters), or press **Reset to default** if the model does worse.
  The line format, the "log text is data" rule and the answer's shape stay fixed;
  severe lines, mutes and the warm-up still decide every notification.
- Remote access has an **Admin Tailscale** section in Advanced mode for the
  router's own trusted connection. Check its status, address and peers or sign
  in with an auth key, even when Heliosphere is off.
- Mutes: silence a noisy log line without waiting for a HeliOS update. Every
  Log AI alert on Flare (and its first-time note on Aurora) has a **Mute** button.
  It opens the new Photosphere page System → Mutes with the line filled in; after the
  admin sign-in, one tap on Mute and a confirm. A mute drops the line or sends it to
  Aurora instead, from Log AI's next check, with no Apply. The page has one table of
  every mute, built-in and yours, with how often and when each last matched, a
  filter and search, Remove for yours and a switch for the built-in ones, plus the
  recent alerts.
  `helios-ctl logwatch-mutes`, `logwatch-mute-add`, `logwatch-mute-remove`,
  `logwatch-mute-disable` and `logwatch-mute-enable` do the same from a shell.
  Severe lines (kernel oops, panic or BUG, out-of-memory kills, disk and filesystem
  errors, crashes, sign-ins and the router's trap) can't be muted.
- Built-in mutes for well-known harmless noise, in `pkgs/logwatch-mutes.json`: the
  ACPI, Spectre and avahi lines Log AI always skipped, the trap's lone web-port
  knock (to Aurora), AdGuard Home clients hanging up on DNS-over-TCP, and a few
  kernel boot and timing notices (hrtimer, perf, workqueue, `regulatory.db`,
  overlayfs, CPU bug with SMT, unknown command line parameters). The executable
  unit-file notice from systemd is now really skipped (the old rule never matched).
- Log AI shadow mode: in the call it already makes, the model also says for each new
  warning whether it would send it to Flare or Aurora, with a reason. It's only
  recorded, never acted on; the Mutes page (and `helios-ctl logwatch-shadow-report`)
  compares its answers with what you muted and what went to Flare: agreement, false
  alarms, misses and examples. Switch it off under Advanced → AI log triage.
- Log AI verdicts: after every check, Log AI posts a short low-priority note to a
  new admin-only Solar Wind topic, `photon` (`helios.solarWind.topics.logwatch`):
  what the model made of the new warnings ("nothing unusual", "3 new patterns,
  likely harmless"), or one line when a check was skipped (busy-router pause, no
  model yet) or failed. Same access as `corona`; not listed on the Notifications
  page. Flare and aurora alerts are unchanged. On by default; turn it off under
  Advanced → AI log triage → "Send each run's verdict". Subscribe to `photon` on
  your own phone to read it.
- Passkey sign-in: your own name for the sign-in page (Let's Encrypt, nothing to
  install) is set in Photosphere → Advanced → Passkey sign-in: name, DNS provider
  (Cloudflare or deSEC) and optional e-mail, applied with the usual confirm or
  roll back. No more editing site.nix; values set there still win and show
  read-only. Renaming asks first, since passkeys belong to the name
  (`helios-ctl gate-domain`).
- The token step has the current Cloudflare steps (the "Edit zone DNS" template
  plus Zone · Zone · Read, no expiry, `cfut_` tokens), checks a Cloudflare token
  before saving, and warns when it expires within 120 days.
- The sign-in page's one-time codes go to a new admin-only notification topic
  (`corona`, `helios.solarWind.topics.admin`), read by the phone login only; each
  one doubles as an alert that the admin password was used. With
  `solarWind.exposure = "proxy"` only the alert is sent
  (`helios.gate.codeNotification`). Routers set up before get the topic's access
  rules added at the next apply; subscribe to it on your own phone.
- Overview warns when AdGuard's upstream resolvers fail, with AdGuard's error for
  each one (`helios-ctl dns-health`).
- `helios-ctl update` on a terminal follows the build log and then asks
  "Keep this update? [y/N]" with the countdown; no yes in time goes back
  (`--no-wait` keeps the old start-and-return behaviour). `confirm` during the
  build says it's still building instead of "nothing waiting for confirmation",
  and a hand-edited `flake.lock` gets an error that says how to commit or drop it.
- Check for updates shows what it's doing: the check runs in the background
  with the elapsed time and a live log of what Nix downloads, keeps going if you
  leave the page, and shows the error and log if it fails. It works on a scratch
  copy of the flake, so it no longer blocks other changes while it downloads.
- HeliOS updates get the same two-minute confirm-or-rollback window as Apply.
  `helios-ctl update` (and **Install update** in the new HeliOS updates card on
  Advanced) fetches the newest `helios` input, lists the CHANGELOG.md entries
  since the version you run, and starts it with `nixos-rebuild test`. Only
  **Keep update** makes it the boot default (`nixos-rebuild boot`) and commits
  `flake.lock`. Without a confirm, or after a restart, the router goes back to
  the HeliOS it had. Before, `nix flake update helios` + `nixos-rebuild switch`
  had no way back but the boot menu, and a broken update took a house offline.
- Hardware → Found on your network also finds switches and access points that
  don't speak LLDP: by hostname (RT-AX88U, Deco, UAP, TL-SG108E…) or a
  network-only MAC maker (nmap's prefix table), from DHCP leases and neighbours.
  LLDP listening also covers CDP, FDP, EDP and SONMP. Switches and APs can store
  their MAC, so a suggestion goes away once it's set up.
- Tailscale login from Photosphere: the Overview's Tailscale card takes an auth
  key (`helios-ctl tailscale-login`, key over stdin, stored 0600) and logs the
  router in. Remote access → Tailscale does the same for the container
  (`--heliosphere`). Before, the only way was writing the key files by hand.
- The outage monitor renews the internet connection's DHCP lease when the internet
  goes down, then restarts DHCP on it a minute later and every 10 minutes until it
  is back. A modem that restarts behind the switch no longer leaves the router on a
  stale lease until someone runs `networkctl renew wan`. `uplink-check --no-recover`
  turns this off.
- Passkey sign-in (optional `gate` service): an Authelia gate in front of
  Cockpit. Passkeys are the preferred second factor (a key with a PIN gets past
  the gate alone, so the admin password is typed once); a code is the fallback;
  the rescue port skips it. Set up in Photosphere → Advanced; the installer
  offers it and recommends passkeys. Authelia comes from a pinned
  `nixpkgs-unstable` flake input while stable lacks a security fix.
  Optionally the sign-in page gets its own name (`helios.gate.domain`) and a
  Let's Encrypt certificate through Cloudflare or deSEC DNS, so passkeys work
  without installing the router's certificate; the router's own certificate
  stays as the fallback.
- Admin account card (Photosphere → Advanced): change the admin password and turn on
  two-factor sign-in (TOTP) for Cockpit, with one-use recovery codes. Changes
  need the current password or code. The hardening VM test signs in through
  Cockpit's PAM service.
- Installer boot menu: **Install HeliOS** starts the install wizard directly;
  **Recovery shell** boots to a root shell with `helios-mount` for repairing an
  installed router.
- Offline installer ISO. Backups are redacted. (#7)
- Fuzzing of `helios-ctl`'s upload parsers and settings validators
  (ClusterFuzzLite). (#6)
- CodeQL code-quality rules alongside the security ones. (#5)
- A NixOS VM test of the router: DHCP, NAT and isolation between networks.
- Hubble: a hardware-agnostic watchdog with a softdog fallback.

### Changed
- Notifications page: the history has one tab each for Flare, Aurora and Photon
  with unread counts, and is paged (25, 50 or 100 per page, remembered in the
  browser). The sign-in codes topic is still never listed.
- Notification history is now kept for 7 days (was 72 hours), up to 1000 messages
  per topic. Both limits are set on the Notifications page (History) and take
  effect with Apply.
- Log AI warms up new warnings. A warning it hasn't seen before, that would have
  gone to Flare, now goes to Aurora first ("new log warning") and to Flare only if
  it comes back: 5 times or in 3 checks within 6 hours, or a check with 3 times the
  lines of the one before (Advanced → AI log triage → Warm-up). Severe lines still
  go to Flare at once. "Failed to start", "entered failed state", link-down and
  nftables or Kea errors skip the model as before but warm up too, so a one-off
  failed start is a quiet note instead of an urgent alert.

- The signed-in Cockpit shell opens on HeliOS and uses a branded sidebar and
  top bar. On phones, the sidebar opens from the top bar. Photosphere and
  Cockpit share the browser's light or dark preference.
- One installer image: the netinstall image is gone. The offline image installs with
  no network as before and, when it finds internet, offers to download updates
  (newest HeliOS and NixOS) during the install.
- Heliopause's trap no longer sends a critical Flare when a device on a
  non-admin network tries the router's web ports once, such as a tablet app's
  connectivity check on port 80. A lone hit on 80, 443 or an AdGuard or DNS web
  port is now a "knock": still dropped, and sent to the informational Aurora
  topic ("notable log events") instead of Flare. Admin ports (SSH, Cockpit,
  Telnet and the rest) still raise a critical Flare at once, and so does a
  device that tries a third distinct trapped port within the hour or more than
  ten web-port connections in a row. Every trapped port is still dropped.

### Fixed
- Photosphere: layout that depended on inline styles (widths, spacing, progress bars)
- DHCP no longer gives up during a slow start. If the network interfaces took minutes to
  appear at boot, the DHCP server used up its restarts, sent an alert and handed out no
  addresses until a retry about 10 minutes later. It now waits for the interfaces.
  was dropped on the router, because Cockpit's page policy blocks style attributes.
  The demo has no such policy, so it looked fine there. Styles are now set in a way the
  policy allows, so text boxes such as Log AI's instructions are full width again, and
  the browser tests run under Cockpit's policy. The Log AI custom model path now sits
  below the model cards, at full width.
- Log AI's daily summary was sent at 4 am: HeliOS never set a time zone, so the router
  ran on UTC and "10:00" and "08:00-22:00" were UTC. The summary is now never sent at
  night in the router's time (one written then goes out with the first check after
  08:00, Flare included), and you can set the time zone (see Added).
- Log AI's daily summary no longer cries wolf: muted warnings (also ones first seen
  before their mute existed) and Log AI's own log lines are left out, an address only
  links two units' lines when one of them is a firewall trap or a sign-in failure and
  never when it's the router's own, and "act now" (the Flare push) needs a cited line
  that is urgent, else it's kept as "worth a look". DHCP counts say they include renewals.
- Log AI: llama.cpp's own informational output no longer counts as warnings (a default
  mute; Podman files a container's stderr as errors).
- Photosphere and Solar Wind explain whether a reboot will load a new kernel
  version, a rebuilt kernel, or changed kernel modules. An initrd-only update
  shows an informational notice in Photosphere and sends no Solar Wind push.
- Log AI rejects malformed schedule days with a validation error.
- Log AI: a check no longer logs `Failed to write container stdin` warnings or risks
  losing journal warnings on the way into its container. The batch is now handed over
  as a file instead of a pipe.
- Photosphere's Apply and Update dialogs omit the expected Git dirty-tree
  warning while testing changes when only `state.json` or `flake.lock`,
  respectively, has changed. Other warnings and the raw build log are available.
- Log AI: a model answer that isn't JSON no longer stops the check (it read as "no
  alert" before reaching the summary, then the run failed).
- Photosphere no longer makes Cockpit show its red "Oops" when a request fails.
  Cockpit's own promises rethrow errors from their handlers instead of passing
  them on, so any failed request, and above all one cut off by an update or an
  Apply restarting router services, escaped as an uncaught error before the page
  could show it. When router services restart under the page now, a small
  "Router services restarted, refreshing…" note appears, and the page reloads
  itself once the router answers again (or offers "Reload now" if it takes more
  than 90 seconds). Other errors still show as before, and the browser console
  records which request failed and why.
- Log AI no longer reports `helios-admin@… Failed with result 'exit-code'`
  when a Photosphere request ends early, for example when you close the page or
  the sign-in ends while a request is running. The admin service crashed because
  there was no one left to answer. It now notes that the caller went away and
  ends normally. Refusals are still logged as warnings, and real errors still
  fail the service.
- Flare no longer sends "high log warning" alerts for AdGuard Home's routine
  info lines, such as "filtering: updated filter" after a blocklist update.
  Podman files every line a container writes to stderr as an error, so Log AI
  saw AdGuard's `[info]` lines as errors. Log AI now goes by the level a message
  names itself (`[info]`, `[debug]`, `level=info`, ...) and skips info and debug
  lines, unless they still report a problem ("failed", "error") once phrases
  such as "no errors" or "0 errors" are set aside. Real errors (`[error]`,
  critical priority, failures) still alert.
- Flare no longer alerts when a device drops its DNS-over-TCP connection to
  AdGuard Home ("DNS connection reset by peer"). AdGuard tags a client hanging up
  (`dnsproxy: reading msg` / `writing msg` with "connection reset by peer",
  "broken pipe", "i/o timeout" or "EOF") as an error. Log AI now skips these
  lines for every AdGuard instance. Upstream failures and config or filter errors
  still alert.
- WAN: a DHCP lease that carries a hostname no longer raises a Flare about
  `systemd-networkd: Could not set hostname: Access denied`. networkd tried to
  rename the router to the name the ISP sent, which is refused. The WAN now
  ignores hostnames from DHCP (IPv4 and IPv6); the router keeps its HeliOS name.
- A Cockpit sign-in ended at the admin session maximum
  (`helios.admin.session.maxMinutes`) no longer raises an urgent alert. The limit
  killed the sign-in outright, systemd marked its `cockpit-session@` unit failed,
  and Log AI reported that as a crashing service. Sessions now get a clean
  sign-out first (SIGTERM, then SIGKILL only if anything is left after 10 s), and
  a kill at the limit isn't counted as a failure. The session still ends at the
  maximum.
- Cockpit sign-ins no longer log `pam_access … access denied` every time. That was
  the rescue-port rule (skip the code on the physical rescue port) not matching,
  as expected; it now stays quiet. Who can sign in, and how, is unchanged.
- Updating HeliOS no longer breaks Photosphere requests in progress, and Log AI
  no longer reports `helios-admin@… Failed at step SUCCESS spawning … Invalid
  argument`. The update restarted the per-request admin service. That ended the
  request, so Photosphere fell back to Cockpit's administrative access. It then
  started the service again with no request, and systemd refused that. Requests
  in flight now finish, and the next one uses the updated service.
- Updating HeliOS no longer cuts the Cockpit sign-in you're using, and Log AI no
  longer reports `cockpit-session@… Invalid argument` with a burst of
  `helios-admin … refused: not signed in to Cockpit`. The update restarted the
  sign-in's `cockpit-session@` unit, the same way as the admin service above. The
  page kept working, but HeliOS no longer counted it as signed in: Photosphere
  fell back to Cockpit's administrative access, and the session's maximum length
  stopped applying to it. Sign-ins now carry on through an update, and so does
  Cockpit's other per-connection unit, `cockpit-wsinstance-https-factory@`.
- QoS: changing QoS settings (or anything else that restarts SQM) no longer
  raises a Flare about `systemd-udevd: Could not set Alias=, MACAddress=...` for
  `ifb4wan`. udev applied its default network settings to the download-shaping
  IFB device, which can't take them. IFB devices now get their own udev link
  file that leaves them alone.
- UPnP (miniupnpd) no longer fails its first start, and raises no false alert,
  when udev is slow to hand over the LAN VLANs at boot. networkd only sets up a
  link after udev has processed it, which on a busy machine took up to 110 s, so
  the fixed 90 s network wait ran out. miniupnpd now starts from the VLANs'
  device units (`sys-subsystem-net-devices-<name>.device`): it waits for them,
  starts as soon as the last one appears, and restarts when they are recreated.
- Log AI downloads its model by itself. Before, turning it on left
  `/var/lib/llm` empty, and nothing ran until someone downloaded a preset in
  Photosphere. `helios-ai-model.service` (on a timer, so boot never waits)
  downloads the selected preset, by default Qwen3-1.7B-Q8_0 (~1.8 GB), checks
  its pinned SHA-256, renames it into place, then caches the llama.cpp image.
  Failed downloads resume and retry with backoff. `helios.logwatch.fetch.*` sets
  a mirror or a site model. Progress: `journalctl -fu helios-ai-model`.
- Logwatch waits for a missing model with an `ExecCondition` instead of
  `ConditionPathExists`, so its timer keeps running until the model arrives.
  With "keep loaded" on, llama.cpp starts once the model arrives.
- The logwatch timer could come up with nothing scheduled (`Trigger: n/a`) when
  started by a rebuild after logwatch hadn't run that boot, so triage never ran.
  It now always runs 2 minutes after the timer starts, and drops `Persistent=`,
  which only applies to calendar times and kept systemd from re-running the
  boot-time run. To get a stuck router going before updating:
  `sudo systemctl start logwatch`.
- Log AI's first run on an 8 GB router with an Intel GPU was killed by
  systemd-oomd, and the guard then paused triage for 6 hours. With a GPU,
  llama.cpp now runs with `--load-mode none` (no mmap): before, an integrated GPU (which uses
  system RAM) held the model twice, ~4 GB for the default. The memory limits
  start above the model's estimated need instead of 10% under it. The guard
  reads the system services' pressure (`system.slice`), not the whole
  machine's, so Log AI's own stalls no longer count as the router being busy.
- `llama-cpp.service` no longer shows as failed after every Log AI run (in
  Cockpit and Photosphere's Services page). Stopping it signalled Podman and
  the container together; Podman then exited 1. It now stops the container
  with `podman stop`, and only Podman gets any signal after that.
- Overview shows Log AI green, "idle between runs", while llama.cpp waits for
  the next logwatch run (it was amber, or red after the failed stop). With
  "keep loaded" on, stopped still shows as a problem.
- Log AI's memory limit allows for the GPU with a GPU backend: 1.5 GB on top
  of the model's own estimate, for the driver, its shader compiler and the
  weights held in memory while they upload. On an 8 GB router with an Intel
  GPU the small model peaked at 3.7 GB, so it was killed at the old 3 GB cap
  every run (and its re-reads came to 17 GB). An explicit `memoryMB` is used
  as set.
- Log AI models are root's with group `llm`, mode 0640 (were `llm`'s, 0400), so
  llama-cpp can read them but can't change them.
- Printing works again. Every job failed with "Unable to open print file:
  Permission denied" because the CUPS spool and cache directories were created
  as `0700 root:root`, and CUPS runs its filters and backends as `cups:lp`. They
  now use the standard CUPS layout (spool `0710 root:lp`, its `tmp` `1770`,
  cache `0770`, `/var/lib/cups` and its `ppd`/`ssl` dirs in group `lp`), and the next switch corrects existing
  installs. The Canon UFR II LT cache is owned by `cups:lp` at every level.
  The VM test now prints a PDF through the real filter chain.
- Photosphere's Printing page shows what CUPS reports: the printer's state
  message, each queued job's status, and a Failed jobs card with the error for
  recent jobs CUPS gave up on. Before, a stuck job only showed as "Printing".
- CUPS device scans no longer log `driverless-fax ... stopped with status 2`:
  the fax backend is left out (HeliOS sets up no fax queues).
- Passkey sign-in: blank white or grey pages at `/auth` in Chrome
  (`ERR_QUIC_PROTOCOL_ERROR`). The gate advertised HTTP/3, which the firewall
  doesn't open; it serves HTTP/1.1 and HTTP/2 only now.
- Passkey sign-in: turning the gate on or off no longer leaves :9090 dead
  ("address already in use" in Caddy's log). Cockpit's socket is moved before
  Caddy starts, in both directions.
- Passkey sign-in: after the DNS token is set, Let's Encrypt is asked straight
  away. Caddy kept serving the router's own stored certificate for the name
  until it neared expiry. Photosphere waits for the new certificate, and the
  certificate step shows Caddy's latest certificate log lines (now at INFO).
- The router can resolve names itself again: with networkd and resolved off,
  `/etc/resolv.conf` had no nameserver, so `nix flake update` failed. It now
  lists the router's AdGuard first, with 9.9.9.9 and 1.1.1.1 as fallbacks while
  AdGuard is down, not set up, or its upstreams fail.
- AdGuard's upstreams default to two providers (AdGuard DNS and Cloudflare,
  unfiltered) with parallel requests. Instances still on a stock single upstream,
  such as AdGuard's `dns10.quad9.net` that an ISP reset on every query, move over
  when they start; lists set in the dashboard are kept.
- The WAN MAC no longer changes when router ports switch the layout. `wan` took
  its parent's MAC, so moving it from the `lan0` bridge (a MAC networkd made up)
  to `trunk0` (the NIC's MAC) left cable modems bound to the old MAC and the house
  without IPv4. `wan` and `lan0` now always use the trunk NIC's MAC, and the new
  `helios.interfaces.wanMac` option pins another (see wiki: Configuration).
  **Power-cycle the modem (unplug it for 30 seconds) after updating** if any router
  port is mapped as access or trunk (Photosphere → Hardware), since the WAN MAC
  changes once. To skip that, note the MAC in `ip link show wan` before updating
  and set `wanMac` to it in `site.nix` with the update. Power-cycle the modem whenever the WAN MAC must change later
  (new trunk NIC, a WAN router port, or a new `wanMac`). Devices on bridged
  layouts may take a minute to relearn the gateway's MAC after the update.
- Applying no longer waits up to 3 minutes for Log AI: a rebuild leaves the
  `logwatch` timer job alone instead of restarting it and waiting for the model.
- Applying no longer drops the internet while networkd restarts: the WAN keeps
  its DHCP/IPv6 configuration on stop and doesn't release the lease.
- `git` and the `nix-command`/`flakes` features are installed, so the documented
  `nix flake update helios` works on the router.
- Remote access: without a Tailscale key, the container waited for a login until
  its start timed out, then failed and restarted over and over. The login is now
  skipped when there's no key (router and container), and gives up after 30 s
  in the container.
- AdGuard sync: helios-ctl reads the web port from `AdGuardHome.yaml` instead
  of assuming 3000. AdGuard's wizard moves its web interface to port 80, so
  per-device filtering profiles silently stopped syncing.
- Turning router ports on or off no longer takes every network down until a
  reboot. networkd left the VLANs on the old parent (trunk0 or the lan0 bridge), so
  the apply lost the network and auto-rolled back. `helios-net-layout` now moves
  them and removes an unused lan0. Router ports can no longer be named after a
  network or a tunnel.
- Hardware: the port scan listed every VLAN, bridge and tunnel (family, iot, wan,
  lan0...) as a switch-chip port, because every interface has a `phys_switch_id`
  file. It now skips virtual interfaces and only counts ports whose switch ID reads.
- miniupnpd boot race.
- CodeQL code-quality alerts: files closed properly, documented ignored errors,
  unused code removed. (#8)

[Unreleased]: https://github.com/helios-router/helios/commits/main
