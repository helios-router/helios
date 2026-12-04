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

## Under the hood

- `pkgs/photosphere/photosphere.js`: `viewAdvanced()`.
