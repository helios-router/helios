# Aethon controller integration (experimental)

## Boundaries and qualification

This implements the controller portion of the Aethon v1 handoff. HeliOS owns
networks, DHCP, firewall and QoS. Aethon owns AP forwarding; no forwarding or
wireless settings are written by this controller. The original RT-AX88U,
Merlin 388.13, has demonstrated guest SSID-to-VLAN forwarding and local timeout recovery. Do not enable
per-station dynamic VLAN forwarding, PPSK, or restricted onboarding on that unit.
Owner-supplied probes on 2026-12-06 found neither radio advertises AP/VLAN
mode and the running hostapd 2.9 binary lacks standard dynamic_vlan/vlan_file
parser strings. Treat standard per-station RADIUS/PPSK VLAN forwarding as
unsupported on Merlin 388.13 unless new evidence qualifies it. Prioritize
separate guest BSS bridges on the tagged uplink; retain RADIUS for qualified APs.

The current controller intentionally implements **only GET capabilities, inventory and clients**. Even a future advertisement of write support is not permission to
write: plan/stage/confirm, local grants, mTLS, independent verification and
rollback need a separately qualified protocol/backend. Automatic AP enrollment
is deferred until the agent implements its side of the enrollment protocol.
No MerVLAN installation, arbitrary command, NVRAM access, or remote AP writes.

## Development AP pairing

1. Create an access point record in Photosphere Hardware. Apply the record
   normally. Configure the AP independently on a management-facing network.
2. Generate its unique 256-bit hex bearer credential using Aethon's local
   keygen. Provision the verifier, TLS key and certificate, permitted controller
   source and inventory-only grant on the AP. Obtain the SHA-256 fingerprint
   of the DER leaf certificate through an independent trusted local channel.
3. In Hardware → Aethon & Wi-Fi authorization, select Pair, enter the IPv4
   management address, HTTPS port, fingerprint (lowercase hex without colons)
   and bearer token. The token goes over stdin to helios-ctl, never argv.
   Verification pins the exact certificate before any Authorization header is
   transmitted, independently on every request. There are no proxies, redirects
   or hostname resolution. The exact leaf pin is the trust anchor, not public
   CA/name or certificate-expiration validation. Re-pair explicitly on renewal.
4. Survey shows model, firmware, interfaces, SSID slots, associated MACs,
   AP isolation flags, bridges, VLAN links and carrier as observations,
   never an instruction or permission. Missing capability keys mean no writes.
   Forget deletes the controller copy; revoke the verifier locally on the AP.

Pairing files are stored atomically with mode 0600 in
`/var/lib/helios/aethon/` (0700), outside the state repository and Nix store.
A failed re-pair preserves the previous credential. Rename/remove/reuse of a
paired hardware ID requires forgetting first. An ordinary Devices or hardware
rollback never changes the AP. The controller never returns the stored token.

## Optional EAP-TLS service: owner enrollment and independent authorization

The service is disabled by default. The following is a **lab-only example**,
not a recommendation to enable it on a functioning AP. Use an isolated test
trunk that carries only independently qualified data VLANs; do not carry trusted,
WAN, management or other privileged VLANs on the dynamic-data trunk. The AP's
separate management path must remain protected. If the AP cannot independently
limit authenticated stations to their local allowed VLANs, never carry privileged
networks. An owner-declared qualification list is not hardware proof.

Configure in your site.nix (public identifiers only):

```nix
helios.radius = {
  enable = true;
  managementNetwork = "mgmt";
  clients."10.99.0.2" = true;
  qualifiedDataVlans = [ 30 40 ]; # ONLY after isolated hardware qualification
  grants."device-unique-random-id" = {
    mac = "02:00:00:00:00:01"; # existing Devices record, not an authenticator
    networks = { family = 30; iot = 40; };
  };
};
```

Enrollment is manual, with the owner acting as registration authority:

- Maintain a dedicated private EAP client issuing CA offline, never use a
  public CA or a general-purpose organization CA for client authentication.
  Generate a random unique lowercase hex identity (e.g. `openssl rand -hex 16`).
- Have the client generate its private key locally and submit a CSR over a
  trusted channel. Verify the device/person out of band; issue a clientAuth
  certificate using that unique CN, not an unverified CSR subject. Never issue
  the same CN to multiple devices or reuse an identity after revocation.
  Keep the client private key on the station.
- Add a named Devices record and independently authorize the exact permitted
  network name/ID pairs under its certificate CN in site.nix. The identity is
  verified cryptographically by EAP-TLS; the MAC is solely a link to the
  existing device record. A Devices edit cannot expand the grant.
- Once the grant is applied, register the public certificate in Devices →
  Wi-Fi identity → Enroll, or with `sudo helios-ctl radius-enroll ID < client.pem`.
  The controller verifies the certificate chain, clientAuth purpose and exact
  subject, then persists its serial. Both the authenticated CN and serial must
  match; an issued but unregistered certificate is denied. Use one dedicated
  issuing CA with globally unique serials for this service.
- Provision an EAP server certificate and key for a dedicated verified
  server name. On every station configure EAP-TLS with a trusted EAP server
  CA and the expected server DNS name, not "do not validate".

Root provisions files in `/var/lib/helios/radius/` (directory 0700, files 0600):

| File | Contents |
| --- | --- |
| server.key | EAP server private key |
| server.pem | EAP server certificate and chain |
| client-ca.pem | Dedicated trusted EAP client issuing CA chain |
| clients.json | JSON object mapping enrolled AP IPv4 addresses to independent random 64-character lowercase hex RADIUS secrets |
| enrolled.json | Private registry of enrolled certificate identities and serials, initialized to an empty JSON object |
| revoked.json | Permanent local revocation list, initialized to an empty JSON array |

Generate each AP's secret independently (e.g. `openssl rand -hex 32`),
install it locally on that AP and transfer it securely to the private file.
Never use the Aethon bearer token as a RADIUS secret. No plaintext secret or
private key belongs in site.nix, state.json, git, service command arguments or
the Nix store. The runtime service uses systemd credential delivery, an
unprivileged dynamic user, and a private runtime directory. Accounting is
not enabled. Only explicitly configured AP source addresses on the selected
management interface can reach UDP 1812; no generic admin-network bypass.

To permanently revoke an identity use Devices → Wi-Fi identity → Revoke, or `sudo helios-ctl radius-revoke ID`.
This stops the service, atomically records revocation outside state.json
and starts with the new policy. An ordinary configuration rollback cannot
undo a revocation. Reauthentication is required to remove existing associated
stations; this command does not deauthenticate stations or claim to do so.

## State, transactions and status

The authorization snapshot derives from the **applied NixOS generation**,
not dirty Devices state. Each service start atomically generates its private
configuration from the validated network catalog, device records, site grants,
qualified VLAN IDs, registered certificate serials, and local revocations. Existing apply/confirm/rollback
activates or restores the generation and its policy together. Unknown,
revoked, removed or duplicate device records, invalid/unqualified VLANs,
and unauthorized desired networks result in no authorization. Trusted, mgmt,
admin and routed-reach networks are deliberately excluded. The RADIUS reply
uses RFC 3580 tunnel attributes from the approved numeric VLAN; client
requested VLAN, Calling-Station-Id and outer username are not authorization.
Normal Heliopause firewall, reservation, DNS and QoS mechanisms are unchanged.
Wi-Fi authentication is not an additional WAN entitlement.

Devices uses the existing requested network and separately displays the
network inferred from a DHCP lease (which may be stale or from a wired
interface). It reports pending, unsupported or failed, never verified merely
because a DHCP lease matches. A configured per-network SSID can be suggested
as a manual fallback. Aethon now reports wireless associations via inventory.wirelessClients or
GET /v1/clients, but station VLANs remain unknown. Hardware shows these
read-only observations and RADIUS service health. An incomplete survey is
not proof of disconnection. Association MACs never authorize network access.
Manual surveys cache sanitized observations privately for five minutes. Stale or failed surveys are not shown as current associations. Desired SSID mappings are ordinary Hardware state, not AP writes. The controller compares each BSS with consistent bridge/member/tagged-link readback; native VLANs and ambiguous paths remain unknown. Matching topology is not proof of dataplane isolation or persistence. Transaction countdown, rollback and recovery status are unavailable until the HTTP API exposes them.

Restricted onboarding is deliberately unavailable (default deny). A later
implementation requires a valid separately issued low-privilege credential,
independently qualified L2 isolation across radios/APs/wired peers, a dedicated
isolated network if necessary, explicit WAN policy and bandwidth limits.
Invalid or absent credentials never fall back to onboarding. No PPSK, automatic
AP code exchange, per-station move or automatic reauthentication is implemented.

## Guest BSS qualification direction

The updated Aethon management API and AX88U observations also describe
read-only Linux topology (links, carrier, bridge membership and VLAN devices)
and a local pure `plan-ssid` preview. Hardware Survey now displays these
fields, including incomplete surveys and unknown isolation. Carrier is not
uplink identification; on the observed unit eth0 and eth5 both had carrier.
Ordinary bridge membership does not prove isolation or verified forwarding.

The first future write must use a locally authorized spare guest slot on
a single independently identified Ethernet uplink. The switch port must
preserve its native management path and carry the approved tagged data VLAN.
No extra cable per VLAN is necessary. The synthetic fixture's eth0 is not
a hardware decision. The preview is local-only, handles one guest slot,
and is not an authorization grant. Keep all HTTP writes disabled until the
agent's typed plan/stage/confirm, local approvals, mTLS, rollback and hardware
qualification are available.

## Physical qualification update

Owner confirmed original AX88U Merlin 388.13 in AP mode: eth0 independently
proven; VLAN 50 DHCP, bidirectional ARP, gateway and IPv6 RA/ND; VLAN 40
DHCP, gateway and basic Family isolation; detached rollback survived SSH
logout. YazFi conflict detection covers stale DHCP, addresses, iptables and
all ebtables tables. The switch carries native Family and tagged IoT/Strict
over one cable. RippsJail is a manually configured runtime-only mapping;
persistent reconciliation and fail-closed wireless restart behavior remain
unqualified. No switch MAC-based VLAN classification is supported. These
site-specific observations do not hardcode VLAN IDs into HeliOS.
The API remains GET-only, including on qualified hardware.

## Local testing

```sh
python tests/test_aethon.py -v
python tests/test_helios_ctl.py
node --check pkgs/photosphere/photosphere.js
nix build path:.#vmTests.aethon -L --no-link
```

The unit suite exercises real OpenSSL certificate registration and revocation,
policy restriction, network changes and removal, expanded client and topology
observations, old-agent compatibility and malformed observations,
private file modes, a simulated HTTPS AP with good and bad credentials/pins,
and the absence of write endpoints. The NixOS VM suite is intended to run
the real FreeRADIUS service with two certificate identities, an unknown
identity, revocation, a simulated TLS AP and a NAS sending client-supplied
VLAN attributes. The VM test is wired into CI. This is not a test of Broadcom
forwarding or radio isolation. Before production, run the VM suite and qualify
the exact hardware in a maintenance window.

Current environment limitation: Nix and FreeRADIUS are unavailable locally,
and the sandbox refuses socket creation. Pure/mocked tests and Python/JS
syntax checks can run, but real TLS sockets, the existing socket-based
regression suite and VM integration cannot be validated here. Do not deploy
the experimental service until those tests pass.

## Repeatable offline verification

From a checkout of the feature branch, without sudo:

```sh
tests/verify-aethon.sh
tests/verify-aethon.sh --strict --full --vm
tests/verify-aethon.sh --browser
```

The first command checks Python and JavaScript syntax, the focused controller
and enrollment tests, deterministic randomized authorization cases, conservative
VLAN observation, the read-only endpoint allowlist, and synthetic demo
identifiers. Strict mode makes skipped focused tests a failure.
Full mode runs the existing controller regression suite; VM mode builds the
isolated NixOS RADIUS/Aethon test without activation. Browser mode needs
Playwright and installed browsers (see `tests/ci/package.json`); use
`NODE_PATH` for an alternate dependency directory and optionally
`AETHON_BROWSER_ENGINES=chromium` for a smaller smoke run. It binds only to an
ephemeral loopback port and removes its temporary demo and screenshots on exit.
No mode targets the live router, AP or switch.
