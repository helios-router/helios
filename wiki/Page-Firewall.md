# Firewall

The Firewall tab is where you say which devices may talk to which, beyond what each network's role already allows. It has three sections: **Rules**, **UPnP & Port Forwarding** (see [UPnP & Port Forwarding](Page-UPnP)) and **App discovery**. Rules are staged like every other change: they go live when you apply (see [Header and navigation](Page-Header-and-Navigation)).

Related pages: [Networks](Page-Networks) ("Who can reach whom"), [Devices](Page-Devices), [UPnP & Port Forwarding](Page-UPnP).

## Rules, Basic

### Add a rule

A short form with four choices:

| Field | Meaning |
|---|---|
| From | Any LAN, one device, a whole network, or a firewall group. |
| Allow / Block | What to do with matching traffic. |
| To | The same choices as From, plus WAN (the internet) and Router (HeliOS itself). |
| App or port | An app or port from the list (for example "Jellyfin / Emby: 8096, 8920/tcp"), any port, or a one-off port or range. **+ Add an app or port** makes a new entry without leaving the form. |

Under the form, a plain-language line says what the rule does, for example "Kitchen tablet can open connections to Media server on Jellyfin / Emby. Replies come back; Media server can't open connections to Kitchen tablet unless another rule allows it."

A second line says where the rule lands: "Goes in as rule 5 of 5. The first matching rule wins." If an earlier rule already matches the same traffic, it warns you that the new rule would change nothing.

### What each device can reach

One card per device that is named in a rule, listing the rules that apply to it. A picker at the top adds any other device. Devices not named in any rule follow their network's access settings.

## Rules, Advanced

Switch to Advanced (at the right of the section bar) for the full rule table and the list of apps and ports.

The table has these columns: #, On, Name, From, To, App or port, Action and Log. Each row has Edit, Clone and Delete. Reorder rules by dragging a row's grip (⠿) with a mouse, finger or pen: a line shows where it will land, and the page scrolls when you drag near the top or bottom. Press Escape to cancel. To move a rule in one step, type its new number in the position box next to the grip and press Enter. The ↑ and ↓ buttons move it one place. Reordering also works while the list is filtered to one device; the rule lands next to the rule you drop it on. Rules you have changed but not yet applied are highlighted, and new ones are tagged **New**.

**Apps & ports** is the list of reusable port definitions that rules point to. Built-in entries cannot be edited. Add your own with **+ Add**. Each entry shows how many rules use it, and deleting one takes effect when you apply.

## Firewall groups

In **Firewall → Rules → Advanced**, use the **Firewall groups** card to add, rename, or delete custom groups. The card lists how many devices and rules use each group. Built-in groups are available to every site. Before deleting a custom group, remove it from any devices and rules that use it.

Assign groups in the device editor, then select a group in a rule's **From** or **To** field to match all its members. A device can belong to several groups. Group membership by itself leaves traffic policy unchanged until a rule uses the group.

For example, add two tablets to **Kids** and create one rule allowing **Kids** to reach your media server on **Jellyfin / Emby**. After you apply, that rule covers both tablets and any other device you later add to **Kids**.

## Address objects and IP selectors

Use **Address objects → Add** to save a named list of IPv4/IPv6 addresses or CIDRs. Paste one per line; entries are normalized, deduplicated and overlapping ranges combined. Edit, clone or delete objects here. Referenced objects cannot be deleted until their rules and manual forwards are updated (including disabled entries). Changes are staged until Apply.

In From or To, select **IP addresses or CIDRs** for a one-off list or **Saved address object** to reuse a list. Choose its interface scope explicitly: a particular LAN, **Any LAN** (excludes management), or **WAN** for destinations. WAN is not a source for ordinary custom rules; incoming WAN restrictions belong in manual port forwards. Address selectors match packet addresses, not device identity.

For a client-managed VPN kill switch, create an address object with the current approved VPN endpoints. Add an Allow rule from the named device to the object scoped to WAN, specifying the VPN's UDP port. Below it add a Block rule from the same device to WAN, any port. Put both before any broader Allow that would match the device's WAN traffic. An explicit address destination allows a device source's IPv6 traffic by ingress MAC, while the closing WAN block covers both families. LAN paths are unchanged; packets on the same LAN are not filtered. Enable Direct DNS protection separately to stop pre-DNAT DNS redirection. Keep your endpoint list current; an unlisted endpoint will fail closed. This is an IP/port allowlist, not authentication of VPN traffic or a defense against MAC spoofing.

## UPnP & Port Forwarding

This section has separate cards for saved manual forwards and automatic UPnP leases. Basic shows a compact list. Advanced adds a forward table, lease details, and device and port blocking. From a reserved device's editor, choose **Port forwards** to filter the manual list to that device. [UPnP & Port Forwarding](Page-UPnP)

## App discovery

Some apps find their server by asking every device on the network. The Jellyfin apps (Roku, Android TV, phones) broadcast "Who is JellyfinServer?" on UDP 7359. HeliOS keeps networks apart, so a TV on Family never hears a server on Trusted, even when a rule lets the TV reach it. Until now you had to type the server's address into the app.

### Built-in apps: Jellyfin and Emby

Turn on **Help apps find Jellyfin** (or **Emby**) and tick the networks it should answer on. HeliOS then answers for the server, but only when your rules already let the asking device reach it:

- A server counts only when an enabled **Allow** rule names it: a device, a group, or a single IP address as **To**, with an app or port that includes one of the app's server ports (8096 or 8920 for Jellyfin and Emby; the built-in **Jellyfin / Emby** app covers both). A rule to a whole network or to "any" names no particular server, so nothing is announced for it.
- For each device that asks, the rules are checked as the firewall checks them: the first matching rule decides. A Block above the Allow keeps that device from hearing about the server. A device that no rule lets in hears nothing.
- HeliOS reads the server's name and ID from its public info page (`/System/Info/Public`) and replies itself, from the router's address on that network, pointing at `http://<server>:8096`, or `https://<server>:8920` when the rules allow only that port. It doesn't use the server's own published address, which is often wrong in Docker or Unraid setups.
- Jellyfin and Emby ask on the same port. HeliOS tells Emby apps only about servers that don't say they're Jellyfin, so each app hears about its own kind of server.
- Each card lists what HeliOS will announce, to which devices, and because of which rule. Networks with no rule yet say so.

It is off by default. The app's UDP port opens on the router only on the networks you pick, and only while it's on. It never listens on WAN. The relay runs as an unprivileged, sandboxed service (`helios-discovery-relay`) and answers each device only a few times a minute.

### Custom apps

**Add custom app** describes another app that finds its server the same way: a fixed question on UDP and a JSON answer.

| Field | What to enter |
|---|---|
| UDP port the app asks on | Above 1024, and not one the router uses itself (mDNS, SSDP, RADIUS, NUT, NAT-PMP, Tailscale, WireGuard, DNS profiles). |
| Questions | The exact bytes the app sends, one per line (up to four). No other app may answer the same question on the same port. |
| Server ports, in order | Such as `8080 http, 8443 https`. HeliOS offers the first one the rules allow. |
| Info page, ID field, name field | A JSON page on the server (no sign-in) and the fields holding its ID and name. |
| Reply | A JSON object. `{url}`, `{id}` and `{name}` are filled in; `null` stays `null`. |

A custom app follows your rules exactly as the built-in ones do, and is staged until you apply.

### mDNS reflection

Printers, AirPlay, Chromecast and other devices that announce themselves with mDNS (Bonjour) can be found from every ticked network. It is on by default for the roles that allow it (each network's "mDNS" access under Networks; the ticks here are the same setting). The switch turns it off on every network at once, and keeps the ticks for when you turn it back on.

Unlike the apps above, mDNS reflection isn't limited by your rules: every device on a ticked network sees the names of the others, even where a rule doesn't let it connect. It doesn't open any ports. Turning it off also hides the router's shared printers from other networks.

### What it doesn't do

- An app that saved an old server address keeps using it. Remove the server in the app, then search again.
- SSDP and DLNA (Plex, Sonos, smart-TV remote apps) aren't relayed between networks yet. Plex apps usually find servers through your Plex account instead. You can still connect them by address.
- It doesn't open any port to the server. Add the Allow rule first; the Rules page has it.

## Order and what happens when nothing matches

- Rules are checked from the top. **The first match wins.** Put specific rules above broad ones.
- If no rule matches, the network's access settings apply (Networks, "Who can reach whom"). Rules add exceptions on top of those settings. They do not replace them.
- A rule between two devices is only as strong as the traffic that reaches the router (see below).

## Traffic the router never sees

The firewall runs on the router, so it can only judge traffic that passes through it. Two devices on the same network, or on the same access point or switch, talk to each other directly. That traffic does not reach the router, so no rule can see it or stop it. To separate two devices, put them on different networks.

Rules apply to routed traffic: between your networks, from your networks out to the internet (To: WAN), and to local HeliOS services (To: Router). Traffic arriving from the internet still has its own settings.

A source device or group **Block** matches reserved IPv4 addresses and, on dual-stack networks, ingress MAC addresses for IPv6 (including temporary SLAAC addresses). Existing device Allow rules retain their IPv4 scope. Destination device and group blocks still require IPv4-only networks: the router cannot safely infer all IPv6 destination addresses from neighbor discovery, and the routed forward hook cannot match the eventual destination MAC. Use a destination network rule when appropriate. MAC matching assumes a directly attached device and is not authentication against MAC spoofing.

Router rules run after quarantine, ICMP/neighbor discovery and management protections. A Router Allow only exempts matching traffic from later custom Router blocks; it never opens a service disallowed by the normal input policy. Router rules use original transport ports, including DNS redirected to a tier listener. Any-port blocks may interrupt DHCP and administration; use specific ports and confirm Apply from a separate management path.

For a client-managed VPN, use the per-device **Direct DNS** setting instead of ordinary rules: it runs before DNS redirection, for routed and router-bound queries.

## Old links

`#upnp` now opens Firewall, UPnP & Port Forwarding. `#firewall/filtering` opens [DNS & filtering](Page-Filtering).
