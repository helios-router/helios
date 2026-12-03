# Notifications

The Notifications section (System tab) sets up and tests push notifications from the router to your phone. HeliOS runs its own notification server (ntfy) on the router. Your phone subscribes to it with the free ntfy app, and the router posts messages when something needs your attention. (Inside HeliOS this feature is called Solar Wind.)

Related pages: [Overview](Page-Overview), [Hardware](Page-Hardware) (UPS alerts), [Flare mutes](#flare-mutes) (on this page).

## Topics

Messages go to one of these topics. Subscribe to flare and aurora on your phone; the admin-only ones on your own phone only.

| Topic | Name (default) | Used for |
| --- | --- | --- |
| Flare | `flare` | Urgent things: a service that stopped or stays down, critical log events, new serious security findings, UPS trouble. Sent at high priority. |
| Aurora | `aurora` | Information: internet is back, a service recovered, a reboot is needed or about to happen, AI log summaries, a finished security scan, normal UPS events. Sent at default priority. |
| Corona | `corona` | Admin only: the passkey sign-in page's one-time codes, and an alert each time someone asks for one (which means the admin password was used). Sent at high priority. Subscribe on your own phone only; it isn't listed on this page. |
| Photon | `photon` | Admin only, optional: Log AI's own verdict after every check ("nothing unusual", "3 new patterns: sshd noisy, likely harmless"), or one line when a check was skipped (busy-router pause, model not downloaded yet) or failed. Sent at low priority, so the phone doesn't ping. Same access as corona; not listed on this page. Turn it off under Advanced → AI log triage → "Send each run's verdict". |

The topic names can be changed in the site configuration (`helios.solarWind.topics`). The page shows the real names.

## When is the tab empty?

If notifications are switched off in the site configuration, the tab shows one card: "Notifications are off", telling you to set `helios.solarWind.enable = true` in `site.nix`. The feature is on by default. The setting is changed in the site file, not in Photosphere.

## Cards

### Recent notifications

The messages from the last 72 hours, newest first, up to 40, from both topics. Each row has a coloured pill (red flare, blue aurora), a title, the message (shortened after 220 characters) and how long ago it was sent. If there are none: "Nothing sent yet. Use Send test to try it."

The server only keeps messages for 72 hours.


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

The password is stored hashed for the server, and also kept in plain text in a root-only file on the router (`/var/lib/helios/solarwind-phone.json`) so **Show** can display it later. This tab refreshes every 20 seconds but pauses while you type in the login form.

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
| AI log triage: a new warning that would alert (the model rates it high, or a failed start, link down, nftables or Kea error) | aurora first ("new log warning"); flare once it comes back ("recurring log warning"), see [Warm-up](#warm-up) |
| AI log triage: warnings the model rates medium | aurora |
| AI log triage: lines a mute sends to Aurora ("notable log events") | aurora |
| Router trap knock: a single try on the router's web ports (80, 443, an AdGuard or DNS web port) from a network without admin access, such as a tablet app checking its connection ("notable log events"; the try was dropped) | aurora |
| AI log triage paused or resumed because the router was busy | aurora |
| AI log triage: the model's verdict on every check, or why a check was skipped or failed | photon (low priority) |

The log-based alerts need the optional log watcher service to be on (Advanced tab, Services). The other alerts need only notifications to be on.

## Flare mutes

System → Flare mutes (shown while Log AI is on) is where noisy log lines are silenced. Log AI applies mutes from its next check; there is nothing to Apply.

**From a notification.** Every Log AI message about warnings (the recurring-warning Flare and the first-time note on Aurora) has a **Mute** button. It opens this page at `#mutes/<pattern ids>` with that warning filled in: the unit and the start of the message as a regex, numbers shown as `#`. Check it, pick **Drop it** or **Send to Aurora instead**, add a reason if you like, press **Mute…** and confirm. Severe lines' Flares have no Mute button: they can't be muted.

The button is only a link: the router's Photosphere address and the warnings' 16-character ids. It carries no log text and no credential, so anyone who reads Flare (family phones too) gets nothing from it but a sign-in page. Muting needs the admin sign-in (the passkey gate when it's on). Where the link points: `helios.logwatch.photosphereUrl`, by default the passkey gate's address when it's on, else `https://<hostName>.<domain>:9090`. If the sign-in drops the `#mutes/...` part of the link, the same warning is at the top of **Recent alerts**.

Why not an ntfy `http` action that mutes in one tap? It would have to send a credential that lets it change the router, and ntfy actions are stored with the message, so every reader of Flare could read it and replay it. A link plus the admin sign-in is one more tap, and safe.

| Card | Shows |
| --- | --- |
| Mute this alert | Only when you came from a Mute button: each warning from that message, its state (sent to Flare, warming up, judged harmless), the model's summary and the mute form. A severe line says it can't be muted; one that's already muted names the mute. If the warning is older than 7 days, Log AI no longer has it. |
| Recent alerts | Warnings that went to Flare or Aurora, or are warming up, in the last 7 days, newest first, each with **Mute…**. The warm-up rule in force is above the list. |
| Your mutes | Your own (up to 100): the unit and message regex, drop or Aurora, how many lines it matched and when last, and **Unmute**. **Add a mute by hand** has the same form, empty. A mute someone edited into `state.json` that doesn't pass the checks is listed as left out, with the reason. |
| Built-in mutes | The ones HeliOS ships (`pkgs/logwatch-mutes.json`) with the reason for each and a switch. Switch one off to hear about those lines again. |

What a mute can't do (it's refused, with the reason): match every line of a unit (or of all units), hide a line that always alerts (out of memory, kernel oops, disk errors, segfaults, failed or successful sign-ins, the trap), or use regex features that aren't read the same everywhere. The rules are in [Configuration](Configuration#mute-regexes).

### Warm-up

A warning Log AI hasn't seen in the last 7 days, and that would alert, goes to **Aurora** first as "new log warning", with the line it'll take to reach Flare: "Goes to Flare if it comes back: 5 times or in 3 checks within 6h." It goes to **Flare** ("recurring log warning", high priority) when, within the window (6 hours), it has shown up 5 times, or in 3 separate checks, or a check had 3 times as many of it as the one before. A warning that's already 5 times in its first check goes to Flare at once. Once it has been to Flare it doesn't alert again until it's 7 days old. Change the numbers, or turn warm-up off (straight to Flare, as before), in Advanced → AI log triage → Warm-up.

Severe lines skip all of this and go to Flare at once, ahead of the mutes.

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

- Page: `viewSolarWind` (`pkgs/photosphere/photosphere.js:1053`), login form `phoneLoginForm` (`:1030`).
- Backend: `cmd_notify_info` (`pkgs/helios-ctl.py:2546`, with `--reveal` for the password), `cmd_notify_test` (`:2554`), `cmd_notify_recent` (`:2563`), `cmd_notify_credentials` (`:2497`), `sw_setup` (`:2459`), the sender `notify` (`:2425`).
- Callers of `notify`: `cmd_uplink_check` (`:2599`), `cmd_unit_failed` / `cmd_recover` (`:1187`, `:1204`), reboot commands (`:1130-1170`), `cmd_ups_forward` (`:3254`), `cmd_vulnix_report` (`:3300`), and `pkgs/logwatch.sh`.
- Router side: `modules/solar-wind.nix` (ntfy server, setup unit, Tailscale Funnel), site options in `modules/options.nix` (`helios.solarWind.*`), the Log AI unit in `modules/discovery.nix`.
- Log AI's rules: severe and watch lists, built-in mutes and the checks' probe lines in `pkgs/logwatch-mutes.json`; the checks in `pkgs/helios-ctl.py` (`lw_regex_problem`, `lw_mute_problem`) and again, for a rebuild, in `pkgs/logwatch-mutes.nix`; both are tested against `tests/fixtures/logwatch-mute-cases.json`. The run itself: `pkgs/logwatch.sh` with `pkgs/logwatch.awk` (mute matching and warm-up). Warm-up state is in `/var/lib/logwatch/worker/seen.tsv`, mute hits in `mute-hits.tsv` there.
- Mutes page: `viewMutes` in `pkgs/photosphere/photosphere.js`; backend `cmd_logwatch_mutes`, `cmd_logwatch_mute_add`, `cmd_logwatch_mute_remove`, `cmd_logwatch_mute_default`.
- State is not in `state.json`: tokens and logins live in `/var/lib/helios`. Flare mutes and the warm-up settings are in `state.json` (`logwatch`).
