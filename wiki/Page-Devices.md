# Devices

The Devices tab lists every device HeliOS knows about: devices you have named, and devices that have a DHCP lease but have not been named yet. Naming a device gives it a fixed IP address, a local name (`name.home.arpa`, using your configured domain) and optional media permissions.

Related pages: [Networks](Page-Networks), [DNS & filtering](Page-Filtering) (Advanced), [Firewall](Page-Firewall), [Overview](Page-Overview).

In the Devices tab, this page is the Clients section. [Printing](Page-Printing) (while the print server is on or printers are set up) and Hardware (Advanced) are next to it. While Printing is hidden, this page says where to turn it on.

## How a device gets on the list

- **Named devices** come from the router's settings file (`state.json`). They stay on the list whether or not they are online.
- **Unnamed devices** appear when they get a DHCP lease from the router. They are shown with a **NEW** badge and the name they call themselves (their DHCP hostname). The red number on the Devices tab counts them.
- A device is matched by its **MAC address**. Phones that use a random (private) MAC per Wi-Fi network will show up as a new device on each network.

Online status is read from the router's neighbour table. A device counts as online while its entry is reachable or stale, so a device that just left can look online for a short while.

The list refreshes every 15 seconds.

## The restriction banner

Above the table, one of three messages appears. They control whether unnamed devices get full access.

| State | What you see | What it means |
| --- | --- | --- |
| Off | Blue banner "New devices get full access" with a **Restrict unnamed devices...** button. | An unnamed device gets the same access as any named device on its network until you notice it. |
| Waiting | Amber banner "Unnamed-device restriction is waiting". | The setting is on, but it does not start until at least one device on an admin network (such as Trusted) is named. This stops you locking yourself out. |
| Active | A grey line "Unnamed devices on ... only get filtered internet until you name them" with a **Turn off** link. | Restriction is enforced. |

New USB installations start in **Waiting**. **Restrict unnamed devices...** opens a dialog that lists the unnamed devices that would be restricted now and warns you to name the device you are using first. Pressing the button runs `helios-ctl restrict-unnamed on`, which is a pending change: it takes effect when you apply. **Turn off** does the same with `off`.

What restriction does on the router (after apply):

- It covers only networks whose **Restrict unnamed** access flag is on (see [Networks](Page-Networks)). With the built-in roles that is Trusted, Family and Mgmt.
- An unnamed device on those networks can get DHCP, DNS (forced through AdGuard Home) and NTP from the router, and filtered internet if the network has internet access. It cannot reach other networks or the router's admin pages.
- Tailscale and the rescue port are never restricted.
- The dialog says the apply rolls back by itself after two minutes if you cannot confirm it.

The banner's matching is by MAC address, so it covers IPv4 and IPv6.

## The toolbar

| Control | What it does |
| --- | --- |
| Network chips | **All** or one network. Each chip shows how many devices are on it. A device is counted on the network of its current lease if it has one, otherwise on its configured network. |
| New only | Shows only unnamed devices. |
| Search | Matches name, DHCP hostname, current IP, IPv6 addresses, fixed IP, MAC, notes and maker ("private wi-fi" finds randomised addresses). |

The footer shows "N of M devices - K online". Your filter settings are remembered until you reload the page.

## The table

| Column | Meaning |
| --- | --- |
| Pause button | Only on named devices whose network has internet access. A green play icon means the device has internet; a red pause icon means it is paused. Clicking toggles it immediately (see Pause below). |
| Device | A status dot (green online, grey offline, red paused), the name, badges, and a second line with the notes (or the DHCP hostname), the maker, and the MAC address under that. Unnamed devices show their hostname in italics (or the maker, if the device sent no hostname) and "Not named yet". See [Who made it](#who-made-it). |
| Network | The network pill. If a named device is currently leasing on a different network than the one you reserved for it, a line "reserved on <network>" shows in amber. |
| Address | The current IPv4 address, then any IPv6 addresses the router has seen the device use (global first, then link-local; two are shown and the rest fold into "+N more IPv6"). Below it: "fixed" if the current IP is the reserved one, "fixed 10.x.x.x" if the reservation differs, or "DHCP" for unnamed devices. |
| DNS Profile | The effective profile and whether it comes from the network or a device override. |
| Firewall groups | The names of all firewall groups assigned to the device. |
| Seen | "Now" if online, otherwise how long ago the lease started, or a dash. |
| Edit / Name it | Opens the editor. |

On a phone, each device is a card with the same information, labelled per field.

### Sorting

Click a column header to sort by it, again to reverse, and a third time to return to the usual order (unnamed devices first, then by name). The **Device** header also has a **Maker** button. On a phone, use **Sort by** and the direction button above the list. Sorting works together with the network chips, New only and Search, and your browser remembers it.

| Sort by | Order |
| --- | --- |
| Device name | Alphabetical, with numbers compared as numbers. Unnamed devices sort by what is shown for them. |
| Maker | Alphabetical. |
| Network | The same order as on the Networks page. |
| Address | By IPv4 number (`.9` before `.10`), using the current address or else the fixed one. |
| DNS Profile / Firewall groups | Alphabetical by the names shown. |
| Seen | Online devices first, then the most recent. |

Devices with no value for the column (no IPv4 address, no groups, a private Wi-Fi address for Maker) stay at the end either way.

### Badges

| Badge | Meaning |
| --- | --- |
| NEW | Not named yet. |
| PAUSED | The device is cut off from the internet and other networks (see Pause). |
| RESTRICTED | Unnamed, and the restriction above is active for its network. |
| Media / Casting | An existing media client or casting target. |
| Media server | An existing media server awaiting migration. Hover to see its ports. |

### Who made it

To help you work out what an unknown device is, HeliOS looks up the maker from the first half of its MAC address (the OUI, assigned to each manufacturer). The lookup uses the nmap `mac-prefixes` table that ships on the router: it is **offline**, and MAC addresses never leave the router.

- **Private Wi-Fi address.** Phones, tablets and laptops usually join Wi-Fi with a randomised address (the second hex digit is 2, 6, A or E). These have no maker to look up, so the page says "Private Wi-Fi address" instead. The DHCP hostname is then the best clue.
- The maker is the chip or board maker, which isn't always the brand on the box: a smart plug may show "Espressif Inc." and a PC "Realtek Semiconductor".
- The DHCP vendor class (option 60, e.g. `android-dhcp-14`) is not shown: Kea does not record it in its lease file.

### Pause

The Pause button runs `helios-ctl block <mac> on|off`. It adds or removes the device's fixed IP and hardware address in the firewall's cutoff sets, which blocks its traffic and kills its open connections. It takes effect at once, **without Apply**, and the change is committed to the router's history straight away (if other edits are pending, HeliOS still updates the live firewall and saves the toggle with those pending edits). The block survives reboots because paused devices are rebuilt into the firewall from `state.json`.

Pausing needs a named device (it needs the fixed IP). If the live firewall update fails, a red message says so; the paused flag is still saved.

## The editor

Open it with **Name it** (unnamed device) or **Edit** (named). Saving runs `helios-ctl device-set` and is a pending change until you apply.

| Field | Details |
| --- | --- |
| Name | Lowercase letters, digits and dashes, up to 32 characters, starting with a letter or digit. Must be unique among devices and cannot start with `net-` (reserved for network defaults). The router's own name and `heliosphere` are left out of the suggestions, but saving does not check for them, so avoid using them. The device answers as `name.<your domain>` from every network. Under the field are one-click name suggestions: planets and moons for most networks, Kuiper-belt objects for networks whose role uses that theme (IoT and Mgmt by default). For an unnamed device, the first suggestion comes **from the device**: its DHCP hostname, or else its maker ("samsung"). The line under the title shows the MAC, the hostname, the current IP and the maker. |
| Network | Which network the device belongs to. The fixed IP is reserved on this network. |
| DNS Profile | **Inherit from network** follows the network's profile. Choose a profile explicitly to override it for this device. Each profile defines both the resolver and the filtering policy. Edit profiles in [DNS & filtering](Page-Filtering). |
| Firewall groups | Assign the device to one or more groups. A firewall rule can select the group in **From** or **To** and match all its members. Create custom groups in **Firewall → Rules → Advanced**. See [Firewall groups](Page-Firewall#firewall-groups). |
| Notes | Free text, up to 200 characters. |

Manage stream access in **Firewall** using a service profile and an allow rule from the client to the server. Use **Firewall → Advanced → Rules → Preview media migration** to carry existing media grants into the rule list. Editing a device's name, profile or notes preserves its existing media settings.

Buttons: **Save device / Save**, **Cancel**, and for named devices **Forget device**.

- **Fixed IP.** You do not choose the address. HeliOS picks the first free address from `.20` to `.99` on the network (for example 10.20.0.20 to 10.20.0.99). It keeps the same address when you edit, and picks a new one if you change the network. If a network has no free address left, saving fails. DHCP hands out addresses from `.100` to `.250`.
- **Forget device** removes the name and reservation (and removes it from any media device's "only these servers" list). If the device still has a lease it comes back as NEW.
- Renaming a media server updates the media devices that list it.

### What the router does after Apply

- Kea DHCP gets a reservation (MAC to fixed IP and hostname) for every named device.
- `/etc/hosts` (read by AdGuard Home) gets `name.<domain>` for each device.
- The firewall gets the media pinholes and the `media_clients` set.
- A device with its own DNS Profile is matched by network and MAC address, over IPv4 and IPv6. Its DNS on port 53, to the router or to a resolver it hard-codes, and on its network's published DNS port goes to that profile. A filtering profile also blocks DNS-over-TLS, known DNS-over-HTTPS resolvers and WARP for that device, even on a network that doesn't filter. A device that picks Default on a filtered network keeps the network's protections. Lookups already in flight when the DNS Profile changes stop getting answers from the old resolver; the next lookup uses the new one.

## Gotchas

- Edits only take effect after **Apply**, except Pause.
- A device that already holds a lease may keep its old address until the lease renews (leases last 2 hours) or it reconnects, even after you reserve a fixed IP.
- Naming a device you are currently using, while restriction is on, matters: name it first.

## Under the hood

- Page: `viewDevices` (`pkgs/photosphere/photosphere.js:556`), editor `editDevice` (`:676`), presets `MEDIA_PRESETS` (`:654`).
- Maker lookup: `oui_vendors` and `mac_is_private` in `pkgs/helios-ctl.py`; the table path is `ouiFile` in the generated config (`modules/options.nix`). Each device in `helios-ctl devices` has `vendor` (string or null) and `private` (bool).
- Backend: `cmd_devices` (`pkgs/helios-ctl.py:414`), `cmd_device_set` (`:501`), `cmd_device_remove` (`:570`), `cmd_block` (`:779`), `cmd_restrict_unnamed` (`:462`), `restrict_status` (`:451`).
- State keys in `state.json`: `devices[]` (`mac`, `name`, `vlan`, `ip`, `blocked`, `media`, `mediaServers`, `mediaServer`, `notes`, `dnsTier`) and `restrictUnnamed`.
- Router side: DHCP reservations and `/etc/hosts` in `modules/galileo.nix`; pause set, media pinholes and restriction chains in `modules/heliopause.nix`.


### Direct DNS for client-managed VPNs

Edit a named device and select **Direct DNS**: use existing DNS policy (default), block TCP/UDP 53, or block TCP/UDP 53 and 853 (DNS-over-TLS and DNS-over-QUIC). Apply to activate. The setting is stored as optional `devices[].directDns` (`block` or `block-encrypted`; absent or `inherit` retains existing behaviour). It matches the device's network and MAC on both IPv4 and IPv6 before Magnetosphere redirects DNS queries. It does not need VPN endpoint addresses and does not block WireGuard transport on other ports.

Local DNS, including `home.arpa`, may stop resolving. Ordinary routed LAN services on other ports are unchanged. Same-LAN traffic that never reaches HeliOS is outside its control, and this is not complete DNS-over-HTTPS protection. A VPN that uses UDP 53 or 853 as its **outer** transport is also blocked when that port is selected. The client must enforce its own VPN kill switch and any other DNS protocols it wants to prevent.
