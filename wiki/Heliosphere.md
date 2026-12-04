# Heliosphere

Heliosphere is the optional remote access service. It runs in its own container on the router. To turn it on, open **System**, switch to **Advanced**, then open **Services**, enable **Remote access**, and apply the change. Use [Remote access in Photosphere](Page-Remote-Access) to set up connections and decide which home networks they can reach.

## Router administration with Tailscale

The router's own Tailscale connection and Heliosphere are separate. The router's connection gives approved devices administrator-level network access. The default policy for a new tailnet lets its devices connect to one another. [Tailscale access control](https://tailscale.com/docs/features/access-control/acls)

Before adding the router's Tailscale key, open **Access controls → JSON editor** in the Tailscale admin console. Follow the instructions in `/etc/nixos/tailnet-policy.hujson` to replace the default policy on a new account or merge it into an existing policy. Replace the example email addresses and save. If you left Admin Tailscale off during installation, turn it on with `helios.tailscale.enable` in `site.nix` and rebuild. Then make a key tagged `tag:helios` and add it on the **Overview** page. Heliosphere uses its own key tagged `tag:heliosphere`. See the [policy template](https://github.com/helios-router/helios/blob/main/templates/tailnet-policy.hujson) and [Headscale setup](Installation-Reference#headscale).

## Container networking

The host treats `ve-heliosphere` as a filtered network with internet access by default. Access to home networks must be explicitly granted.

* Ways in (any mix, set in `state.json` `heliosphere.ingress`): Tailscale (exit node, default on), WireGuard (10.61.0.0/24, UDP port forwarded from the WAN), OpenVPN (10.62.0.0/24), and a SOCKS5/HTTP proxy (3proxy) offered only to chosen home networks, never on the WAN.
* Tailscale, WireGuard and OpenVPN can each reach the home networks selected for that method (`lan`). The default selection is empty. The container enforces access per interface and the host allows the union of those networks.
* Way out (one at a time, `heliosphere.egress`): `direct`, `wireguard` (wg-quick with a provider config), `openvpn` (a provider `.ovpn`), or `proxy` (tun2socks through an upstream proxy). When a tunnel is configured, the kill switch blocks client traffic from falling back to the direct connection. Heliosphere forwards IPv4 only.
* DNS goes to the router's AdGuard at 10.60.0.1, including when a tunnel is configured. The container also blocks DNS-over-TLS and known DNS-over-HTTPS and WARP addresses. Clients share one AdGuard policy because their queries come from 10.60.0.2.
* Secrets under `/var/lib/heliosphere/`; the OpenVPN CA private key stays on the host outside the container. Photosphere shows generated client private keys in the setup it returns once. Keep a copy if you need to reuse the setup.
* Network ranges 10.60.0.0/24, 10.61.0.0/24 and 10.62.0.0/24 are reserved; a network cannot use them.

See the [Heliosphere design notes](https://github.com/helios-router/helios/blob/main/docs/heliosphere.md) for routing, configuration and backend commands.
