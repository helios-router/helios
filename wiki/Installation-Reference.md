# Installation reference

Use the [Installation guide](Installation) for a new router with the USB installer and the default network layout. This reference covers building the installer, integrating HeliOS into an existing NixOS system, and repairing an installation.

## Installer image and disk layout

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
| Name | Router host name (1–31 lowercase letters, digits or dashes, starting with a letter) | `helios` |
| Domain | Local DNS domain | `home.arpa` |
| Admin | Admin login name (same format as the router name, excluding `root`) | `admin` |
| SSH key | One public key line, or empty | empty |
| Trunk | The port cabled to the switch trunk, chosen from a list with MAC addresses | none |
| WAN VLAN | Switch VLAN the modem's port is in | `10` |
| Software | Tailscale (with a second confirmation and an optional `https://` Headscale URL), Notifications, Print server, Remote access, Log AI and Passkey sign-in | Tailscale and Notifications yes. Passkey sign-in yes when offered online. Print server, Remote access and Log AI no. |

It then prints a summary. Nothing is written until you type the disk's name to confirm. After that it:

1. wipes the disk and creates an EFI partition (1 GiB), optional swap, and the root filesystem, mounted under `/mnt`;
2. runs `nixos-generate-config`, then installs `flake.nix`, `site.nix`, `state.json` and `tailnet-policy.hujson` from `templates/` into `/mnt/etc/nixos`, filling in your answers;
3. makes `/etc/nixos` a git repository with a first commit;
4. runs `nixos-install` from that flake (no root password is set);
5. asks you to set the admin user's password, used for `sudo` and for logging in to Cockpit;
6. offers to reboot (remove the stick first).

The installed router follows `github:helios-router/helios` for updates. When installation uses the image's versions, including after an update download fails, its `flake.lock` starts pinned to the image's HeliOS and nixpkgs sources. The installer copies those sources onto the router so it can rebuild offline. The boot loader is systemd-boot.

The installer ends by recommending a second factor, and says which: **passkeys are HeliOS's preferred second factor** (any passkey: built into a phone or computer, a password manager like Bitwarden, or a hardware key). Set it up after the first sign-in under Photosphere → System → Account & sign-in (step by step in [Passkey Sign-In](Passkey-Sign-In)); a code from an authenticator app is the fallback.

## Recovery shell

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

## Add HeliOS to an existing NixOS machine

Back up your current configuration and plan for console access before changing networking. Merge the HeliOS imports and settings into your existing configuration. Keep the boot loader and `system.stateVersion` from your existing installation, and review settings that already manage the router's network ports. Keep the configuration repository private.

### With a flake

In an empty staging directory outside `/etc/nixos`, run:

```
nix --extra-experimental-features 'nix-command flakes' flake init -t github:helios-router/helios
```

This writes the HeliOS templates for both installation methods. For a flake setup, use `flake.nix`, `site.nix` and `state.json` from the template. Keep your existing `configuration.nix` and include it in the flake's module list if it holds your machine's settings. The template's `configuration.nix` is for the non-flake method.

1. Edit `site.nix` and fill in every `CHANGE-ME`: `helios.admin.user`, `helios.interfaces.trunkMac`. Find the MAC with `ip link`.
2. Keep the configuration name in `flake.nix` (`nixosConfigurations.helios` by default) equal to `helios.hostName`. Photosphere runs a plain `nixos-rebuild switch`, which picks the configuration by host name.
3. Make sure a `hardware-configuration.nix` exists in `/etc/nixos` (the template imports it).
4. In `/etc/nixos`, initialize a Git repository if needed. Stage the configuration and hardware files your flake imports, together with `flake.nix`, `site.nix` and `state.json`, and commit them. Nix needs these files tracked.
5. Enable the `nix-command` and `flakes` experimental features on the running system if it does not already use flakes. Run `sudo nixos-rebuild switch --flake /etc/nixos#helios`, substituting your configuration name. Commit `flake.lock` after a successful rebuild so Photosphere can check for updates.

### Without a flake

```
cd /etc/nixos
git clone https://github.com/helios-router/helios
```

Use `helios/templates/configuration.nix` as a reference to import `./helios/modules` and `./site.nix` from your existing `configuration.nix`. Copy `site.nix` and `state.json` from the templates if those names are free, or merge their contents with your existing files. Fill in every `CHANGE-ME` in `site.nix`. Initialize Git in `/etc/nixos` if needed, stage and commit your site files, and run `sudo nixos-rebuild switch`. Keep the nested `helios/` checkout outside the site repository's tracked files.

On an existing HeliOS installation, remove any explicit `services.adguardhome.enable` or `services.printing.enable` settings before upgrading to a version that runs those services in Podman.

## Extra router ports and rescue access

* Reserve a spare Ethernet port by setting `helios.interfaces.rescueMac` to its MAC address. The router uses `192.168.255.1/24` by default, configurable with `helios.interfaces.rescueAddress`. Connect a laptop with a static address of `192.168.255.2/24` to reach it. SSH password login is allowed on this port.
* Use [Hardware](Page-Hardware) to map other router ports as access ports, trunks or the internet port. The trunk interface and mapped ports join the VLAN-aware bridge `lan0`.

## Headscale

To use your own control server instead of Tailscale's, set in `site.nix`:

```
helios.tailscale.loginServer = "https://headscale.example.com";
```

* The value must start with `https://`. It applies to the router and to the Remote access container.
* `helios.solarWind.exposure = "funnel"` needs Tailscale's own servers, so the build fails with a Headscale server; use `local` or `proxy`.
* The installer asks for this URL when you enable Tailscale.
* `templates/tailnet-policy.hujson` is written for Tailscale's policy format. Check which of its parts your server supports, and keep the tags `helios.tailscale.tag` and `helios.heliosphere.tag` allowed for your auth keys.
