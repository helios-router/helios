# Asuswrt / Asuswrt-Merlin access point driver — design (draft)

Status: draft, nothing implemented. Builds on [drivers.md](drivers.md).
Items marked **(verify)** come from user reports or from reading one device,
not from Asus or Merlin documentation, and must be checked on hardware
before the driver relies on them.

## Goal

Let HeliOS configure an ASUS router that runs as an access point (AP mode),
instead of printing the manual checklist: SSIDs and their networks, Wi-Fi
passwords, hidden SSIDs, and which AP ports belong to which HeliOS network.
The person keeps full manual control of the AP (its web page and their own
SSH login); HeliOS only changes the settings it lists in its preview.

Out of scope: router mode, AiMesh, the AP's QoS/firewall add-ons, and
firmware updates.

## What each firmware can do

| | Merlin 3004.388 | Merlin 3006.102 | Stock 3.0.0.4.388 | Stock 3.0.0.6.102 |
|---|---|---|---|---|
| SSH with keys (`sshd_authkeys`) | yes | yes (verify) | yes (verify) | yes (verify) |
| SSID names, passwords, guest slots, hidden | yes | yes | yes | yes |
| User scripts (`/jffs/scripts`) | yes | yes | no | no |
| One network per AP port group (separate bridges) | yes, by script | yes, by script | no → checklist | no → checklist |
| Tagged VLANs on the uplink | yes, by script (verify) | Guest Network Pro or script | no → checklist | Guest Network Pro, on models that have it (verify AP mode) |

Sources: Merlin [User scripts](https://github.com/RMerl/asuswrt-merlin.ng/wiki/User-scripts)
wiki; Asus FAQ [1053601](https://www.asus.com/support/faq/1053601/) (Guest
Network Pro needs 3.0.0.6.102 and a listed model; the original RT-AX88U is
not listed); a community gist for VLAN-per-SSID on Merlin in AP mode
([gist](https://gist.github.com/6120988090b9696c420385e7e42c64c4)); and a
read-only survey of one RT-AX88U on Merlin 3004.388.13.

Phase 1 of this driver covers Merlin 3004.388 and stock 3.0.0.4.388.
Guest Network Pro (stock and Merlin 3006) is phase 2, once someone with such
a model can run the discovery commands.

Link aggregation is not used: Asus FAQ
[1016088](https://www.asus.com/us/support/faq/1016088/) says that in AP mode
it is set up on the main router, and it supports one pair only.

## RT-AX88U layout (one device, Merlin 3004.388)

| Interface | What it is |
|---|---|
| `eth0` | WAN port (an ordinary bridge port in AP mode) |
| `eth1`–`eth4` | LAN 4–1, one interface each (order: verify; WAN aggregation pairs WAN + LAN 4 with `eth0 eth1`) |
| `eth5` | LAN 5–8 together, behind a second switch chip: one interface for four ports |
| `eth6`, `eth7` | 2.4 GHz and 5 GHz radios (`wl_ifnames`) |
| `wl0.1`–`wl0.3`, `wl1.1`–`wl1.3` | guest SSID slots (exist only while enabled) |
| `br0` | the one bridge in AP mode; holds the AP's own address |

The driver never hardcodes this table: it reads `wl_ifnames`, `lan_ifnames`,
`brctl show` and carrier state, and keeps per-model hints (like "`eth5` is a
port group of four") in `pkgs/drivers.json`.

## Device entry (state.json)

```json
{ "id": "living-ap", "kind": "ap", "driver": "asuswrt", "label": "Living room AP",
  "ssh": { "host": "10.30.0.2", "port": 22, "user": "admin" },
  "hostKey": "SHA256:…",
  "uplink": { "mode": "ports" },
  "ports": [
    { "port": "wan",  "network": "family", "uplink": true },
    { "port": "lan1-4", "network": "family" },
    { "port": "lan5-8", "network": "iot", "uplink": true } ],
  "ssids": [
    { "slot": "main", "ssid": "Home", "network": "family" },
    { "slot": "wl0.1", "ssid": "Things", "network": "iot", "hidden": true } ],
  "manage": "managed" }
```

(Values above are examples.)

- `ssh.host` is the AP's management address. HeliOS hands it out as a fixed
  DHCP lease; the driver doesn't set a static address on the AP.
- `hostKey` is the pinned host key fingerprint (see Security).
- `uplink.mode`:
  - `ports` (recommended): one cable per network, each to an access port on
    the switch. No tagging on the AP, so the Broadcom hardware switching
    keeps working.
  - `tagged`: one cable, networks tagged on it (`eth0.VID`). Needs
    `ethswctl -c hw-switching -o disable` in community reports **(verify)**,
    which costs wired throughput. Offered, not recommended.
- `ports[].port` names an AP port or port group the driver detected.
  `uplink: true` marks the port cabled to the switch for that network.
  Exactly one port group must hold the AP's own address (`br0`); the
  validator refuses a plan that would move it.
- `ssids[].slot`: `main` (both bands; Smart Connect as the AP has it) or a
  guest slot `wlB.N`. `hidden` is new for every driver; the manual checklist
  prints "hide the SSID".
- Wi-Fi passwords are **not** in `state.json` (it's in git). They live in the
  helper's encrypted store (below). The default is "keep the AP's current
  password".
- `manage`: `managed` | `paused` (HeliOS stops pushing, prints the
  checklist) | `released` (also removes HeliOS's hooks from the AP).

## Security

### Keys and the helper

- **`helios-apkey`**: a small helper service, the only thing that ever holds
  the SSH private key or a Wi-Fi password in clear.
  - Runs as its own system user (`DynamicUser=` with a fixed `StateDirectory=`),
    `ProtectSystem=strict`, no capabilities, `IPAddressDeny=any` plus
    `IPAddressAllow=` the configured APs only, no internet.
  - Its key is a systemd credential: `LoadCredentialEncrypted=` from
    `/var/lib/helios/drivers/ssh/key.cred`, encrypted with
    `--with-key=host+tpm2` when the router has a TPM, else `host`.
  - It listens on a Unix socket (`/run/helios-apkey.sock`, group
    `helios-ctl`). The API takes **validated plans**, never shell commands:
    `keygen`, `bootstrap`, `scan-hostkey`, `read`, `plan`, `apply`,
    `confirm`, `rollback`, `identify-port`, `release`. The helper builds the
    device commands itself from fixed templates, with every value
    shell-quoted and checked against the plan schema (SSID charset and
    length, known interface names, VLAN range).
- **Limit, stated in the UI:** root on the router can still read a
  credential or impersonate the helper. TPM binding protects disk images and
  backups; nothing protects a running router from its own root.

### Bootstrap (one time)

1. The person turns on SSH in the AP's web page (LAN only) if it is off.
2. Photosphere → Hardware → AP → **Connect**. HeliOS shows the host key
   fingerprints it sees (`ssh-keyscan`), and the person confirms against the
   AP (its web page doesn't show them; they compare with their own SSH
   client's first-connect prompt).
3. The person types the AP's admin username and password. They go straight
   to the helper over the socket, are used for one SSH login, and are never
   written anywhere.
4. The helper appends HeliOS's public key to `sshd_authkeys` (keeping the
   person's own keys), commits, and logs in again with the key to prove it
   works. Then it forgets the password.
5. Optional, separate switch: turn off password SSH (`sshd_pass=0`). Offered
   only after the person confirms their own key is in `sshd_authkeys`.

### Host-key pinning

SSH runs with `StrictHostKeyChecking=yes`, a per-device `UserKnownHostsFile`
in the helper's state, and `HostKeyAlgorithms` pinned to the confirmed key's
type. A mismatch stops all work on that AP, raises a flare notification,
and Photosphere shows **Host key changed** with the old and new
fingerprints. Re-pinning needs the same confirm as bootstrap. Expected
causes (factory reset, some firmware flashes) are listed next to the
warning.

### Who can reach the AP's SSH

- A Heliopause rule allows SSH to the AP's address only from the router, for
  traffic the router forwards.
- Devices on the **same network** as the AP's address reach it without
  passing the router. Options, shown in the UI:
  - Merlin: a `# HeliOS` hook line in `firewall-start`/`services-start` that
    accepts port 22 only from the router's address **(verify that it runs
    in AP mode)**.
  - Put the AP's address on the Mgmt network (no internet: the AP then
    can't check for its own firmware updates).
  - Accept the risk with key-only SSH and a strong web password.

## Detection and read (read-only)

One SSH session, one script, output as `key=value` lines:

- Identity: `productid`, `firmver`, `buildno`, `extendno`; Merlin if
  `/usr/sbin/helper.sh` exists.
- Mode: `sw_mode` (3 = AP; the driver refuses anything else), `lan_proto`,
  DHCP server state (no `dnsmasq` config in AP mode).
- Scripts: `jffs2_on`, `jffs2_scripts`; existing hook files and their
  marker comments.
- Conflicts: YazFi (`/jffs/scripts/YazFi`), any other add-on that touches
  `wl*` or `br*` interfaces. While one is active, the driver leaves the
  guest slots it manages alone and says so.
- Layout: `wl_ifnames`, `lan_ifnames`, `brctl show`, `ip -br link`.
- Wi-Fi: per slot `ssid`, `bss_enabled`, `closed` **(verify key name)**,
  `auth_mode_x`, `crypto`, `lanaccess`, `ap_isolate`. Passwords are read
  only as a hash for change detection, never returned to helios-ctl.
- Capabilities: `which brctl vconfig vlanctl ethswctl`, Dropbear version
  (ed25519 support), Guest Network Pro keys (`apg*`, `sdn*`) for phase 2.

**Port identification:** "plug the cable into the AP port you want", and
the helper watches which interface gets carrier. That avoids relying on the
`eth1`–`eth4` order.

## Plan, preview and drift

- The driver owns a fixed list of settings, derived from the device entry:
  the SSID keys of the slots in `ssids`, bridge membership of the ports in
  `ports`, and its own hook lines.
- `plan` = read the AP, compute the target, return
  `[{what, key, from, to}]` plus readable lines ("Guest slot 2.4 GHz #1:
  hide SSID", "LAN 5–8 → IoT network"). Passwords show as "changed" /
  "unchanged".
- **Drift:** if an owned setting on the AP differs from what HeliOS last
  applied, the preview marks it "changed on the AP" and asks: keep the AP's
  value (HeliOS updates its state) or put HeliOS's back. HeliOS never
  overwrites a manual change silently and runs no background enforcement.
- Anything the driver can't do on the detected firmware stays in the
  device's checklist, next to the automated part.

## Apply with rollback on the AP

Asuswrt has no confirm-or-rollback, so the driver brings its own. The key
idea: nothing persistent changes until HeliOS confirms.

1. **Stage.** The helper uploads one script (stdin, no files left behind
   except in `/tmp`, which is RAM). For transaction `T`:
   - saves the current value of every owned nvram key to
     `/tmp/helios-T.restore` and the current bridge layout;
   - `nvram set` the new values (**no** `nvram commit`);
   - rebuilds bridges at runtime for `ports` mode;
   - starts a detached timer (`nohup setsid sh -c 'sleep N; …' &`): if
     `/tmp/helios-T.ok` doesn't exist after N seconds, restore the saved
     values and layout and `service restart_wireless`;
   - `service restart_wireless`.
2. **Check.** The helper reconnects (pinned key), reads back the owned
   keys and bridge layout, and checks the AP still answers on its management
   address.
3. **Confirm.** Tied to Photosphere's Apply confirm: confirming the router
   also confirms the AP. The helper writes `/tmp/helios-T.ok`, kills the
   timer, `nvram commit`s, and installs the persistent parts (hook lines,
   `/jffs/addons/helios/`).
4. **Rollback.** No confirm (the router rolls back, the browser lost
   contact, SSH fails) → the AP's timer restores on its own. A reboot during
   the trial also rolls back, because nothing was committed and no hooks
   were installed.

Open risks **(verify)**: whether the firmware commits nvram by itself during
`restart_wireless` or from the web UI while a trial runs (that would make
trial values persistent), and whether `service restart_wireless` reports
errors (users report it prints "Done" even when a value was rejected; check
syslog).

Order within one Apply: router first (new networks, firewall, DHCP), then
the AP. Switch ports are still the person's job (checklist), so the preview
lists the switch steps to do before the AP cable moves.

## Merlin: one network per port group

Generated `/jffs/addons/helios/bridges.sh` (idempotent; run at boot, after
each wireless restart, and once at confirm):

```sh
#!/bin/sh
# Generated by HeliOS. Do not edit; changes are overwritten.
# network iot: ports eth5, SSIDs wl0.1
ensure_bridge br40 eth5 wl0.1
```

- `ensure_bridge` creates the bridge if needed, moves each member out of
  `br0` and into the new bridge, and brings it up. The bridge has no
  address: the AP needs none on that network.
- To keep the firmware from putting the port back into `br0` at boot (a
  short window where two networks would be joined), the port is also
  removed from `lan_ifnames` and listed in `lan1_ifnames`/`lan1_ifname`,
  so the Wi-Fi daemon (`eapd`) knows the guest SSID's bridge **(verify
  both on HND 388 in AP mode)**. The community gist restarts `eapd` after
  changing bridges.
- Hooks, in the amtm style the add-ons already use (one line each, trailing
  marker):
  - `services-start`: `/jffs/addons/helios/bridges.sh boot & # HeliOS`
  - `service-event-end`: `[ "$1" = restart ] && [ "$2" = wireless ] && /jffs/addons/helios/bridges.sh event & # HeliOS`
  Release removes exactly these lines and the addon folder.
- The person plugs in the new uplink cable only after confirm. The preview
  says so, and the helper refuses to stage while the target port already has
  carrier and is still in `br0`.

## Stock Asuswrt

SSIDs, passwords, guest slots and hidden SSIDs over SSH as above (the
rollback timer works the same; no hooks). Port groups and VLANs stay in the
checklist. Guest Network Pro is phase 2.

## helios-ctl and Photosphere

- New commands, all thin wrappers over the helper socket:
  `ap-connect`, `ap-hostkey`, `ap-read`, `ap-plan`, plus AP steps inside
  `apply-run`/`confirm`/`rollback`. `hardware` gains per-AP
  `{reachable, firmware, capabilities, drift, lastApply}` from the last read
  (no SSH on every page load).
- Photosphere: driver choice "ASUS (Asuswrt / Merlin)" when adding an AP;
  Connect wizard (SSH check, fingerprint confirm, password once); port and
  SSID editor limited to what the AP supports; the plan preview inside the
  existing Apply dialog; host-key-changed and conflict (YazFi) banners.

## Tests

- `tests/stubs/ssh`: a fake AP. Keeps nvram in a JSON file, implements
  `nvram get/set/commit`, `service restart_wireless`, `brctl`, `ip -br
  link`, the timer (driven by the test, not by sleep), and a switchable host
  key.
- helios-ctl tests: plan/diff, drift, password masking, refusal outside AP
  mode, YazFi conflict, confirm commits, missed confirm restores, reboot
  during trial (drop uncommitted values), host-key mismatch stops work,
  bootstrap never writes the password to disk, plan values with shell
  metacharacters are quoted.
- Mock backend (`tests/mock/base1/cockpit.js`) and `tests/browsers.cjs` for
  the Connect wizard, preview and banners.
- Hardware tests on a real AP only with the owner's go-ahead.

## Packaging

[drivers.md](drivers.md) puts vendor drivers in the separate catalog flake,
after signing and the advisory feed exist. Alternative: ship this one
inside HeliOS, off by default, under the same CI scans as the built-ins.
Undecided.

## Later drivers

The helper, key handling, pinning, plan/drift and confirm flow are
vendor-neutral. Each later driver supplies detect/read/plan templates and
its own rollback:

- **OpenWrt** (SSH + UCI): `uci` changes then `apply_rollback`/confirm
  through `ubus` (OpenWrt has rollback built in); VLANs via DSA bridge VLANs.
- **MikroTik** (RouterOS API or SSH): Safe Mode gives rollback; bridge VLAN
  filtering.
- **UniFi / Omada** (controller API, not SSH): token in the helper; the
  controller pushes to APs, so rollback is "re-apply the saved controller
  config".

## Open questions

- Every **(verify)** item above, on a spare or with the owner's OK.
- Packaging (catalog vs built-in).
- Whether `hidden` belongs in the core SSID schema for every driver (yes, in
  this draft).
