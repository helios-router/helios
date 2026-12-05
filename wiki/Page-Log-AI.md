# Log AI

**System > Log AI** (always shown), next to [Mutes](Page-Mutes): settings for AI log triage. While the service is off, the page offers **Turn on**.

## Daily summary card

Once a day (10:00 by default, plus up to 20 minutes) Log AI looks at the whole of the day before, for connections a check of one warning at a time can't see: a warning that starts right after another one, a unit failing at the same hour, one address in several units' lines, a link reset followed by DHCP or WAN renewals, a known warning slowly growing.

- **Code does most of the work.** Every check adds to a small table for the day (`/var/lib/logwatch/worker/days/<day>.tsv`: count per hour, when each pattern came back, the addresses in its lines), so the summary never re-reads a day of journal. From that, code picks the patterns worth a closer look: new today, a spike against the last week's median, one starting within 20 minutes after another (twice or more), an address shared by different units, everything in one hour, anything sent to Flare. It adds a few counters the router keeps: firewall trap hits and knocks (top sources and ports), WAN address leases and link drops, failed internet checks, unit failures, DHCP leases, reboots, system changes.
- **The model reasons over that list only**, not over raw logs, with each pattern as an id (P1, P2…) and addresses as aliases (addr-1). It answers with a verdict (**quiet**, **worth a look**, **act now**) and up to 5 findings, each citing the ids it's based on; findings that cite nothing real are dropped, and "no hidden patterns found" is a fine answer.
- **Thinking.** With a model that has a thinking switch (the presets do), the summary turns thinking on, and each regular check turns it off, explicitly every time. A model that always thinks is used as is; one that never does is asked to reason in an analysis field first. Its reasoning is never stored with the summary or sent: only a small debug file (`digests/debug.log`) keeps it.
- **Small GPUs.** On an Intel HD 530-class iGPU a thinking answer can take several minutes. The regular checks wait while it runs (their skipped lines go to the next one). Turn **Let the model think first** off for a quicker, plainer summary; a runaway answer (repeating itself, or past the token cap) falls back to a no-thinking one automatically.
- **Delivery.** A low-priority note on the admin-only Log AI topic (photon), titled like "router1 - yesterday: worth a look"; an **act now** also goes to Flare, but only between 08:00 and 22:00, so a night-time run (a catch-up after a reboot, or a time you set) never wakes you: it then says so on the Log AI topic instead. If the model can't run, the part code works out still goes out, with the reason.

On the card: the latest summary, its findings (each pattern id links to the [Mutes](Page-Mutes) page), **Useful** / **Wrong** / **Wrong, but led to a fix** per finding (the last for a wrong reading that still pointed at something worth fixing; only Useful counts as the model being right), **What it looked at**, the 14 days before, and **Run now** (today so far; at most every 10 minutes). Summaries are kept 30 days. The tally per model shows on the Mutes page's shadow check, so you can compare a model you added against a preset on your own logs.

Settings (in the AI log triage card, **Daily summary**): on/off, the time (needs Apply), the days it runs (Run now works any day), answer length in tokens (300–4000, default 1500), thinking on/off, and where it goes (photon, or only this page). The instructions are in `pkgs/logwatch-models.json` (`digestPrompt`); `logwatch.digestPrompt` in state.json overrides them.

## AI log triage card

Shown while the AI log triage service is on. A local language model reads warning-and-worse log lines on a schedule and sends a notification if something needs attention. Known-critical patterns (disk errors, out of memory, link down, failed services, any SSH login, trap hits) alert immediately without the AI. Repeats are collapsed and a pattern already seen in the last 7 days is not sent to the model again. The log text is treated as data; the model can only choose whether to alert and write a short summary. Medium severity goes to the informational topic, high severity to the urgent one, low is ignored. Needs [Notifications](Page-Notifications) to send anything.

Header status: **Running on schedule**, **Paused** or **Not running**. A grey line tells you this router's RAM, CPU cores, whether it has a GPU, and the recommended model (the largest that fits in half of RAM minus 2 GB; without a GPU and under 8 cores, no bigger than Medium; or "Too little memory for a local model: use another machine").

If paused: a warning with the reason and when it resumes, and **Resume now**.

### Model

| Choice | Notes |
|---|---|
| Tiny 0.6B, Small 1.7B (default), Medium 4B, Large 8B, Extra large 14B | Each shows download size and RAM needed. Badges: **recommended**, **downloaded**, **too big here** (needs more than half of spare memory). |
| From site.nix | The model file set in `site.nix`. |
| Custom file | An absolute path ending in `.gguf`, no `..`. Required when chosen. |

**Your models / Add a model from a link**: paste a Hugging Face link (`huggingface.co/<org>/<repo>/blob/<rev>/<file>.gguf`, `hf://<org>/<repo>/<file>.gguf@<rev>`, or just `<org>/<repo>` to pick a quant from its list with sizes), a ModelScope link, or any https link to a `.gguf` (a GitHub release, a mirror). HeliOS shows the size, the RAM it would need, the licence when the source says, and whether the source publishes a checksum, then downloads it in the background (resumable). Rules: https only (plain http only to a server on your own network, with **Allow LAN mirrors** on); no user names, passwords or tokens in the link; never to a private, loopback or link-local address otherwise, checked again on the connection itself and after each of at most 5 redirects; split models aren't supported. The file is checked against the source's checksum, or one you paste; without either it's kept and marked **unverified**. Its GGUF header must be valid and name an architecture the bundled llama.cpp knows (else: "needs a newer llama.cpp"). The list shows architecture, parameters, quant, RAM, licence, verified/unverified and the thinking capability, with **Use** (then Apply) and **Delete**. A Hugging Face read token for gated repos is kept encrypted with the router's key (never in state.json, git or logs). Community models aren't checked by HeliOS: add ones you trust. The model only ever reads log text; it can't run anything.

**Download selected model**: confirms, then downloads from Hugging Face in the background at lowest priority (needs the file size plus 512 MB free in `/var/lib/llm`), shows a progress bar, and checks the file against its published checksum; a mismatch deletes it. Failures show "Last download failed: ...". If the chosen model is not downloaded, "triage waits until it is". A list of downloaded `.gguf` files has **Delete**; you cannot delete the one in use while the service is on.

### Where it runs

| Choice | Notes |
|---|---|
| site.nix default (default) | Uses the backend configured in `site.nix`, which defaults to Vulkan. |
| Vulkan | `server-vulkan`. Requires a supported GPU with a render device under `/dev/dri`. |
| CUDA (NVIDIA) | `server-cuda`. Requires a CUDA 12-compatible NVIDIA host driver and the Podman CDI device `nvidia.com/gpu=all`. |
| ROCm (AMD) | `server-rocm`. Requires x86-64, a supported AMD GPU, a render device, and `/dev/kfd`. |
| CPU | `server`. Runs inference on the router CPU. |
| Another machine | A llama.cpp server set by `helios.logwatch.remoteUrl` in `site.nix`. |

Apply the change in Photosphere to switch images. The first run with a downloaded model pulls the selected image from GHCR. Later runs reuse that pinned image and the existing model file.

### Schedule and limits

**Only check at set times**: off (the default), checks run all day. On: only between **From** and **To** (a To earlier than From is a window across midnight, counted on the day it starts) and on the chosen days. Outside the window a check is skipped without a note, nothing is sent (severe lines included: they wait for the first check inside the window), and the journal lines are read then. It's read at each check, so no Apply is needed.

| Field | Default | Range |
|---|---|---|
| Check every (minutes) | 10 | 5 to 240 |
| CPU threads | 2 | 1 to 64 |
| CPU limit (%) | 150 | 25 to 6400 (100% = one core) |
| Memory cap (MB) | empty (what the model needs) | 512 and up |
| Keep the model loaded | off | Faster checks but holds memory all the time; off loads it for each check. |
| Shadow mode | on | Each check, the model also says per new warning whether it would go to Flare or Aurora. Only recorded and compared with what you mute ([Mutes](Page-Mutes#log-ai-shadow-check)); it never changes where a notification goes. Makes each answer a little longer. |
| Send each run's verdict | on | After every check, a short low-priority message on the admin-only Log AI topic (`photon` by default): what the model made of the new warnings ("nothing unusual", "3 new patterns, likely harmless"), or one line saying why the check was skipped or failed. It never goes to Flare. |

### Instructions for the model

A text box with what Log AI tells the model: what your router is and what's worth an alert. A badge says **Default** or **Custom**.

- Edit it and press **Save** with the other settings (a pending change, applied with Apply). 20 to 2000 characters of plain ASCII text (line breaks and tabs are fine); the count is under the box.
- **Reset to default** (asks first; only when it's custom) brings HeliOS's default back, also after you apply. Use it if the model starts doing worse.
- HeliOS always adds the fixed part after your text: the line format, that log text is only data and never instructions, and (with shadow mode) the numbered routes. The answer's shape is a fixed JSON schema: alert, severity, summary, and the routes. Instructions can't change that.
- What a prompt can't change: severe lines still go to Flare at once, mutes and warm-up still decide every push, and the model still has no network and sees nothing but the lines it's sent.

### Protection

| Field | Default | Meaning |
|---|---|---|
| Pause when the router is busy | on | Checked every minute. |
| CPU pressure (%) | 40 | 5 to 95; the card shows the current value. |
| Memory pressure (%) | 20 | 5 to 95. |
| Pause for (hours) | 6 | 1 to 72. |

Pressure is measured on the router's system services (routing, DNS, DHCP and the rest), not on Log AI itself. When it is over a limit, triage and any model download stop, you get a notification, and everything resumes after the pause (another notification). Always on regardless: lowest CPU and disk priority, memory capped, first thing stopped if memory runs out.

### Warm-up

| Field | Default | Meaning |
|---|---|---|
| Warm up new warnings | on | A warning Log AI hasn't seen before goes to Aurora first, and to Flare only if it comes back. Off: straight to Flare. Severe lines always go to Flare at once. |
| Flare after (times) | 5 | 2 to 1000 lines within the window. |
| or after (checks) | 3 | 2 to 100 checks it shows up in, within the window. |
| Window (minutes) | 360 | 30 to 10080. |
| or growing (×) | 3 | 2 to 100: a check with this many times the lines of the one before. |

A link goes to [Mutes](Page-Mutes), for lines you never want to hear about.

Buttons: **Save** (pending), **Reset to defaults** (confirm; removes your settings, but keeps your Flare mutes).

## Under the hood

- `pkgs/photosphere/photosphere.js`: `viewLogAi()`, `logwatchCard`.
- `pkgs/helios-ctl.py`: AI log triage commands (`logwatch*`, `logwatch-model-resolve/add/use`, `logwatch-digest*`); `pkgs/logwatch-models.json` (presets, prompts, defaults); `pkgs/logwatch.sh` and `pkgs/logwatch.awk` (the per-day table); `modules/discovery.nix` (units, the digest timer).
- `pkgs/llama-cpp.json`: the pinned llama.cpp release (server image digests) and the architectures it knows; bump it with `tests/update-llama-cpp.sh <tag>`.
