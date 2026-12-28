# Update and security reference

## Updating a router

Nothing updates itself: the modules do not enable automatic upgrades. You choose when.

| Setup | How |
|---|---|
| Flake (installer or template) | Photosphere: System → **Updates** (or the Overview Updates card) → Check for updates → Install update → Keep update. Or over SSH: `sudo helios-ctl update --check` to see what's new, then `sudo helios-ctl update`. On a terminal it shows the build log, then asks "Keep this update? [y/N]": `y` keeps it; anything else, or no answer before the countdown ends, goes back. Ctrl+C stops watching but not the update; then use `sudo helios-ctl apply-status` and `confirm` or `rollback`. `--no-wait` starts it and returns at once. |
| Non-flake | Update the `helios/` checkout in `/etc/nixos` (for example `git pull`), then `sudo nixos-rebuild switch`. No confirm window. |

### How an update is applied

An update goes through the same confirm-or-rollback window as Apply:

1. **Check** (`helios-ctl update --check`, or `update-check-start` to run it in the background as Photosphere does) runs `nix flake update helios` on a scratch copy of `flake.nix` and `flake.lock`, fetches the old and new HeliOS sources, lists the CHANGELOG.md entries the new one adds. Entries that only moved from Unreleased to a release are omitted. Checking leaves the site's `flake.lock` untouched. Nothing is installed. The new lock is kept in `/var/lib/helios/update.json`.
2. **Install** (`helios-ctl update [--rev <rev>]`) refuses while settings changes are pending, while an apply runs, or when `flake.lock` has uncommitted edits. With `--rev` (Photosphere passes the revision you reviewed) it also refuses if a newer check found something else. It writes the new `flake.lock` and runs `nixos-rebuild test`: the new HeliOS runs, but the boot entry still starts the old one.
3. If the build fails before activation, HeliOS restores the old `flake.lock` and keeps the previous system running. If activation reports an error after the update starts running, HeliOS still starts the confirmation timer.
4. Otherwise the 120 second timer starts. **Keep update** (`helios-ctl confirm`) runs `nixos-rebuild boot` to make it the boot default and commits `flake.lock` ("Update HeliOS aaaaaaa → bbbbbbb"). If that boot step fails, the update keeps running and the timer keeps counting: confirm again or roll back.
5. **Revert now**, or no confirmation in time, switches back to the boot default (`/nix/var/nix/profiles/system/bin/switch-to-configuration test`) and restores `flake.lock` from git. A restart before confirming boots the old HeliOS; confirm then refuses, and Revert now tidies up `flake.lock`.

`nix flake update helios` followed by `nixos-rebuild switch` still works, but that path has no confirm window: a broken update becomes the boot default at once, and only the boot menu or `nixos-rebuild switch --rollback` gets you back.

### NixOS packages in an update

Most security fixes come from nixpkgs, not from HeliOS itself. When the check finds that the newest HeliOS was tested with newer nixpkgs than yours, on the same NixOS release, the update moves `nixpkgs` in `flake.lock` to that revision too. It never moves it back, and it leaves `nixpkgs` alone when `flake.nix` doesn't name it as the template does (`github:NixOS/nixpkgs/nixos-YY.MM`, followed by `helios`).

### How a NixOS release upgrade works

`pkgs/nixos-release.json` names the release HeliOS is built on, the releases it still supports, and when each stops getting fixes. When the newest HeliOS is built on a newer release than the router's, the check offers a release upgrade. Over SSH:

| Step | Command | What happens |
|---|---|---|
| Check | `sudo helios-ctl update --check` | As for an update. |
| Build | `sudo helios-ctl release-upgrade --to 26.11 --accept-risks --on-site` | Builds a copy of `/etc/nixos` that has the new release and the newest HeliOS. The real files don't change. Needs systemd-boot and 8 GB free. |
| Restart | `sudo helios-ctl release-restart` | Copies AdGuard's settings to `/var/lib/helios/release-adguard`, adds the new system to the boot menu, chooses it for the next start only (`bootctl set-oneshot`) and restarts. It stops if the old system isn't still the default. |
| Decide | `sudo helios-ctl confirm` or `sudo helios-ctl rollback` | `confirm` makes the new system the boot default and commits `flake.nix` and `flake.lock`. `rollback` restarts into the old one. |

The router restarts instead of switching live because some parts, such as the D-Bus daemon, can't be replaced under a running system. There is no countdown: the new release runs until you decide, but any restart before that goes back.

When the old release starts again, `helios-release.service` puts AdGuard's settings back before AdGuard starts. A newer AdGuard converts its settings to a format an older one refuses to read, which would leave the router without DNS. Other services' data isn't restored. After you keep a release, the older entries in the boot menu may have no DNS for the same reason; the copy in `/var/lib/helios/release-adguard` is from just before the upgrade.

With a customised `nixpkgs` input, or another boot loader, change the release in `flake.nix` by hand, run `sudo nix flake update nixpkgs helios` in `/etc/nixos`, then `sudo nixos-rebuild boot`, commit both files and restart. Back up `/var/lib/helios-adguard` first.

Notes:

* If you once ran `nix flake update helios` by hand, `flake.lock` has uncommitted changes and the check refuses until you commit them (when the router already runs them) or throw them away; the error gives both commands.
* The input must be called `helios` in `flake.lock` (the installer and the template do this). Otherwise the card says the router is updated by hand.
* The check needs the internet and can take a few minutes the first time. What Nix is doing goes to `/var/lib/helios/update-check.log` (shown live in the card; `helios-ctl update --check` over SSH prints it as it goes), and `helios-ctl update-status` reports the check's state.
* Changes made in Photosphere are applied with confirm-or-rollback; see [How It Works](How-It-Works).
* The router's nixpkgs follows a NixOS release such as `nixos-26.11` through your own `flake.lock` (the template sets `helios.inputs.nixpkgs.follows = "nixpkgs"`).
* Most updates take effect at once. A new kernel needs a reboot: `helios-reboot-check` runs daily and notifies once, [Overview](Page-Overview) shows a banner, and the optional reboot window on the [Updates](Page-Updates) page reboots at a time you choose, only if needed, never during an apply.
* A weekly vulnerability scan (`vulnix`, against the NVD) covers every package installed in the running system (its runtime closure, not the tools used to build it), leaving out CVEs NixOS has already patched and a short list of false matches checked by hand (`pkgs/vulnix-whitelist.toml`); new findings are sent as a notification and listed in the Security scan card on the [Hardware](Page-Hardware) page. Installing a HeliOS update clears the ones NixOS has fixed, once HeliOS has been tested with those packages.

## How the repository is kept current

### Weekly flake.lock pull request

`.github/workflows/update-flake-lock.yml` runs Mondays at 06:17 UTC (and on demand). It runs Determinate Systems' update-flake-lock action and opens a pull request titled "flake.lock: update nixpkgs (and the nixpkgs-unstable pin)" with the `dependencies` label. The unstable pin only supplies packages stable can't yet give with every security fix (Authelia); which version a router runs is decided by `autheliaSecure` in `modules/gate.nix`, not by the pin moving. CI must pass before it is merged; routers then pick it up on their next `nix flake update helios`.

PRs opened with the default `GITHUB_TOKEN` do not trigger CI. The workflow therefore uses a repository secret `FLAKE_UPDATE_TOKEN` when it exists (a fine-grained token for this repository only, with contents and pull-requests write) and falls back to the default token.

### Dependabot

`.github/dependabot.yml` checks GitHub Actions, test dependencies and the ClusterFuzzLite image weekly with a seven-day cooldown. GitHub Actions updates are grouped. Nix inputs are not covered by Dependabot; the workflow above handles them. All actions are pinned to full commit SHAs.

## CI jobs

`.github/workflows/ci.yml` runs on pushes to `main`, on pull requests and on demand, with read-only token permissions. A new push cancels the previous run of the same ref.

| Job | What it does |
|---|---|
| `nix flake check` | Builds the example system (the site template with placeholders) and the installer system. |
| VM tests | Exercise routing, sign-in, offline installation and the remote access kill switch. |
| Firewall in namespaces | Tests the generated firewall rules against real traffic. |
| `helios-ctl tests and lint` | Runs the Python 3.13 backend tests, connection tracking and remote access namespace tests, and ShellCheck. |
| `Photosphere in Firefox, WebKit, Chromium` | Starts the demo (`tests/demo.sh`) and runs `tests/browsers.cjs` with Playwright on phone and desktop sizes; uploads screenshots if it fails. |
| `installer ISO` | Not on pull requests; after `nix flake check`, builds the installer ISO and uploads it as the `helios-installer-iso` artifact for 14 days. |

Other scans:

| Workflow | Triggers | What it does |
|---|---|---|
| CodeQL | push to `main`, pull requests, Wednesdays 04:41 UTC | Analyses Python, JavaScript/TypeScript and Actions with the `security-extended` queries. |
| Scorecard | push to `main`, Saturdays 05:23 UTC | OpenSSF Scorecard (branch protection, pinned actions, token permissions and more); results are published and uploaded to code scanning. |

## The pull request guard

`.github/workflows/pr-guard.yml` runs on every pull request with a read-only token, no secrets, and the `pull_request` trigger (never `pull_request_target`). Three jobs:

| Job | Checks |
|---|---|
| supply-chain checks | Runs `.github/scripts/pr-guard.py` on the diff. The script comes from the base branch, so a pull request cannot weaken the check that reviews it. It reads the git diff only and never runs the PR's code. |
| dependency-review | GitHub's dependency review; fails on moderate severity or higher. |
| workflow security | zizmor (medium severity and up) and actionlint on the workflows. |

The guard reports in the job summary and fails only on findings it considers to have almost no honest use here.

### What blocks (the check fails)

* bidirectional control characters (Trojan Source) or invisible and zero-width characters in an added line;
* a download piped into a shell (output of curl or wget fed straight into a shell, including process substitution);
* a base64-looking blob of 200 or more characters (not in `.lock` files), a run of 12 or more `\x` escapes, a decode-then-execute call (`eval` or `exec` of base64, zlib, hex and similar), creating functions from strings, or `document.write` calls;
* a very long line (over 300 characters) with almost no spaces, outside `.lock`, `.md`, `.svg` and `.json` files;
* an added symlink; a binary file (PNG, JPEG and WebP images directly in `docs/`, `branding/` or `pkgs/photosphere/` are allowed and listed for review); binary content in a text file; deleting the guard script;
* a flake input in `flake.nix` from outside `github:NixOS/`, `https://github.com/NixOS/` and `cache`, `channels` or `releases` on `nixos.org`.

### What is listed for human review (the check passes)

* changes to sensitive paths: `.github/`, `flake.nix`, `flake.lock`, `pkgs/*.json` catalogs, `installer/`, `modules/airlock.nix`, `modules/heliopause.nix`, `modules/recovery.nix`, `CODEOWNERS`, `SECURITY.md`; and changes to the guard itself;
* a file made executable, or an unusual file type;
* new downloads in Nix (fetchers, `buildGoModule`, `buildNpmPackage` and similar), added content hashes;
* process or network use in Python (`subprocess`, `os.system`, `urllib`, `requests`, `socket`), network or dynamic import in JavaScript (`fetch(`, `XMLHttpRequest`, `WebSocket`, `import(`);
* any new URL outside the trusted sources;
* weakened Nix safety (`allowUnfree`, `allowInsecure`, `--impure`, `sandbox = false` and similar);
* privileged CI (`pull_request_target`, `workflow_run`, `secrets.`, `contents: write`, `id-token: write`) and actions not pinned to a commit;
* very long lines (over 1000 characters), image changes, and any added `flake.lock` owner, repo or URL line.

A pull request that adds links to documentation will therefore list them under review; that is normal.

## Recommended GitHub settings

These are settings in the repository's GitHub configuration, not files in it. The first group is what the workflows and `SECURITY.md` rely on; the second is general hardening.

| Setting | Why |
|---|---|
| Private vulnerability reporting: on | `SECURITY.md` tells reporters to use Security, Report a vulnerability. |
| Dependency graph and Dependabot alerts: on | The dependency review job needs the dependency graph. |
| Code scanning: on | CodeQL and Scorecard upload results to it. |
| Actions: allow GitHub Actions to create pull requests | Needed by the weekly flake.lock workflow. |
| Secret `FLAKE_UPDATE_TOKEN` | Makes the flake.lock pull request run CI (see above). |
| Branch protection on `main`: require a pull request, with the CI and PR guard jobs as required status checks | Makes "CI must pass before merge" true. Do not require the ISO job; it never runs on pull requests. |
| Require review from code owners | `CODEOWNERS` assigns the maintainers team to every path; the rule only binds when this is on. |
| Block force pushes and deletion of `main` | Scorecard checks branch protection. |
| Workflow permissions default to read-only; require approval for workflows from first-time contributors | The workflows already request minimal permissions; this is the account-level backstop. |
| Pages from the `gh-pages` branch | Serves the demo (see [Development](Development)). |

## Reporting a vulnerability

Report it privately through GitHub: on the repository, open Security, then Report a vulnerability. Please do not open a public issue for a security problem.

## Hardening built into a router

* SSH: keys only, no root login, 3 attempts, never exposed on the WAN; password login exists only on the rescue port address.
* Optional passkey sign-in (Photosphere → System → Account & sign-in, `gate` service): an Authelia gate in front of Cockpit. Passkeys are the preferred second factor (a key with a PIN gets past the gate alone, so the password is typed once); password + code is the fallback; the rescue port skips the gate. An own domain (`helios.gate.domain`) gives the sign-in page a Let's Encrypt certificate through a DNS record; the provider's API token (Cloudflare or deSEC) is typed into Photosphere and stored root-only on the router, never in git, backups or logs. HeliOS takes Authelia from stable nixpkgs unless stable lacks a security fix: then from the flake's pinned `nixpkgs-unstable` input (`autheliaSecure` in `modules/gate.nix` names the oldest release with every advisory fixed; raise it when a new one comes out).
* Cockpit sign-in can require a one-time code from an authenticator app (Photosphere → System → Account & sign-in), with one-use recovery codes. The password is checked first, so wrong passwords don't use up the code's rate limit (3 tries per 30 seconds). Turning it off, moving it to a new phone or changing the password needs the current code or password, not just a signed-in session. SSH, `sudo` and the console are not affected, so a lost phone cannot lock you out; the rescue port's password SSH skips the code too (it needs physical access).
* The router's admin ports (SSH, Cockpit, AdGuard) are reachable only from admin networks, Tailscale and the rescue port. Probes from other networks are dropped and notified.
* Notifications are deny-all; the router publishes with a write-only token, phones log in with a read-only account. Both are generated on first boot and never enter the Nix store.
* Kernel hardening sysctls (rp_filter, no redirects, no source routing, SYN cookies, restricted dmesg and kernel pointers).
* Driver services run sandboxed (dynamic user, read-only system, no capabilities, no network for detection).
* Remote access secrets live under `/var/lib/heliosphere/`, outside git; the OpenVPN CA key is not visible to the container.
* Confirmed settings are recorded in Git and use a NixOS system generation. Immediate actions such as account and secret changes have their own storage and recovery steps.
