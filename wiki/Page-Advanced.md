# Advanced tab

What is left here is shown only in Advanced mode (the Basic/Advanced switch, see [Header and navigation](Page-Header-and-Navigation)), under the System tab. Other cards that used to live here:

| Card | Now at |
|---|---|
| HeliOS updates, Maintenance | [Updates](Page-Updates) |
| Admin account, Passkey sign-in | [Account & sign-in](Page-Account) |
| Services, Podman | [Services](Page-Services) |
| AI log triage | [Log AI](Page-Log-AI) |
| Drivers, Security scan | [Hardware](Page-Hardware) |

The Backups card lives on [History](Page-History).

## System card

Shows the hostname, domain and uptime. Links open Cockpit's System overview, Logs, Services and Software updates, plus AdGuard Home in a new tab at `http://<admin gateway>:3000` from admin networks. The Cockpit menu shows Logs, Services and Terminal alongside HeliOS. Other installed Cockpit pages are available by address.

## Time zone card

The router's clock. Every schedule runs on it: the reboot window, Log AI's checks and its daily summary, and the 08:00–22:00 "daytime" outside which Log AI's summary is held rather than sent. Until set it's UTC; the card warns when that differs from your device's zone and offers **Use this device's time zone** in one tap, or another name (like `America/Chicago`) under **Another time zone**. **Back to UTC** removes the setting. It's a pending change (Apply). If site.nix sets `helios.timeZone`, the card shows it read-only.

## Under the hood

- `pkgs/photosphere/photosphere.js`: `viewAdvanced()`.
