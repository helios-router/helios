# Log AI

**System > Log AI** (always shown), next to [Mutes](Page-Mutes): settings for AI log triage. While the service is off, the page offers **Turn on**.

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
- `pkgs/helios-ctl.py:1244-1510`: AI log triage commands; `pkgs/logwatch-models.json` (presets, defaults); `pkgs/logwatch.sh`; `modules/discovery.nix`.
