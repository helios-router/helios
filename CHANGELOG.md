# Changelog

Notable changes to HeliOS. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/). Until the first tagged release, routers
track `main` through the flake, and the commit hash is the version.

## [Unreleased]

### Security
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
- Overview warns when AdGuard's upstream resolvers fail, with AdGuard's error for
  each one (`helios-ctl dns-health`).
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
- One installer image: the netinstall image is gone. The offline image installs with
  no network as before and, when it finds internet, offers to download updates
  (newest HeliOS and NixOS) during the install.

### Fixed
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
