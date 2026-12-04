# Installation

There are two routes: the installer ISO, which wipes a disk and sets everything up, or adding HeliOS to a NixOS machine you already have. Both end with the same layout: `/etc/nixos` as a git repository holding `site.nix` and `state.json`.

Keep that repository private. It will hold your MAC addresses, names and keys.

## Before you start

* A small x86-64 box with one NIC for the switch trunk. A second NIC is optional and becomes the rescue port.
* A managed switch that supports VLANs, and VLAN-aware access points if you use Wi-Fi. HeliOS does not configure them.
* A modem or ONT. It sits in its own VLAN (default 10) on the switch.
* Internet during the install is optional: the installer image carries everything for a standard install.
* Optional: a Tailscale account (or Headscale server), a tagged auth key.

## Route 1: the installer ISO

There is one image, a few GB: build it with `nix build --impure .#installer-iso` in a
checkout of the repository, or download it from a CI run on `main` (artifact
`helios-installer-iso`, kept 14 days; pull request runs don't build it).

It carries complete HeliOS systems for the installer's choices, the tools to adapt
them to your answers, and the exact HeliOS and nixpkgs sources it was built from, so
it installs with no network. A router usually has no internet until it's installed.

If it does find internet (a cable with DHCP on any port), the installer first asks
**Download updates during the install?** (default yes):

* **yes**: `flake.lock` is moved to the newest HeliOS and NixOS (`nix flake update`)
  and whatever changed since the image was made is downloaded. If fetching the update
  fails, it falls back to the image's versions.
* **no**: it installs the versions on the image, downloading only what isn't on it.

Log AI and Passkey sign-in need a download, so without internet the installer
doesn't offer them; turn them on later in Photosphere (System → Services).

Write the image to a USB stick and boot the router from it. The boot menu has two
entries:

| Entry | What it does |
|---|---|
| **Install HeliOS** (default) | Starts the install wizard on the console. Leaving it (Ctrl+C) drops to a shell; `sudo helios-install` starts it again. |
| **Recovery shell** | A root shell for repairing an installed router; see [Recovery shell](#recovery-shell). |

Below them are NixOS's usual extras: **Options** (no kernel mode setting, serial
console, copy to RAM), firmware setup and shutdown.

The installer asks, in order:

| Step | Question | Default |
|---|---|---|
| Disk | Which disk (shown with size, model, transport) | none |
| Filesystem | `ext4` or `btrfs` (btrfs gets subvolumes `@`, `@home`, `@nix`, `@log`, zstd compression) | `ext4` |
| Swap | Swap partition size in GiB | `0` |
| Name | Router host name (lowercase letters, digits, dashes) | `helios` |
| Domain | Local DNS domain | `home.arpa` |
| Admin | Admin login name (not `root`) | `admin` |
| SSH key | One public key line, or empty | empty |
| Trunk | The port cabled to the switch trunk, chosen from a list with MAC addresses | none |
| WAN VLAN | Switch VLAN the modem's port is in | `10` |
| Software | Tailscale (and an optional Headscale URL, which must start with `https://`), Notifications, Print server, Remote access, Log AI, Passkey sign-in | Tailscale, Notifications and Passkey sign-in yes, others no |

It then prints a summary. Nothing is written until you type the disk's name to confirm. After that it:

1. wipes the disk and creates an EFI partition (1 GiB), optional swap, and the root filesystem, mounted under `/mnt`;
2. runs `nixos-generate-config`, then installs `flake.nix`, `site.nix`, `state.json` and `tailnet-policy.hujson` from `templates/` into `/mnt/etc/nixos`, filling in your answers;
3. makes `/etc/nixos` a git repository with a first commit;
4. runs `nixos-install` from that flake (no root password is set);
5. asks you to set the admin user's password, used for `sudo` and for logging in to Cockpit;
6. offers to reboot (remove the stick first).

The installed router follows `github:helios-router/helios` for updates. Unless you chose to download updates, its `flake.lock` starts pinned to the exact HeliOS and nixpkgs versions on the image, and those sources are copied onto the router, so it can rebuild before it ever goes online; `nix flake update` moves it to the latest. The boot loader is systemd-boot.

The installer ends by recommending a second factor, and says which: **passkeys are HeliOS's preferred second factor** (any passkey: built into a phone or computer, a password manager like Bitwarden, or a hardware key). Set it up after the first sign-in under Photosphere → System → Account & sign-in (step by step in [Passkey Sign-In](Passkey-Sign-In)); a code from an authenticator app is the fallback.

### Recovery shell

Boot the installer stick and pick **Recovery shell** to get a root shell (no wizard). From there:

| Command | What it does |
|---|---|
| `helios-mount` | Finds the installed system by its partition labels (`nixos`, `ESP`, `swap`) and mounts it at `/mnt`, btrfs subvolumes included |
| `nixos-enter --root /mnt` | A root shell inside the installed system |
| `passwd <admin>` (inside) | Reset the admin password |
| `rm /var/lib/helios/totp/<admin>` (inside) | Turn off the code Cockpit asks for |
| `helios-ctl gate-off` (inside) | Stop requiring passkey sign-in (the gate) |
| `nix-env -p /nix/var/nix/profiles/system --rollback && /nix/var/nix/profiles/system/bin/switch-to-configuration boot` (inside) | Make the previous generation the default boot entry |

The systemd-boot menu on the router also lists earlier generations, which is usually the quicker way back from a bad update.

## Route 2: an existing NixOS machine

### With a flake

In `/etc/nixos`:

```
nix flake init -t github:helios-router/helios
```

This writes `flake.nix`, `site.nix`, `state.json`, `configuration.nix`, the tailnet policy and the Caddyfile. Then:

1. Edit `site.nix` and fill in every `CHANGE-ME`: `helios.admin.user`, `helios.interfaces.trunkMac`. Find the MAC with `ip link`.
2. Keep the configuration name in `flake.nix` (`nixosConfigurations.helios` by default) equal to `helios.hostName`. Photosphere runs a plain `nixos-rebuild switch`, which picks the configuration by host name.
3. Make sure a `hardware-configuration.nix` exists in `/etc/nixos` (the template imports it).
4. Put the directory under git: `git init && git add -A && git commit -m "HeliOS site"`. Flakes only see tracked files.
5. `sudo nixos-rebuild switch`.

### Without a flake

```
cd /etc/nixos
git clone https://github.com/helios-router/helios
cp helios/templates/{configuration.nix,site.nix,state.json} .
$EDITOR site.nix          # fill in every CHANGE-ME
git init && git add -A && git commit -m "HeliOS site"
sudo nixos-rebuild switch
```

`templates/configuration.nix` imports `./hardware-configuration.nix`, `./helios/modules` and `./site.nix`, enables systemd-boot and sets `system.stateVersion = "25.11"`. Check these against your machine. `helios/` is its own git checkout; Photosphere commits only `state.json` and `backups/` in `/etc/nixos`.

## Set up the switch and access points

The router carries every network as a tagged VLAN on one cable. Your switch must match.

| Where | Setting |
|---|---|
| Modem's port | Untagged in the WAN VLAN (`helios.interfaces.wanVlan`, default 10). |
| Router's trunk port | Tagged with every network's VLAN id (defaults: 20, 30, 40, 50, 99) and with the WAN VLAN. |
| Access points' ports | Tagged with the VLANs their SSIDs use. Map each SSID to a network, or give one SSID a password per network (see [Wi-Fi Passwords and VLANs](Wi-Fi-Passwords-and-VLANs)). |
| Other ports | Untagged (access) in the VLAN of the network that device belongs on. |

Use [Page-Hardware](Page-Hardware) to describe your switch and access points; HeliOS writes a per-device checklist you follow in the device's own web page. The VLAN ids must match the ones on the [Networks](Page-Networks) page.

Optional extras:

* **Rescue port.** Set `helios.interfaces.rescueMac` to a spare NIC. It gets `192.168.255.1/24` (change with `rescueAddress`), and is the only place SSH password login is allowed. Plug in a laptop at `192.168.255.2` if the trunk or switch ever fails.
* **Extra router ports.** If the router has more NICs or a switch chip, map them on the Hardware page as access ports, trunks or the WAN port. The trunk NIC and ports join a VLAN-aware bridge, `lan0`.

## First boot

1. **AdGuard Home.** The default instance starts automatically on port 3000. Its login is in the root-only file `/var/lib/helios/adguard-default.json`. In **Networks → DNS tiers**, create a tier using its own AdGuard container or a public DNS provider, assign it to a network, then apply. The Family, Kids, and Strict presets start dedicated instances when assigned. See [Filtering](Page-Filtering).
2. **Tailscale.** First the policy, then the key. The router treats Tailscale like an admin network, and a new tailnet's default policy lets every device in. In the admin console, open **Access controls → JSON editor** and apply `templates/tailnet-policy.hujson` (also in `/etc/nixos`). Its header walks through it: replace a fresh tailnet's default policy, or merge into an existing one; replace the example emails; and save. Its built-in tests refuse a policy that would let non-admins reach the router. Then make a tagged auth key and paste it into the Tailscale card on Photosphere's Overview (or put it in `/var/lib/tailscale/authkey` yourself). The router advertises `tag:helios`, the Remote access container `tag:heliosphere`.
3. **Photosphere.** From a device on an admin network (Trusted or Mgmt by default), open `https://<host>.<domain>:9090` or `https://<admin gateway>:9090`. Log in as your admin user. The HeliOS Overview opens by default. HeliOS pages do not need Cockpit's "Administrative access" switch while you are signed in. Sign-ins end after 15 minutes idle or 60 minutes in total. See [Header and navigation](Page-Header-and-Navigation).
4. **Name your devices** on the [Devices](Page-Devices) page. Unnamed devices on Trusted, Family and Mgmt are limited to filtered internet once at least one device on an admin network is named.
5. **Notifications.** Open [Notifications](Page-Notifications) and follow "Subscribe on your phone" in the ntfy app.
6. Optional: set QoS speeds ([Internet & QoS](Page-QoS)), review [Firewall](Page-Firewall) and [UPnP](Page-UPnP).

If you use the `funnel` or `proxy` exposure for notifications, or Remote access, see [Configuration](Configuration) for the options and the tailnet policy template for the matching rules.

On an existing installation, remove any explicit native `services.adguardhome.enable` or `services.printing.enable` settings from your site configuration before upgrading. HeliOS starts those daemons through Podman.

## Headscale

To use your own control server instead of Tailscale's, set in `site.nix`:

```
helios.tailscale.loginServer = "https://headscale.example.com";
```

* The value must start with `https://`. It applies to the router and to the Remote access container.
* `helios.solarWind.exposure = "funnel"` needs Tailscale's own servers, so the build fails with a Headscale server; use `local` or `proxy`.
* The installer asks for this URL when you enable Tailscale.
* `templates/tailnet-policy.hujson` is written for Tailscale's policy format. Check which of its parts your server supports, and keep the tags `helios.tailscale.tag` and `helios.heliosphere.tag` allowed for your auth keys.

## What to check afterwards

* [Overview](Page-Overview): internet online, services all running.
* Reach the router by SSH from an admin network and by the rescue port if you set one.
* Run an apply once ([How It Works](How-It-Works)) and confirm it, so you know the confirm-or-rollback flow before you need it.
* Back up the `/etc/nixos` repository somewhere private. The nightly backup pushes to a git remote if one is configured there.
