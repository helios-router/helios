# Mutes

The Mutes page (System tab, next to Notifications) lists every rule that keeps a log line from alerting: the ones HeliOS ships and your own, in one table. A Log AI notification's **Mute** button opens it with that warning filled in. Mutes apply from Log AI's next check (every 10 minutes by default); there is nothing to Apply.

Related pages: [Notifications](Page-Notifications) (the topics, and what sends what), [Log AI](Page-Log-AI) (AI log triage settings: warm-up and shadow mode), [Configuration reference](Configuration-Reference#mute-regexes) (the regex rules).

## How Log AI decides

Each warning in the journal is a line `unit: message`, with every number shown as `#`. In order:

1. **Severe** lines go to Flare at once: kernel oops, panic or BUG, out-of-memory kills, disk and filesystem errors, SMART and machine-check errors, segfaults, sign-ins (any successful SSH login, failed passwords) and the router's trap. No mute can touch them.
2. **Mutes**: the first one that matches decides. A mute only quiets the pushes: *Ignore* means no Flare and no Aurora; *Aurora* sends the line to the Aurora topic as "notable log events" instead of Flare. A muted line never warms up or escalates, whatever the model says about it. It isn't hidden, though:
   - the photon verdict lists what each check muted ("Muted for Flare", with the patterns and counts, each marked "(muted for Flare)");
   - a muted warning Log AI hasn't seen in 7 days still goes to the model, at the end of its list and marked `[muted]` (up to 20 a check). The model is told to leave those out of its alert, severity and summary, and it gives them a shadow route like the rest, so the [shadow check](#log-ai-shadow-check) compares it fairly.

   Muting a warning that's warming up stops the warm-up. Unmuting one makes it new again: it warms up from the start.
3. A failed start, a failed unit, link down, and nftables or Kea errors are worth an alert without asking the model, but warm up first.
4. Everything else goes to the model if Log AI hasn't seen it in the last 7 days.

### Warm-up

A new warning that would alert (the model rates it high, or step 3) goes to **Aurora** first, as "new log warning", saying what will send it to Flare: "Goes to Flare if it comes back: 5 times or in 3 checks within 6h." It goes to **Flare** ("recurring log warning", high priority) when, within the window (6 hours), it has shown up 5 times, or in 3 separate checks, or a check had 3 times as many of it as the one before. A warning that's already 5 times in its first check goes to Flare at once. After it has been to Flare it doesn't alert again until it's 7 days old. The numbers, and warm-up itself, are in System → Log AI → Warm-up.

## The Mute button

Log AI's recurring-warning Flare and its first-time note on Aurora carry a **Mute** button. It opens `#mutes/<pattern ids>` on this page with the warning filled in: the unit and the start of the message as a regex. Check it, pick **Drop it** or **Send to Aurora instead**, add a reason if you like, press **Mute…** and confirm. Severe Flares have no button, because severe lines can't be muted.

The button is only a link: the router's Photosphere address and the warnings' 16-character ids. It carries no log text and no credential, so anyone who reads Flare (family phones too) gets nothing from it but a sign-in page. Muting needs the admin sign-in (the passkey gate when it's on). Where the link points: `helios.logwatch.photosphereUrl`, by default the passkey gate's address when it's on, else `https://<hostName>.<domain>:9090`. If the sign-in drops the `#mutes/...` part of the link, the same warning is at the top of **Recent alerts**.

Why not an ntfy `http` action that mutes in one tap? It would have to carry a credential that can change the router, and ntfy keeps an action's details with the message, where every reader of Flare could see them and replay them. A link plus the admin sign-in costs one more tap and gives nothing away.

## Cards

### Mute this alert

Only when you came from a Mute button: each warning from that notification, what happened to it (sent to Flare, warming up, judged harmless), the model's summary, and the mute form, filled in. A severe line says it can't be muted. One that's already muted names the mute. A warning older than 7 days is no longer in Log AI's records.

| Field | Details |
| --- | --- |
| Unit | A regex that must match the whole unit name, such as `kernel` or `adguardhome-family\.service`. Empty: any unit. |
| Message | A regex that may match anywhere in the message. Numbers are `#`. Keep the part that names the problem. |
| Drop it / Send to Aurora instead | The action. |
| Why | Optional, one line. |
| Mute… | Asks to confirm, then saves. Refused, with the reason, if the regex breaks [the rules](Configuration-Reference#mute-regexes), matches every line of a unit, or would hide a line that always alerts. |

### All mutes

One table of every mute, yours first. Click a column header to sort by it, again to reverse, and a third time to return to that order; your browser remembers it.

| Column | Shows |
| --- | --- |
| Source | **Yours** or **Default** (shipped in `pkgs/logwatch-mutes.json`). |
| Unit | The unit regex, or "any". |
| Pattern | The message regex. |
| Action | Ignore or Aurora. |
| Reason | Why it's there. Every default has one. |
| Last matched | How many lines it has matched and when last ("never" if it hasn't). Log AI counts these as it goes (`mute-hits.tsv`). |
| On | For a default, a switch: off means you hear about those lines again. For yours, **Remove** (asks first). |

Above the table: a **Source** filter (all, yours, defaults), an **On/Off** filter and a search box that looks in the unit, pattern, reason and id. The count in the corner shows how many rows match, and how many of your 100 mutes you've used. A mute someone edited into `state.json` that doesn't pass the checks is listed above the table as left out, with the reason. **Add a mute by hand** under the table has the same form, empty.

### Recent alerts

Warnings that went to Flare or Aurora, or are warming up, in the last 7 days, newest first, each with **Mute…**. The warm-up rule in force is above the list.

### Log AI shadow check

Shadow mode (on by default; System → Log AI) asks the model, in the same call it already makes each check, whether each new warning should go to Flare or Aurora, with a short reason. That answer is only recorded (`/var/lib/logwatch/worker/shadow.jsonl`, the last 5000): the rules, mutes and warm-up still decide where every notification goes. The card compares its answers with what happened, per warning:

| Number | Meaning |
| --- | --- |
| Agreement | The share of warnings it answered where it agreed with what happened. |
| False alarms | It said Flare, but the warning is muted now (by you or a default), or the rules judged it quiet. |
| Misses | It said Aurora, but the warning is severe, or went to Flare and is still unmuted. |
| No answer | Its answer didn't parse, or it skipped that line (it's asked about the first 20 per check). Not counted either way. |

A few examples of each follow, with the model's reason. `helios-ctl logwatch-shadow-report` gives the same as JSON. Severe lines never go to the model (that would change its main verdict), so in practice misses are warnings that kept coming back. Muted warnings do go to the model, so a false alarm can be a line you muted that it would have sent to Flare.

## Gotchas

- The table shows what's saved. Log AI picks it up at its next check, not straight away.
- Turning a default off and back on, or removing your mute, doesn't resend pushes for lines it quieted while it was on. Photon's verdicts from that time list them.
- A check with only muted warnings can still ask the model (once per new pattern a week, for photon and the shadow check). It never sends a push.
- Mute changes are committed on their own, like pausing a device. If other changes are pending, they wait with them (as "Change Flare mutes") but still apply from the next check.
- A mute matches the line with numbers as `#`, so `wg0` is `wg#` and `EXT4-fs` is `EXT#-fs`.

## Under the hood

- Page: `viewMutes`, `allMutesCard`, `muteForm`, `mutePattern`, `shadowCard` in `pkgs/photosphere/photosphere.js`.
- Backend: `cmd_logwatch_mutes` (`--patterns`, `--tsv`), `cmd_logwatch_mute_add`, `cmd_logwatch_mute_remove`, `cmd_logwatch_mute_default` (disable, enable), `cmd_logwatch_shadow_report`, with the checks in `lw_regex_problem` and `lw_mute_problem` (`pkgs/helios-ctl.py`).
- Rules: `pkgs/logwatch-mutes.json` (severe and watch lists, defaults, limits, probe lines); checked again at rebuild by `pkgs/logwatch-mutes.nix`. Both checks run against `tests/fixtures/logwatch-mute-cases.json`.
- The run: `pkgs/logwatch.sh` and `pkgs/logwatch.awk`. Before each run `helios-run-logwatch` (`modules/discovery.nix`) asks `helios-ctl logwatch-mutes --tsv` for the list, falling back to the one from the last rebuild. Warm-up state in `/var/lib/logwatch/worker/seen.tsv`, hit counts in `mute-hits.tsv`, shadow verdicts in `shadow.jsonl`.
- State: `state.json` `logwatch.mutes` and `logwatch.disabledMutes`; settings `logwatch.warmup` and `logwatch.shadow`.
