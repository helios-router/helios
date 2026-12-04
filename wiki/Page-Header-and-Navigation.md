# Header and navigation

Everything that stays on screen no matter which tab you open: the title, the tabs (or the phone tab bar), the theme button, the pending changes pill and Apply button, the apply dialog and the reboot notice. This page explains how each one works.

## Title bar

| Item | What it shows |
|---|---|
| Sun logo and title | "HeliOS on *hostname*" (the router's host name). The browser tab title uses the same text. |
| Subtitle | "Connecting..." until the first answer arrives, then "Up 3d 4h" (router uptime). It is read once when the page loads and is not refreshed, so reload the page to update it. |

## Tabs

The header shows up to seven tabs. Open one to see its sections in a bar under the header.

| Tab | Basic sections | Advanced sections |
|---|---|---|
| Overview | Overview | |
| Devices | Clients, Printing (when in use) | Hardware |
| Networks | Networks, Internet & QoS | DNS & filtering |
| Firewall | Rules, UPnP & Port Forwarding | |
| Remote access | Heliosphere | Admin Tailscale |
| Insights | Traffic, Activity & history | |
| System | Notifications, Mutes, Log AI, Updates, Account & sign-in | Services, Advanced |

Remote access is shown when Heliosphere or the router's Admin Tailscale connection is enabled. The Devices tab has a red number for unnamed devices. The active tab stays highlighted when you open one of its sections.

Old links still work. `#upnp` opens Firewall, UPnP & Port Forwarding, `#firewall/filtering` opens DNS & filtering, and bookmarks such as `#qos`, `#history` and `#printing` open the same pages as before.

### Phones

On a narrow screen the tabs move to a bar at the bottom: Overview, Devices, Networks, Firewall and More. More lists Remote access, Insights and System, plus Cockpit's Logs and Terminal. The header shows the name of the current page instead of the router's uptime line.

### Cockpit's own menu

The signed-in shell uses a dark HeliOS sidebar with the router name and signed-in user. HeliOS opens by default. Logs and Services are under System, and Terminal is under Tools. Other built-in pages that are available on the router still open by URL. On phones, the menu button in the top bar opens the sidebar.

## Theme button

The sun/moon button switches the shell and Photosphere between light and dark. Choose Default in Cockpit's Session menu to follow your operating system. The browser remembers your choice, and charts redraw when the theme changes.

## Basic and Advanced

A two-button switch (Basic, Advanced) sits at the right of the section bar. It is shown only on tabs that have advanced sections. There is no gear button any more.

- It is stored in the browser, per browser and per router address. It is not a router setting, and other people using the UI are not affected.
- Default is Basic.
- If you switch to Basic while on an advanced section, Photosphere opens the tab's first section.
- If you open an advanced section by address while Advanced is off, you see a card "Advanced setting" with a "Show advanced settings" button. Pressing it switches to Advanced.
- Advanced reveals more sections and controls. Router settings still use the same Apply flow.

## Signing in and "Administrative access needed"

While you are signed in to Cockpit, Photosphere runs its commands as root through a small service (`helios-admin`). The service only answers the admin account, and only from inside a live Cockpit sign-in. Cockpit's "Administrative access" switch is therefore not needed for HeliOS pages. Over SSH the service refuses to run.

If the service is unavailable, Photosphere falls back to Cockpit's own administrative access. If that is off too, a yellow notice appears under the header. It disappears after the next command that works. Use the lock control in the top bar to switch between Limited access and Administrative access for actions in Cockpit that require elevated privileges.

### Session limits

A sign-in ends after 15 minutes without activity, and after 60 minutes at most. Change the limits with `helios.admin.session.idleMinutes` and `helios.admin.session.maxMinutes` in `site.nix`. The passkey sign-in page uses the same limits. In the last 5 minutes Photosphere shows a yellow notice with the time left. Staged changes are kept: sign in again and carry on.

## Pending changes

When something is pending, a pill in the header says "N changes pending" and an Apply button appears next to it. The pill opens the full list below, with **Discard**.

Most changes in Photosphere are **saved but not live**. Saving only edits the router's settings file (`state.json`). The pill and Apply button stay in the header until you apply or discard.

| Part | What it does |
|---|---|
| Title | "1 pending change" or "N pending changes". |
| List | A plain-English line per change, such as "Add earth (family, default)" or "Change qos settings". The first 6 are listed, then "...and N more". |
| **Discard** | After a confirmation, throws away every edit since the last apply (it restores the settings file from the last saved version). Nothing on the router changes. |
| **Apply changes** | Starts the apply, and opens the apply dialog. |

The bar refreshes every 5 seconds and after every save, and it is hidden when there are no changes.

What it does **not** cover:

- Some actions happen immediately and never show up as pending: closing UPnP ports, printer test pages, pausing and cancelling print jobs, rotating or importing the WireGuard server key, creating or removing stored secrets (VPN configs, logins, proxy passwords), starting a model download, backing up, rebooting, changing the admin password, turning two-factor sign-in on or off.
- Pausing and resuming a device updates the live firewall right away. If other edits are pending, the saved toggle stays with those edits. Otherwise it is committed right away.
- Discard only reverts the settings file. Secret files that were written immediately are not undone.

Some pages (Remote access, Services, Printing) say "apply to activate" in their notices: that is this bar.

## Apply dialog

Pressing **Apply changes** runs a rebuild of the router's configuration in the background (it keeps going if you close the page) and then gives you a time-limited chance to confirm. The dialog opens by itself if you load Photosphere while an apply is running or waiting for confirmation, and it polls every second.

| Stage | What you see | What is happening |
|---|---|---|
| Running | "Rebuilding with your changes. This usually takes under a minute", the list of changes, a progress bar and the live log. | `nixos-rebuild switch` in a background unit. When it succeeds, HeliOS also syncs AdGuard client profiles and removes printers that no longer exist in the settings. |
| Keep these changes? | "Changes are live." and a countdown from 2:00 with **Keep changes** and **Revert now**. | The new configuration is already running. A timer will roll back automatically after 120 seconds. |
| Failed | "The rebuild failed. Nothing on the router changed. Your edits are still pending." plus **Close**. | The edits stay pending so you can fix or discard them. |
| Rolled back | "Rolled back." plus a message and **Close**. | The previous system generation is running again. |
| Done | Dialog closes, page redraws. | Changes were kept. |

- **Keep changes** stops the rollback timer and saves the settings as a new entry in [History](Page-History). The entry's title is the first change, plus "(+N more)".
- **Revert now**, or letting the countdown run out, runs `nixos-rebuild switch --rollback` and restores the settings file to the last saved version. **Your pending edits are discarded in a rollback**, unlike after a failed rebuild.
- The countdown is the safety net for changes that cut you off (for example a wrong VLAN): if you cannot reach the page to confirm, the router returns to the last good state by itself. Closing the page during the countdown therefore also ends in a rollback unless you confirm in time.
- Only one apply can run at a time. "Nothing to apply" is the error if there are no changes.

## Reboot notice

Most updates take effect when you apply. A new kernel, kernel modules or boot image only run after a reboot. HeliOS compares what is booted with what is installed.

- **Overview banner** (Overview only): when a reboot is waiting, a blue banner says "Reboot to finish an update", names the running and installed kernel, and shows either "It reboots by itself *Sun 04:00*" (if a reboot window is set) or "Everything else is already updated." Buttons: **Reboot now**, and **Schedule…** (shown when no window is set, opens Updates).
- **Reboot now** asks for confirmation ("Everything on your network loses internet for a minute or two"). It is refused while an apply is running or waiting for confirmation.
- **Notification**: once a day HeliOS checks, and sends one notification per new kernel ("Reboot needed") through [Notifications](Page-Notifications), if that service is on.
- The schedule itself lives on System > Updates: see [Updates](Page-Updates), "Maintenance".

## Messages ("toasts")

Short messages appear at the bottom: green for success (about 3.5 seconds), red for errors (about 7 seconds).

## Under the hood

- `pkgs/photosphere/index.html`: header, tabs, section bar, Basic/Advanced switch, bottom tab bar, `#access` alert, `#pending` list.
- `pkgs/cockpit-theme/` contains the signed-in shell patch and stylesheet. `modules/photosphere.nix` installs the Cockpit package and sidebar menu overrides.
- `pkgs/photosphere/photosphere.js` uses Cockpit's `shell:style` browser preference and migrates the former `photosphere-theme` setting on first load.
- `pkgs/photosphere/photosphere.js`: `api()` calls `helios-admin` first and falls back to Cockpit's superuser channel if the helper is unavailable.
- `pkgs/photosphere/photosphere.js`: `refreshPending()`, discard and apply buttons (5 s poll).
- `pkgs/photosphere/photosphere.js`: `openApplyModal()`, 1 s poll of `apply-status`.
- `pkgs/photosphere/photosphere.js`: advanced mode (`photosphere-advanced`), `CHILD_PAGES`, `applyAdvanced()`, `syncTabMenu()`, `VIEWS`, `rerender()`.
- `pkgs/photosphere/photosphere.css`: the phone layout (bottom tab bar and device cards).
- `pkgs/photosphere/photosphere.js`: `rebootNow()` and the Overview reboot banner.
- `pkgs/helios-ctl.py:835-858`: `pending`, `discard`, `restore`. `:295-345` `describe_change()` builds the list.
- `pkgs/helios-ctl.py:875-980`: `apply-start`, `apply-run` (`CONFIRM_SECONDS = 120`, line 65), `confirm`, `rollback`, `apply-status`, `apply-dismiss`.
- `pkgs/helios-ctl.py:1069-1170`: `reboot_status()`, `reboot`, `reboot-window`, `reboot-check`.
- `modules/recovery.nix:82-85`: the daily `helios-reboot-check` timer.
