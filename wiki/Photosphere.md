# Photosphere

Photosphere is the HeliOS dashboard. If this is your first time using it, start with [Configure your router](Configuration). These pages explain individual screens and their settings.

| Open | Page guides |
| --- | --- |
| Anywhere | [Header and navigation](Page-Header-and-Navigation) |
| Overview | [Overview](Page-Overview) |
| Devices | [Clients](Page-Devices), [Hardware & drivers](Page-Hardware) |
| Networks | [Networks](Page-Networks), [DNS & filtering](Page-Filtering), [Internet & QoS](Page-QoS) |
| Firewall | [Rules](Page-Firewall), [UPnP & Port Forwarding](Page-UPnP) |
| Remote access | [Heliosphere and Admin Tailscale screens](Page-Remote-Access) |
| Insights | [Traffic](Page-Traffic), [Activity & history](Page-History) |
| System | [Notifications](Page-Notifications), [Mutes](Page-Mutes), [Log AI](Page-Log-AI), [Updates](Page-Updates), [Account & sign-in](Page-Account), [Printing](Page-Printing), [Services](Page-Services), [Advanced](Page-Advanced) |

## How the dashboard applies a change

Photosphere runs as a Cockpit plugin. It calls `helios-ctl` through the `helios-admin` helper to validate changes and stage most of them in `state.json`. **Apply** starts a rebuild in a background service. **Keep changes** saves the new configuration to the router's history, while automatic rollback restores the previous configuration if the new one cuts you off. Actions such as changing the admin password take effect immediately.

- [Apply and rollback flow](How-It-Works#from-a-click-to-a-running-router) covers the rebuild, timer and history.
- [Navigation internals](Page-Header-and-Navigation#under-the-hood) locates the dashboard's browser code, apply dialog and backend handlers.
- [Development](Development#a-photosphere-page) covers adding a dashboard page, with [instructions for running the browser tests](Development#browsers).
