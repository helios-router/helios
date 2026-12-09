# Access points and Aethon

[Aethon](https://github.com/helios-router/aethon) is a small agent that runs on an access point and lets HeliOS see what the AP is doing: its radios, Wi-Fi networks (SSIDs), connected devices, bridges and VLANs. Photosphere uses it to show each AP's survey in Hardware and to compare the Wi-Fi-to-network mapping you want with what the AP is really doing.

> **Aethon is in alpha.** It is **read-only**: HeliOS never changes settings on the access point. It is qualified on the original **ASUS RT-AX88U running Asuswrt-Merlin 388 in AP mode**. Other Merlin 388 models may work but are untested. Stock ASUS firmware, router mode and OpenWrt are not supported yet.

## What you need

- An ASUS access point running **Asuswrt-Merlin 388** in **Access Point (AP) mode**, with its **JFFS** partition in use (it is on most Merlin models; the setup command checks, and turns on *Enable JFFS custom scripts and configs* for you).
- A **fixed IPv4 address** for the AP on one of your HeliOS networks, ideally the management network. Reserve it in Devices or set it on the AP.
- **SSH** on the AP, LAN only (Administration → System → *Enable SSH*: *LAN only*), and an SSH client on your computer.
- The AP added in Photosphere: Devices → Hardware → **Add access point**, then apply.

## Set up

1. In Photosphere open **Devices → Hardware** (Hardware is shown in Advanced mode). In **Aethon & Wi-Fi authorization**, choose **Set up** next to the access point.
2. Enter the AP's IPv4 address. Keep port **9443** unless something else on the AP uses it (ASUS uses 8443 for its own web page, so don't pick that). Choose **Get command**.
3. Sign in to the AP with SSH (for example `ssh admin@10.30.0.5`), paste the command Photosphere shows, and press Enter. It:
   - works out what the AP has: its processor (64-bit ARM, 32-bit ARM with or without hardware floating point, or x86-64), `curl` or `wget`, and `sha256sum` or `openssl` (Merlin has no `sha256sum`);
   - downloads the matching build of the Aethon release HeliOS expects, and refuses to run it unless its SHA-256 matches;
   - turns on JFFS custom scripts;
   - installs Aethon in `/jffs/aethon`, creates the AP's TLS key there (it never leaves the AP) and stores only a *verifier* of HeliOS's access token;
   - starts Aethon and adds one line to `/jffs/scripts/services-start` so it starts at boot.
4. The command ends by printing a **certificate fingerprint** (64 characters). Paste it into Photosphere and choose **Finish pairing**. HeliOS connects, checks the certificate matches the fingerprint, and shows the AP as **Paired (read-only)**.

You never see or type the access token: HeliOS creates it and keeps it. The command works for 24 hours; after that, choose **Set up again** for a new one. If you close Photosphere before pasting the fingerprint, the AP shows **Waiting for fingerprint** with a **Finish pairing** button.

## After pairing

| Action | What it does |
|---|---|
| Survey | Reads the AP's model, firmware, radios, SSID slots, connected devices, isolation flags, bridges, VLANs and link state. Nothing on the AP changes. |
| Desired SSID network mappings | Records which network each SSID should belong to. Planning only: HeliOS shows drift between what you want and what the AP reports, but doesn't change the AP. |
| Set up again | Issues a new command and token. Running it replaces the previous setup on the AP and restarts Aethon. Use it to change the port or address, or if the AP was reset. |
| Pair manually | For an AP set up by hand with `aethon setup` (see below). |
| Forget | Deletes HeliOS's token for the AP. Aethon keeps running on the AP until you remove it (see below). |

To actually move a Wi-Fi network onto a VLAN on the AP, follow Aethon's [AX88U qualification guide](https://github.com/helios-router/aethon/blob/main/docs/ax88u-qualification.md); HeliOS doesn't do this for you yet.

## Troubleshooting

| Message or symptom | What to check |
|---|---|
| *AP must have an address on an applied LAN network* | The address must be on one of your HeliOS networks (and not the router's own `.1`). Apply pending network changes first. |
| `cannot listen on …: Address already in use` on the AP | Another service uses that port. Choose **Set up again** with a different port (9443 is the default; 8443 is ASUS's web page). |
| `cannot listen on …: Cannot assign requested address` | The address you entered isn't the AP's own. Check it on the AP with `ip -4 addr`. |
| `aethon: bad SHA256SUMS` or `aethon: bad aethon-…` | The download was corrupted or altered, so nothing was installed. Run the command again; if it keeps failing, report it. |
| `aethon: no build for …` | Aethon has builds for 64-bit ARM, 32-bit ARMv7 and x86-64. Older MIPS and ARMv5 routers aren't supported. |
| `aethon: /jffs is not mounted` | The AP has no JFFS partition in use, so Aethon has nowhere to live across reboots. On Merlin check Administration → System; if you change it there, reboot and run the command again. |
| `openssl: not found` | The AP has neither `sha256sum` nor `openssl` to check the download, so nothing was installed. Asuswrt-Merlin includes `openssl`. |
| *Can't reach Aethon at …* | The command didn't finish, Aethon isn't running, or the address or port is wrong. On the AP, `grep aethon /tmp/syslog.log` shows its log. |
| *The certificate at … doesn't match the fingerprint* | Copy the fingerprint again from the AP's output, all 64 characters. |
| *Aethon at … rejected the token* | The AP is running an older setup. Choose **Set up again** and run the new command. |
| *This device's inventory is not readable* (printed by the command) | The AP isn't in AP mode or isn't running Merlin 388. Pairing works, but Survey reports errors. |

## Remove Aethon from an AP

In Photosphere choose **Forget**. Then on the AP:

```sh
kill -TERM -"$(cat /jffs/aethon/serve.pid)"; rm -rf /jffs/aethon; sed -i '/# aethon setup$/d' /jffs/scripts/services-start
```

## Security

- HeliOS pins the AP's exact certificate and checks it before sending the token, on every request.
- Aethon only answers HeliOS's own address on that network, only over TLS, and only three read-only requests. It has no way to change the AP over the network.
- The AP stores only a SHA-256 verifier of the token; the token stays on the router in `/var/lib/helios/aethon/` (root only).
- Keep the AP's management address off untrusted networks. Report vulnerabilities through [Aethon's security policy](https://github.com/helios-router/aethon/security/policy).

For the protocol, boundaries and the optional EAP-TLS service, see [`docs/aethon-controller.md`](https://github.com/helios-router/helios/blob/main/docs/aethon-controller.md).
