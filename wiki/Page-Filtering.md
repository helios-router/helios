# DNS & filtering (Advanced)

Open **Networks > DNS & filtering** in Advanced mode to manage **DNS Profiles**. Each profile chooses a resolver and its filtering policy. Assign it to a network in the Networks editor. A device can inherit that assignment or choose its own profile in Devices.

## Edit a DNS Profile

- **Default** uses the router's shared AdGuard Home. You can edit its filtering settings in Photosphere.
- **Family**, **Kids**, and **Strict** are AdGuard presets. An AdGuard profile other than Default has its own instance, block lists, query history, and login.
- **Quad9** and **Cloudflare** use shared DNS-over-HTTPS forwarders. The selected provider supplies its DNS policy.
- For an AdGuard profile, **Manage filtering here** lets Photosphere set ad and tracker filtering, malware protection, adult-content blocking, Safe Search, YouTube Restricted Mode, and blocked service IDs. With the switch off, adjust the policy through **Open AdGuard**. Turning management off restores the affected dashboard settings from before Photosphere started managing them.

Use **Add DNS Profile** to create a profile and **Edit** to change it. A profile's ID stays fixed after creation so its assignments follow any display-name change. Apply to activate your changes. You can remove a custom profile after reassigning the devices and networks that use it. Its AdGuard data remains on disk.

## Assign profiles

For a network, choose a profile in **Networks > Edit** or set a site default in `site.nix`:

```nix
helios.dns.networkTiers = {
  family = "family";
  strict = "strict";
};
```

A device uses its selected profile, then its network's profile, then Default. The profile owns both the resolver and filtering. Legacy HeliOS per-device and network filtering selections are ignored. HeliOS cleans up the AdGuard client entries it created for those selections. Your current DNS Profile assignments and any AdGuard clients you created yourself are retained.

Local HeliOS hostnames resolve through all profiles. Heliopause redirects plain DNS for explicit device overrides and assigned network profiles. Default still follows the network's DNS enforcement settings. See [Networks](Page-Networks) and [Devices](Page-Devices).

## Upstream resolvers

A new Default AdGuard (and every AdGuard profile instance) forwards to two unfiltered DNS-over-HTTPS providers, AdGuard DNS and Cloudflare, with **Parallel requests** on, so one provider failing doesn't break lookups. An instance still on a stock list nobody chose (AdGuard's setup default `dns10.quad9.net`, or the older HeliOS default of AdGuard DNS alone) moves to this pair when its service starts. A list you changed in the AdGuard dashboard stays as it is. The Overview tab warns when an upstream fails.

The router's own lookups (updates, NTP, `nix flake update`) go to its AdGuard first. If AdGuard refuses or can't answer, they fall back to 9.9.9.9 and 1.1.1.1, so the router can still update itself while AdGuard is down or its upstreams fail.

## Under the hood

- Settings live in `state.json` under `dnsTiers`. Network and device assignments use `dnsTier`. The site option stays `helios.dns.networkTiers`.
- Each active AdGuard instance has its own login in `/var/lib/helios/adguard-<profile-id>.json`. HeliOS backs up the AdGuard configuration without the password hashes.
- `modules/magnetosphere.nix` runs AdGuard and the provider forwarders. `pkgs/adguard-init.py` applies the AdGuard profile settings when its service starts. `modules/heliopause.nix` routes DNS to the selected profile.
