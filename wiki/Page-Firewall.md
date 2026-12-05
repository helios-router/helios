# Firewall

The Firewall tab is where you say which devices may talk to which, beyond what each network's role already allows. It has two sections: **Rules** and **UPnP & Port Forwarding** (see [UPnP & Port Forwarding](Page-UPnP)). Rules are staged like every other change: they go live when you apply (see [Header and navigation](Page-Header-and-Navigation)).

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

The table has these columns: #, On, Name, From, To, App or port, Action and Log. Each row has Edit, Clone and Delete. Reorder rules with the move up and move down buttons, or drag a row. Rules you have changed but not yet applied are highlighted, and new ones are tagged **New**.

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
