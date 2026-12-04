# Services

**System > Services** (shown in Advanced mode): switch optional parts of HeliOS on and off, and see its containers.

## Services card

Turn optional parts of HeliOS on or off. At the next Apply, HeliOS starts or stops the service and downloads software as needed. You can roll back that settings change during the confirmation window.

**Core: always on** (no switches; a dot shows health: green all running, red if any failed, grey otherwise; hover for each unit):

| Core service | What it is |
|---|---|
| Networks and DHCP | VLANs, addresses, local names (Kea, systemd-networkd) |
| Firewall | Heliopause: isolation between networks, the trap, DNS enforcement |
| DNS and filtering | AdGuard Home |
| Time (NTP) | chrony |
| Management | Cockpit, SSH, config backups and change history |
| Health checks | Outage monitor, hardware watchdog, hardware detection, traffic stats |

**On by default / Optional extras** (each has a switch, a health dot, a download size hint, and a short description):

| Service | Group | Tab |
|---|---|---|
| Notifications | on by default (small) | [Notifications](Page-Notifications) |
| Weekly vulnerability scan | on by default (small) | none |
| Print server | optional (medium) | [Printing](Page-Printing) |
| Remote access | optional (medium) | [Remote access](Page-Remote-Access) |
| AI log triage | optional (large) | [Log AI](Page-Log-AI) |
| Passkey sign-in | optional (small) | [Account & sign-in](Page-Account) |

Each row shows "site.nix default" when you have not touched it, or "set here" with a **reset** button that returns it to the `site.nix` default. A **Settings** link appears for services that are on and have a tab. Toasts say "apply to download and start it" or "apply to stop and remove it".

**Switched elsewhere** (links only): QoS ([QoS](Page-QoS)), UPnP ([UPnP](Page-UPnP)), UPS and neighbour discovery (drivers on [Hardware](Page-Hardware)), and Tailscale admin access, which is set in `site.nix` only because it needs an auth key and switching it off could cut off your remote admin access.

Gotcha: the tab of a service that is switched on but not applied yet shows (for Remote access and Printing) a "Not started yet" card.

## Podman card

See the status, image, CPU and memory of the HeliOS-managed Podman containers, including ntfy and the selected local llama.cpp backend. The table refreshes while the card is open. Log watcher and the on-demand llama.cpp instance can be idle between runs. **Logs** opens the recent systemd journal for that service, including errors that occurred before its container started.

**Restart** requests an immediate systemd restart for CUPS or an AdGuard instance. Restarting an AdGuard instance briefly interrupts DNS for networks using it.

Under **Optional containers**, choose On, Off, or Follow site.nix for CUPS and log-watcher. Use [DNS & filtering](Page-Filtering) to create DNS Profiles and open active AdGuard instances. Assign profiles to VLANs in [Networks](Page-Networks).

## Under the hood

- `pkgs/photosphere/photosphere.js`: `viewServices()`, `servicesCard`, `mountPodman`.
- `pkgs/services.json`: service catalog. `pkgs/helios-ctl.py:1517-1572`: `services`, `service-set`; `modules/options.nix:11-21` defaults.
