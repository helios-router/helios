# Overview

The Overview tab is the first page you see in Photosphere. It answers one question: is the router healthy right now? It shows internet status, how many devices are on your networks, live throughput, the state of the router's services, and anything that needs your attention (such as a pending reboot).

This page also describes the parts of Photosphere that appear on every tab: the header, the Basic/Advanced switch, the pending-changes list and the Apply dialog.

Related pages: [Devices](Page-Devices), [Traffic](Page-Traffic), [Hardware](Page-Hardware), [Header and navigation](Page-Header-and-Navigation), [QoS](Page-QoS), [History](Page-History).

## Parts shared by every tab

### Header

| Item | What it shows |
| --- | --- |
| Title | `HeliOS on <hostname>`. The browser tab title uses the same text. |
| Subtitle | `Up <time>`: the router's uptime. |
| Tabs | Overview, Devices, Networks, Firewall, Remote access (when Admin Tailscale or Heliosphere is enabled), Insights, System. |
| Section bar | Under the tabs, when the tab has more than one section. |
| Red number on the Devices tab | How many devices have a DHCP lease but are not named yet. Clicking the tab takes you to them. |
| Pending pill and Apply | "N changes pending" and an Apply button, shown when there are unapplied changes. |
| Sun/moon button | Switches light and dark theme. The choice is remembered in your browser. |

On a phone the tabs become a bottom bar (Overview, Devices, Networks, Firewall, More). See [Header and navigation](Page-Header-and-Navigation) for the full list of sections.

### Basic and Advanced

A Basic/Advanced switch sits at the right of the section bar, on tabs that have advanced sections. It is stored only in your browser (local storage key `photosphere-advanced`), not on the router. Advanced adds these sections:

| Tab | Advanced section |
| --- | --- |
| Devices | [Hardware](Page-Hardware) |
| Networks | [DNS & filtering](Page-Filtering) |
| System | Printing (only if the Printing service is on), Services, Advanced |

If you open an advanced section while Advanced is off, you get a card with a "Show advanced settings" button instead of the page.

### Administrative access

While you are signed in to Cockpit, HeliOS pages run as root through a helper service, so Cockpit's "Administrative access" switch is not needed for them. If the helper is unavailable and the switch is off, a yellow banner says so. See [Header and navigation](Page-Header-and-Navigation).

### Pending changes

Almost every edit in Photosphere (naming a device, editing a network, changing a profile, saving ports) only changes the router's settings file, `state.json`. Nothing on the router changes yet. A "N changes pending" pill and an Apply button appear in the header. The pill opens the list of pending changes (up to six shown, "and N more" beyond that), with Discard.

| Button | What it does |
| --- | --- |
| Apply changes | Starts a rebuild of the router with your changes (`helios-ctl apply-start`). Opens the Apply dialog. |
| Discard | Asks for confirmation, then throws away every edit since the last confirmed apply (`helios-ctl discard`, which restores `state.json` from git). |

The bar refreshes every 5 seconds. Things that take effect immediately and do not show up as pending: the Pause button on [Devices](Page-Devices), Send test on [Notifications](Page-Notifications), Reboot now, Restart on a service.

### The Apply dialog

1. **Rebuilding.** The router runs `nixos-rebuild switch` in the background (as a systemd unit, so closing the browser does not stop it). The log is shown live. This usually takes under a minute but can be longer.
2. **Changes are live.** After the rebuild, HeliOS syncs the filtering profiles to AdGuard Home and cleans up stale printers. A countdown starts: you have **120 seconds** to press **Keep changes**.
3. **Keep changes** commits `state.json` to the router's git history (visible under Insights, Activity & history). **Revert now** rolls back immediately.
4. If you do nothing, the router rolls itself back to the previous system generation when the countdown ends. This is the safety net for a change that cuts you off.

If the rebuild fails, nothing on the router changed and your edits stay pending: fix or discard them. The dialog can be reopened while an apply is running or waiting for confirmation (it reopens by itself after a page reload).

## What the Overview tab shows

### Reboot banner

Shown only when an update is installed but the router is still running the old kernel (or kernel modules, or boot image). It says which kernel is running and which is installed.

| Control | What it does |
| --- | --- |
| Reboot now | Asks for confirmation, then reboots the router (`helios-ctl reboot`). Every network loses internet for a minute or two. Refused while a change is being applied or waiting for confirmation. |
| Schedule... | Shown only if no reboot window is set. Opens System -> [Updates](Page-Updates), where the reboot window lives. |

If a reboot window is set, the banner says when the router will reboot by itself.

### Security upgrade for remote devices

Shown when WireGuard is on and some of its devices were set up before HeliOS gave every device a preshared key, or OpenVPN is on and some of its devices were set up before each got its own tls-crypt-v2 key (`helios-ctl key-upgrades`). **Upgrade devices…** opens a wizard, written for people who don't know VPNs, that walks through it one device at a time:

1. **What is this about?** Why it matters in plain words (traffic recorded today could be read by a future quantum computer; the extra key stops that), the devices it applies to (untick any you don't have with you), and what you'll do.
2. **Each device:** get it and open the WireGuard or OpenVPN Connect app, then **Make the new setup**. For WireGuard this is `remote-wg-renew`: a new key pair and preshared key, same address; the QR code (phones) or `.conf` download (computers) is shown once, with how to add it. For OpenVPN it's `remote-ovpn-renew`: a new key, certificate and tls-crypt-v2 key, as a `.ovpn` download (no QR code), with how to move it onto a phone (AirDrop, Quick Share or a cable, not e-mail or chat) and import it. **Next** waits for "It's added on …". **Skip this device** leaves it as it was. Once its setup is made, **I can't finish this one now** warns that its old setup stops at Apply.
3. **Last step: switch over.** **Apply now** opens the usual apply-and-confirm window, then you turn on the new connection on each device and delete the old one. **Apply later** leaves it in the pending bar.

Nothing changes on the router until Apply, so devices keep working the old way during the wizard. Don't run it over one of the connections being upgraded: after Apply the page can't reach the router to confirm, and the change rolls back by itself. Skipped devices keep the banner up until they're done.

### Updates card

The running HeliOS version, when it was last checked, and whether an update is available. **Check for updates** and **Install update** work as on [Updates](Page-Updates), including the two-minute confirm-or-rollback window; **What's new** links there. Hidden on routers not set up from the HeliOS flake.

### DNS upstream warning

Shown under the reboot banner when the Default AdGuard Home can't reach one or more of its upstream resolvers. Photosphere asks AdGuard to test its upstreams (`helios-ctl dns-health`, AdGuard's own **Test upstreams**) when the page opens and every 5 minutes, and lists each failing upstream with AdGuard's error, such as `connection reset by peer`.

- Yellow: some upstreams fail. With parallel requests (the HeliOS default) AdGuard still answers from the others.
- Red: every upstream fails, so lookups fail on each network that uses the Default profile.

Change the upstreams in the AdGuard dashboard (Settings → DNS settings). Nothing shows while AdGuard itself is down; its service tile shows that.

### Tiles

The row of tiles refreshes every 10 seconds (the live numbers update every 2 seconds).

| Tile | Meaning |
| --- | --- |
| Internet | Online, Offline or Unknown, with how long it has been in that state. This comes from the outage monitor, which pings 1.1.1.1, 9.9.9.9 and 8.8.8.8 every 30 seconds. Two failed checks in a row count as an outage (and the outage is dated from the first failed check). |
| Devices | The number of active DHCP leases across all networks, and on how many networks. Below it: "N new waiting to be named" (leases from devices you have not named, with a **new** badge) or "N named" (how many devices you have named in total, online or not). The lease count can include a device that has just left, until its lease expires. |
| Download now / Upload now | Current WAN throughput, measured from interface counters. The footer shows the QoS cap from the [QoS](Page-QoS) tab settings (a dash if no cap is set). |
| Outages (24 h) | Outages recorded in the last 24 hours, and when the last one ended and how long it lasted. |
| UPS | Only shown when a UPS is set up on the [Hardware](Page-Hardware) section (Devices -> Hardware). Status, charge and remaining runtime. Clicking it opens Hardware. |

### Cards

| Card | Contents |
| --- | --- |
| Internet | WAN link state, IPv4 and global IPv6 addresses, default gateway, last outage, and the number of open UPnP ports. **Live traffic** opens Traffic. The port count opens UPnP. |
| Services | The services HeliOS watches (DHCP, DNS filter, firewall, NTP, and any optional ones that are installed), each with a green, amber or red dot and a **Restart** button. The header says "All running" or "N failed". Restart runs `systemctl restart <unit>` directly; it is not a pending change. Services that are not installed and not running are hidden. |
| Admin Tailscale | Whether the router's admin exit node is online (or "not logged in"), its Tailscale address, and how many peers are online. While the router needs a login, the card shows an **Auth key** field: paste a key made in the Tailscale admin console (Settings → Keys, tagged `tag:helios`, after applying your tailnet policy) and press **Log in**. Once it's online, **Log in with a new key** does the same, after asking, because the router logs out first. The key goes to `helios-ctl tailscale-login` over stdin and is stored in `/var/lib/tailscale/authkey` (mode 0600); NixOS's `tailscaled-autoconnect` logs in with it using the router's tag and flags. |
| System | Uptime, load average (1, 5, 15 minutes) and memory used with a bar. |

## Gotchas

- "Devices" on the tile counts leases, not devices that answer right now. The Devices tab has the real online state.
- If the router has just started, the Internet tile may say Unknown until the first outage check has run.

## Under the hood

- Page: `viewOverview` in `pkgs/photosphere/photosphere.js:450`. Data comes from `helios-ctl status`, `reboot-status`, `key-upgrades` (the security upgrade banner), `dns-health` (the DNS upstream warning) and `hardware` (for the UPS tile).
- Pending bar and Apply dialog: `photosphere.js:341` and `:387`. Backend: `cmd_pending`, `cmd_discard`, `cmd_apply_start`, `cmd_apply_run`, `cmd_confirm`, `cmd_rollback` at `helios-ctl.py:835-974`. The 120 s window is `CONFIRM_SECONDS` (`:65`).
- Outage monitor: `cmd_uplink_check` (`helios-ctl.py:2599`), run by the `helios-uplink` timer in `modules/photosphere.nix`. State is in `/var/lib/helios/uplink.json` and `outages.jsonl`.
- The list of watched services is built in `modules/options.nix` (the `services` list written to `/etc/helios/config.json`).
- Advanced mode: `photosphere.js:2248-2285`.
- The offline demo uses the mock backend in `tests/mock/base1/cockpit.js`, which answers the same `helios-ctl` calls with sample data.
