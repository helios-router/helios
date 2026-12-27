# Access points and Aethon

[Aethon](https://github.com/helios-router/aethon) is a small agent that runs on an access point and lets HeliOS see what the AP is doing: its radios, Wi-Fi networks (SSIDs), connected devices, bridges and VLANs. Photosphere uses it to show each AP's survey in Hardware and to compare the Wi-Fi-to-network mapping you want with what the AP is really doing. Where you allow it on the AP, HeliOS can also move a guest Wi-Fi network onto one of your networks (a VLAN) and keep it there, and rename Wi-Fi networks.

> **Aethon is in alpha.** HeliOS only reads from the access point until you **grant** changes on the AP itself, and then it can make only the changes you granted. Changes need **Aethon 0.1.0-alpha.4 or later**; older agents stay read-only. Aethon is qualified on the original **ASUS RT-AX88U running Asuswrt-Merlin 388 in AP mode**. Other Merlin 388 models may work but are untested. Stock ASUS firmware, router mode and OpenWrt are not supported yet.

## What you need

- An ASUS access point running **Asuswrt-Merlin 388** in **Access Point (AP) mode**, with **JFFS** enabled (Administration → System → *Enable JFFS custom scripts and configs*; the setup command turns this on for you).
- A **fixed IPv4 address** for the AP on one of your HeliOS networks, ideally the management network. Reserve it in Devices or set it on the AP.
- **SSH** on the AP, LAN only (Administration → System → *Enable SSH*: *LAN only*), and an SSH client on your computer.
- The AP added in Photosphere: Devices → Hardware → **Add access point**, then apply.

## Set up

1. In Photosphere open **Devices → Hardware** (Hardware is shown in Advanced mode). In **Switches and access points**, choose **Set up** in the access point's entry (it opens by itself right after you add an access point).
2. Enter the AP's IPv4 address. Keep port **9443** unless something else on the AP uses it (ASUS uses 8443 for its own web page, so don't pick that). Keep the processor at **64-bit ARM** for the RT-AX88U and most current ASUS models. Choose **Get command**.
3. Sign in to the AP with SSH (for example `ssh admin@10.30.0.5`), paste the command Photosphere shows, and press Enter. It:
   - downloads the Aethon release HeliOS expects and refuses to run it if its SHA-256 doesn't match;
   - turns on JFFS custom scripts;
   - installs Aethon in `/jffs/aethon`, creates the AP's TLS key there (it never leaves the AP) and stores only a *verifier* of HeliOS's access token;
   - starts Aethon and adds one line to `/jffs/scripts/services-start` so it starts at boot.
4. The command ends by printing a **certificate fingerprint** (64 characters). Paste it into Photosphere and choose **Finish pairing**. HeliOS connects, checks the certificate matches the fingerprint, and shows the AP as **Paired (read-only)**, or **Paired** once you have granted changes on the AP (see below).

You never see or type the access token: HeliOS creates it and keeps it. The command works for 24 hours; after that, choose **Set up again** for a new one. If you close Photosphere before pasting the fingerprint, the AP shows **Waiting for fingerprint** with a **Finish pairing** button.

## After pairing

| Action | What it does |
|---|---|
| Survey | Reads the AP's model, firmware, radios, SSID slots, connected devices, isolation flags, bridges, VLANs and link state, and what you have granted on the AP. Nothing on the AP changes. |
| Move | Moves a guest Wi-Fi network onto one of your networks. Shown only for networks you granted on the AP (see below). |
| Rename | Renames a Wi-Fi network. Shown only for networks you allowed renaming on the AP. All Wi-Fi on the AP restarts. |
| Edit → Wi-Fi networks | Records which network each SSID should belong to. Survey shows where that differs from what the AP reports. Only **Move** changes the AP. |
| Set up again | Issues a new command and token. Running it replaces the previous setup on the AP and restarts Aethon. Use it to change the port or address, or if the AP was reset. |
| Pair manually | For an AP set up by hand with `aethon setup` (see below). |
| Forget | Deletes HeliOS's token for the AP. Aethon keeps running on the AP until you remove it (see below). |

## Let HeliOS change the AP

Nothing over the network can give HeliOS more rights on the AP: you grant each change on the AP itself, over SSH. HeliOS then offers exactly what you granted, in the AP's entry under **Devices → Hardware → Switches and access points**, with a row per Wi-Fi network on that AP.

You don't have to write these commands yourself: choose **AP commands** under the AP (or **Commands to allow it** on a Wi-Fi network's row), pick the Wi-Fi network and the HeliOS network, and copy each command. Photosphere fills in the AP's address, its management VLAN and HeliOS's address on that network; for the first grant you type in the uplink name that `aethon uplink-proof` prints. The steps below show what those commands do.

### Put a guest Wi-Fi network on a VLAN

Example: the guest network **RippsJail** is slot `wl0.1`, your IoT network is VLAN 40, the AP's own management network (Family) is VLAN 30, and the AP's cable to the switch is `eth0`.

1. Make sure the switch port the AP is plugged into still carries the management network untagged and also carries VLAN 40 **tagged**. No extra cable is needed.
2. On the AP, find the uplink with `aethon uplink-proof 10.30.0.1` (HeliOS's address on the AP's network), then grant the pair:

   ```sh
   aethon grant /jffs/aethon --uplink eth0 --management-vlan 30 wl0.1 40
   ```

   The first grant fixes the uplink and the protected management VLAN. Later grants only name the slot and VLAN, for example `aethon grant /jffs/aethon wl1.1 50`. Each grant is one exact slot and VLAN. `aethon assignments /jffs/aethon` lists grants, assignments and any pending change.
3. In Photosphere choose **Survey** for the AP. The row for RippsJail now has a network list with only the networks that are both granted on the AP and one of your applied HeliOS networks. The AP's management VLAN is never offered.
4. Pick **IoT** and choose **Move**. HeliOS first asks the AP what it would do (how many devices are connected, and anything that blocks the change, such as an add-on like YazFi managing that slot) and shows it. Choose **Move** again.
5. The AP takes RippsJail down, moves it onto VLAN 40 and brings it back up; its devices drop off for a few seconds and rejoin. A countdown starts (2 minutes). HeliOS keeps the change only when a device connected to RippsJail gets an address from HeliOS on the IoT network **after** the move. If nobody is connected to RippsJail, HeliOS can't check, and asks whether to **Keep without checking**. Otherwise, or if you choose **Undo now**, the change is undone.
6. If HeliOS doesn't confirm in time, for any reason (you closed Photosphere, the router restarted, the check failed), the **AP undoes the change by itself** and RippsJail goes back to where it was.

Once confirmed, the AP keeps RippsJail on VLAN 40 itself: after a reboot or a Wi-Fi restart it moves it back within seconds. If it can't, it turns RippsJail off rather than leave it on your main LAN. The row shows **Active**, or **Drifted** while the AP is restoring it.

To move an assigned network to another VLAN, or back to the AP's main LAN, run this on the AP first, then Move it again from Photosphere if needed:

```sh
aethon unassign /jffs/aethon wl0.1
```

HeliOS can never move a network back to the main LAN itself: that would let anyone holding HeliOS's token put guests on your main network.

### Both bands on one VLAN

A guest network usually has a slot per band, for example RippsJail on `wl0.1` (2.4 GHz) and `wl1.1` (5 GHz). With **Aethon 0.1.0-alpha.5 or later**, both can be on VLAN 40:

```sh
aethon grant /jffs/aethon wl1.1 40
```

Survey, then pick **IoT** for the 5 GHz row and choose **Move**. The preview says it joins the VLAN 40 network that RippsJail (`wl0.1`) already uses: only the 5 GHz network drops off briefly, and devices on 2.4 GHz stay connected. HeliOS keeps the move only when a device connected to the 5 GHz network itself gets an address on IoT; a 2.4 GHz device renewing its address doesn't count. Undoing it, or the AP's own undo, moves only the 5 GHz network back.

With an older Aethon, HeliOS offers each VLAN to one Wi-Fi network only.

### Rename a Wi-Fi network

Allow renaming per slot on the AP (main networks are `wl0`, `wl1`; guest slots are like `wl0.1`):

```sh
aethon grant /jffs/aethon --ssid-name wl0.1
```

Survey again, then choose **Rename** under the network's name. Names are 1 to 32 bytes of visible text, with no space at either end: invisible, direction-changing and special space characters are refused. The password doesn't change. **All Wi-Fi on that AP restarts**: every device on every network of the AP drops off for 10 to 30 seconds, and devices on the renamed network must rejoin it by its new name (ones that only know the old name won't reconnect by themselves). A guest network on a VLAN stays on it. If the network is in the AP's desired SSID mappings, update its name there too. `aethon revoke /jffs/aethon --ssid-name wl0.1` takes the permission back.

### Limits

- Guest networks only, one VLAN per guest network. Several guest networks can share a VLAN with Aethon 0.1.0-alpha.5 or later; older agents allow one guest network per VLAN. Main networks stay on the AP's LAN.
- One change at a time per AP, and at most one a minute (renames count).
- Only the original RT-AX88U on Merlin 388.13 in AP mode accepts changes so far. Other models stay read-only.
- Moving a network straight from one VLAN to another needs `aethon unassign` first.
- `aethon revoke /jffs/aethon wl0.1 40` removes a grant (and undoes a pending change); it refuses while an assignment uses it, so unassign first.
- Alpha: changes use the same token as reads, without mutual TLS yet. Whoever has the token can make the changes you granted, and nothing else.

## Troubleshooting

| Message or symptom | What to check |
|---|---|
| *AP must have an address on an applied LAN network* | The address must be on one of your HeliOS networks (and not the router's own `.1`). Apply pending network changes first. |
| `cannot listen on …: Address already in use` on the AP | Another service uses that port. Choose **Set up again** with a different port (9443 is the default; 8443 is ASUS's web page). |
| `cannot listen on …: Cannot assign requested address` | The address you entered isn't the AP's own. Check it on the AP with `ip -4 addr`. |
| `sha256sum: WARNING: … did NOT match` | The download was corrupted or altered, so nothing was installed. Run the command again; if it keeps failing, report it. |
| *Can't reach Aethon at …* | The command didn't finish, Aethon isn't running, or the address or port is wrong. On the AP, `grep aethon /tmp/syslog.log` shows its log. |
| *The certificate at … doesn't match the fingerprint* | Copy the fingerprint again from the AP's output, all 64 characters. |
| *Aethon at … rejected the token* | The AP is running an older setup. Choose **Set up again** and run the new command. |
| *This device's inventory is not readable* (printed by the command) | The AP isn't in AP mode or isn't running Merlin 388. Pairing works, but Survey reports errors. |
| No **Move** or **Rename** on a paired AP | The AP runs an Aethon older than 0.1.0-alpha.4, or nothing is granted on it. Grant on the AP (above), then **Survey**. |
| *… isn't granted on the AP* or *The AP's owner hasn't allowed this change* | Run the `aethon grant` command shown, on the AP, then Survey. |
| *Granted on the AP for VLAN …, but HeliOS has no applied network with that VLAN* | Add or apply a HeliOS network with that VLAN, or grant one that exists. |
| *Aethon allows one change a minute* | Wait a minute. |
| *… already carries wl0.1, and this AP's Aethon gives each VLAN to one Wi-Fi network* | Update Aethon on the AP to 0.1.0-alpha.5 or later to share the VLAN, or pick another network. |
| *The AP can't make this change right now (…)* | The AP gave the reason: another change is pending, the slot or VLAN is already assigned, or the AP isn't qualified for changes. |
| *The AP won't make this change: …* | The preview found a conflict, for example an add-on such as YazFi managing that guest slot. |
| The change was undone because no device got an address | Check the switch port carries the VLAN tagged, and that a device on that Wi-Fi network can reach HeliOS's DHCP on the new network. |

## Remove Aethon from an AP

In Photosphere choose **Forget**. Then on the AP:

```sh
kill -TERM -"$(cat /jffs/aethon/serve.pid)"; rm -rf /jffs/aethon; sed -i '/# aethon setup$/d' /jffs/scripts/services-start
```

## Security

- HeliOS pins the AP's exact certificate and checks it before sending the token, on every request.
- Aethon only answers HeliOS's own address on that network, and only over TLS. Without grants it answers only read requests. With grants it accepts only the exact changes you granted on the AP, and logs each one in the AP's syslog. Grants can't be created or widened over the network.
- The AP stores only a SHA-256 verifier of the token; the token stays on the router in `/var/lib/helios/aethon/` (root only).
- Keep the AP's management address off untrusted networks. Report vulnerabilities through [Aethon's security policy](https://github.com/helios-router/aethon/security/policy).

For the protocol, boundaries and the optional EAP-TLS service, see [`docs/aethon-controller.md`](https://github.com/helios-router/helios/blob/main/docs/aethon-controller.md).
