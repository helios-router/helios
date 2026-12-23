# Updates

**System > Updates** (always shown, no Advanced mode needed): update HeliOS, upgrade NixOS and set the reboot window. [Overview](Page-Overview#updates-card) has a short Updates card that checks and installs too. See [Updates and Security](Updates-and-Security) for how updates work.

## HeliOS updates card

Header: **Update available** (yellow), **Up to date** after a check, or nothing before the first check.

| Item | Meaning |
|---|---|
| Running | The HeliOS revision `flake.lock` pins, and its date. |
| Available | After a check that found something: the newest revision and its date. |
| Last checked | When **Check for updates** last ran, or "Never". |
| What's new | The CHANGELOG.md entries added since your revision, grouped by release and section. |
| **Check for updates** | Fetches the newest HeliOS in the background (`helios-ctl update-check-start`). Installs nothing. While it runs, the card shows the elapsed time and a live log of what Nix is downloading; it keeps running if you leave the page. If it fails, the card shows the error, with the log under **Show the log**. |
| **Install update** | Confirms, then installs exactly the revision shown (`helios-ctl update --rev …`) and opens the Updating HeliOS dialog. Disabled while settings changes are pending or an apply is running. |

The dialog works like Apply: the update runs at once, but the router keeps booting the old HeliOS until you press **Keep update**. **Revert now**, or two minutes without a confirm, switches back. See [Update and security reference](Update-and-Security-Reference#how-an-update-is-applied).

If `flake.lock` has no `helios` input (a non-flake setup), the card says the router is updated by hand.

If the newest HeliOS isn't tested on this router's NixOS release, the card says **Upgrade NixOS first** and has no **Install update** button.

## NixOS release upgrade card

A new NixOS release is a major upgrade: it replaces the whole system under HeliOS and restarts the router. That is why it is separate from HeliOS updates. See [how a release upgrade works](Update-and-Security-Reference#how-a-nixos-release-upgrade-works).

| Item | Meaning |
|---|---|
| This router | The NixOS release `flake.nix` names. |
| Security fixes | When this release stops getting them. The header turns yellow 60 days before and red afterwards, and [Overview](Page-Overview) shows a warning. |
| Available | The release the newest HeliOS is tested on, if it is newer. |
| If you upgrade / If you stay | The risks of each choice. |
| Two tick boxes | You read the risks, and you can reach the router in person. Both are needed. |
| **Build NixOS …** | Downloads and builds the new release. Changes nothing, and can take hours on a slow router. Needs a check for updates first. |
| **Restart into NixOS …** | Restarts into the new release once. The old one stays the default. |
| **Keep NixOS …** | Makes the new release the default. |
| **Go back to …** | Restarts into the old release. So does any other restart or power cut before you select Keep. |

Settings can't be applied between the build and your decision.

## Maintenance card

Header: **Reboot needed** (yellow) or **Up to date**.

Most updates take effect when you apply. Only a new kernel (or its modules or boot image) waits for a reboot; NixOS does not patch the kernel live.

| Item | Meaning |
|---|---|
| Running kernel / Installed kernel | What is booted and what is installed. |
| Next reboot window | The next time the window opens, or "None". |
| Reboot automatically when an update needs it | Off by default. When on, the router reboots in the window below, **only if a reboot is needed**, never while a change is being applied (it skips and sends a notification, then tries again next window), and a window missed while the router was off is not caught up. A notification is sent first. |
| Days | Mon to Sun checkboxes; at least one (default Sun). |
| Time | 24-hour time, default 04:00, router's local time. |
| **Save** | Pending change ("Reboot window: sun 04:00" or "Reboot window off"). |
| **Reboot now** | Confirms, then reboots immediately. Refused while an apply is running or waiting for confirmation. |

Gotcha: "Next reboot window" and the Overview banner are computed from the saved settings, so they can show a time before you have applied; the timer itself only exists after Apply. The router also checks once a day and sends one notification per new kernel.

## Under the hood

- `pkgs/photosphere/photosphere.js`: `viewUpdates()`, `updateCard`, `maintenanceCard`, `mountUpdatesSummary` (the Overview card).
- `releaseCard` and `releaseBanner` in `photosphere.js`; `release-upgrade`, `release-restart`, `release-boot` and `release-notice` in `helios-ctl.py`; the `helios-release` units in `modules/photosphere.nix`; `pkgs/nixos-release.json`.
- `pkgs/helios-ctl.py`: `update`, `update-status` and the update branches of `apply-run`, `confirm` and `rollback` (`update_run`, `update_confirm`, `update_rollback`).
- `pkgs/helios-ctl.py:1069-1170`: reboot status, `maintenance-set`, `reboot`, `reboot-window`, `reboot-check`; `modules/recovery.nix:47-93`.
