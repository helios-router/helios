# Notifications

The Notifications section (System tab) sets up and tests push notifications from the router to your phone. HeliOS runs its own notification server (ntfy) on the router. Your phone subscribes to it with the free ntfy app, and the router posts messages when something needs your attention. (Inside HeliOS this feature is called Solar Wind.)

Related pages: [Overview](Page-Overview), [Hardware](Page-Hardware) (UPS alerts), [Mutes](Page-Mutes).

## Topics

Messages go to one of these topics. Subscribe to flare and aurora on your phone; the admin-only ones on your own phone only.

| Topic | Name (default) | Used for |
| --- | --- | --- |
| Flare | `flare` | Urgent things: a service that stopped or stays down, critical log events, new serious security findings, UPS trouble. Sent at high priority. |
| Aurora | `aurora` | Information: internet is back, a service recovered, a reboot is needed or about to happen, AI log summaries, a finished security scan, normal UPS events. Sent at default priority. |
| Corona | `corona` | Admin only: the passkey sign-in page's one-time codes, and an alert each time someone asks for one (which means the admin password was used). Sent at high priority. Subscribe on your own phone only; it isn't listed on this page. |
| Photon | `photon` | Admin only, optional: Log AI's own verdict after every check ("nothing unusual", "3 new patterns: sshd noisy, likely harmless"), or one line when a check was skipped (busy-router pause, model not downloaded yet) or failed. Sent at low priority, so the phone doesn't ping. Lines that [mutes](Page-Mutes) kept off Flare are still listed there, marked "(muted for Flare)". Same access as corona; listed on its own tab here. Turn it off under System → Log AI → "Send each run's verdict". |

The topic names can be changed in the site configuration (`helios.solarWind.topics`). The page shows the real names.

## When is the tab empty?

If notifications are switched off in the site configuration, the tab shows one card: "Notifications are off", telling you to set `helios.solarWind.enable = true` in `site.nix`. The feature is on by default. The setting is changed in the site file, not in Photosphere.

## Cards

### Recent notifications

The history, one tab per topic: **Flare**, **Aurora** and **Photon** (the tabs carry the configured topic names). Each lists that topic's messages, newest first: a title, the message and how long ago it was sent (hover for the date). A long message (over 220 characters or 6 lines) shows its start: click it, or **Show all (N lines)**, to read the whole message as it was sent, and **Show less** (or click it again) to fold it. What's open stays open while the list refreshes. Corona is never listed, because it carries sign-in codes.

| Control | What it does |
| --- | --- |
| Tabs | Switch topic. A number on a tab is how many messages arrived there since you last had it open, counted per browser. Nothing counts as unread on your first visit. |
| Per page | 25, 50 or 100. Remembered in this browser. |
| Newer / Older | Move through the pages. The router sends one page at a time. |

The newest page refreshes every 20 seconds. Older pages stay still while you read them.

### History

How long notifications are kept. The default is 7 days and 1000 messages per topic. **Save** adds a pending change; Apply it as usual (the notification server restarts).

| Field | Meaning |
| --- | --- |
| Keep for (days) | 1 to 90. The notification server deletes older messages, and the page stops showing them as soon as you save. |
| Messages per topic | 25 to 5000. The page lists at most this many per topic, the newest ones. The server has no count limit, so older ones stay on it until they expire. |

The server stamps each message's expiry when it arrives. A longer age applies to messages sent after you apply it. A shorter one hides older messages from the page at once, but the server removes already stored messages at their original expiry.

### Notifications

| Item | Meaning |
| --- | --- |
| Status | "Ready" once the server's users and tokens exist, otherwise "Starting up". |
| Reachable | Who can reach the server, from the `exposure` setting: "Home network and Tailscale only" (local), "Public, through your reverse proxy" (proxy) or "Public, through Tailscale Funnel" (funnel). |
| Server | The address your phone uses: your configured public URL, or `http://<gateway of your first admin network>:2586`. |
| Topics | The two topic names. |
| Send test flare / Send test aurora | Sends a real test message to that topic immediately ("Test from <router name>"). The recent list refreshes a moment later. If the server does not accept it you see "The notification server did not accept the message. Is ntfy-sh running?". |

### Phone login

The phone gets its own read-only login. A first login named `phone` with a random password is created on first boot. You can replace it.

| Field | Details |
| --- | --- |
| Username | 3 to 32 characters: lowercase letters, digits, `-` or `_`, starting with a letter. `helios` is reserved for the router. |
| Password | 12 to 128 characters. |
| Confirm password | Must match. |
| Save | Saves the login straight away (not a pending change) and restarts the notification server. The old phone login stops working. The password is sent to the router on its input stream, not in a command line. |

The password is stored hashed for the server, and also kept in plain text in a root-only file on the router (`/var/lib/helios/solarwind-phone.json`) so **Show** can display it later. The page's refresh leaves this form alone.

### Subscribe on your phone

1. Install the **ntfy** app (Android or iOS).
2. In its Settings, Manage users, add this server with the login shown.
3. Subscribe to the two topic names on that server.

The card also shows the server address (with **Copy**), the username, and the password (hidden until you press **Show**, then **Copy** appears). If exposure is "local", a note explains that phones receive notifications only on your network or over Tailscale. To receive them anywhere, set `exposure` to `funnel` (no domain needed) or `proxy` in the site configuration.

## What sends notifications

| Event | Topic |
| --- | --- |
| Internet outage ended ("Internet is back", with how long it was down) | aurora |
| A watched service failed and automatic restarts did not help | flare |
| A watched service stayed down after repeated restarts, or cannot be restarted | flare |
| A failed service is running again | aurora |
| A new kernel needs a reboot (once per kernel), and the router is rebooting now or at the scheduled window, or the scheduled reboot was skipped | aurora |
| UPS: on battery, battery low, forced shutdown, communication lost, replace battery, monitor stopped, not reachable | flare |
| UPS: back on mains, communication restored | aurora |
| Weekly security scan finds new critical or high findings | flare |
| Weekly security scan finishes with only lower findings | aurora |
| AI log triage: severe log events, at once (kernel oops, panic or BUG, out-of-memory kills, disk and filesystem errors, segfaults, sign-ins such as every successful SSH login, and the router's trap: any try on an admin port, a third distinct trapped port, or repeated web-port tries from one device) | flare (urgent) |
| AI log triage: a new warning that would alert (the model rates it high, or a failed start, link down, nftables or Kea error) | aurora first ("new log warning"); flare once it comes back ("recurring log warning"), see [Warm-up](Page-Mutes#warm-up) |
| AI log triage: warnings the model rates medium | aurora |
| AI log triage: lines a mute sends to Aurora ("notable log events") | aurora |
| Router trap knock: a single try on the router's web ports (80, 443, an AdGuard or DNS web port) from a network without admin access, such as a tablet app checking its connection ("notable log events"; the try was dropped) | aurora |
| AI log triage paused or resumed because the router was busy | aurora |
| AI log triage: the model's verdict on every check, or why a check was skipped or failed, with the lines mutes kept off Flare (patterns and counts) | photon (low priority) |

The log-based alerts need the optional log watcher service to be on (System > [Services](Page-Services)). The other alerts need only notifications to be on.

## Mutes and warm-up

Log AI warnings can be muted, and new ones warm up on Aurora before they reach Flare. Both are on their own page: [Mutes](Page-Mutes), which also explains the Mute button on Log AI's notifications.

## Setup details

- On first boot HeliOS generates two users for the server: `helios` (write-only, used by the router itself through a token) and `phone` (read-only). Nobody else can sign up, and access is deny-all by default. The secrets are kept in `/var/lib/helios/solarwind.env`, never in the Nix store.
- The server listens on port 2586 by default. Phones on non-admin networks cannot reach it (it is treated like other admin ports), unless you use the proxy or funnel exposure.
- `iosRelay` (site option, off by default) lets iPhones get instant push through ntfy.sh. Only message ids are relayed.

## Gotchas

- Sending is best effort. If the notification server is down, a notification is dropped, except UPS events, which are queued on the router and left in the queue when sending fails.
- Changing the phone login restarts the server, so there is a short gap in delivery.
- The aurora topic description in the site options mentions backups, but the nightly backup does not send a notification.
- Test notifications do not count as pending changes and need no Apply.
- Remember to rotate the phone login if a phone is lost.

## Under the hood

- Page: `viewSolarWind`, with `notifyHistory`, `retentionForm` and `phoneLoginForm` (`pkgs/photosphere/photosphere.js`).
- Backend (`pkgs/helios-ctl.py`): `cmd_notify_info` (`--reveal` for the password), `cmd_notify_test`, `cmd_notify_recent` (`--topic`, `--limit`, `--offset`, `--seen`; reads ntfy with the phone login, which can already read every topic), `cmd_notify_retention_set`, `cmd_notify_credentials`, `sw_setup`, the sender `notify`.
- Callers of `notify`: `cmd_uplink_check`, `cmd_unit_failed` / `cmd_recover`, the reboot commands, `cmd_ups_forward`, `cmd_vulnix_report`, and `pkgs/logwatch.sh`.
- Router side: `modules/solar-wind.nix` (ntfy server, setup unit, Tailscale Funnel), site options in `modules/options.nix` (`helios.solarWind.*`), the Log AI unit in `modules/discovery.nix`.
- Log AI's rules: severe and watch lists, built-in mutes and the checks' probe lines in `pkgs/logwatch-mutes.json`; the checks in `pkgs/helios-ctl.py` (`lw_regex_problem`, `lw_mute_problem`) and again, for a rebuild, in `pkgs/logwatch-mutes.nix`; both are tested against `tests/fixtures/logwatch-mute-cases.json`. The run itself: `pkgs/logwatch.sh` with `pkgs/logwatch.awk` (mute matching and warm-up). Warm-up state is in `/var/lib/logwatch/worker/seen.tsv`, mute hits in `mute-hits.tsv` there.
- Mutes page: see [Mutes](Page-Mutes#under-the-hood).
- Tokens and logins are not in `state.json`: they live in `/var/lib/helios`. The history limits (`notifications`), and the mutes, warm-up and shadow mode settings (`logwatch`), are in `state.json`. The messages themselves are in ntfy's cache (`/var/lib/ntfy-sh`).
