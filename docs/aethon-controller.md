# Aethon controller integration (experimental)

## Boundaries and qualification

This implements the controller portion of the Aethon v1 handoff. HeliOS owns
networks, DHCP, firewall and QoS. Aethon owns AP forwarding; the controller
changes it only within grants the AP's owner made on the AP (see "Owner-granted
writes" below). The original RT-AX88U,
Merlin 388.13, has demonstrated guest SSID-to-VLAN forwarding and local timeout recovery. Do not enable
per-station dynamic VLAN forwarding, PPSK, or restricted onboarding on that unit.
Owner-supplied probes on 2026-12-06 found neither radio advertises AP/VLAN
mode and the running hostapd 2.9 binary lacks standard dynamic_vlan/vlan_file
parser strings. Treat standard per-station RADIUS/PPSK VLAN forwarding as
unsupported on Merlin 388.13 unless new evidence qualifies it. Prioritize
separate guest BSS bridges on the tagged uplink; retain RADIUS for qualified APs.

Writes are **alpha**. The controller sends exactly the typed requests of
Aethon's "Guest SSID assignments (alpha)" API (Aethon 0.1.0-alpha.4 or later):
plan, stage, confirm and roll back a guest SSID's move onto a tagged VLAN, and
rename an SSID. The AP's owner grants each exact slot→VLAN pair and each
renamable slot locally with `aethon grant`; no HTTP request can create or widen
a grant, use the AP's management VLAN, or return a guest to the AP's main LAN
(that needs `aethon unassign` on the AP). Advertised write support alone is not
permission: an AP must also list the grant, and HeliOS only offers VLANs that
are both granted and one of its own applied networks.

Aethon 0.1.0-alpha.5 adds shared VLANs: capabilities carry `"sharedVlans":
true` (a literal bool, present only when assignments are granted), several
slots may then hold the same VLAN, and a slot staged onto a VLAN that already
has a confirmed assignment joins that bridge (`"joinsExistingVlan": true` in
the plan, two operations; its rollback moves only that slot back to br0).
Without `sharedVlans`, HeliOS keeps one slot per VLAN.

What is **not** there yet, and why this is alpha: write requests use the same
bearer token and certificate pin as reads, without mutual TLS, so a stolen token
can make any change the owner granted (never more). Aethon has no privilege
separation between its listener and its worker yet. Reconcile after an AP reboot
or wireless restart is qualified in Aethon's namespace lab, not yet on the
RT-AX88U itself. Automatic AP enrollment is deferred until the agent implements
its side of the enrollment protocol. No MerVLAN installation, arbitrary
command, raw NVRAM access, station moves or PPSK.

## AP pairing

Set up (recommended; user guide: wiki "Access points and Aethon"):

1. Create an access point record in Photosphere Hardware and apply it. Give the
   AP a fixed address on an applied LAN network (ideally management).
2. Hardware → Switches and access points → the AP's Set up, with the AP's address, port
   (default 9443; Asuswrt serves its web UI on 8443) and CPU. `helios-ctl aethon
   prepare` creates a 256-bit token, stores it privately as
   `/var/lib/helios/aethon/ID.json.pending` (24-hour lifetime) and returns one
   shell line. The line downloads the release pinned in `pkgs/aethon.py`
   (`RELEASE`, `RELEASE_ASSETS`), refuses it unless the SHA-256 matches, enables
   Merlin JFFS scripts and runs `aethon setup --verifier V --replace --start
   --boot /jffs/aethon HELIOS_IP AP_IP:PORT`. HELIOS_IP is HeliOS's `.1` on the
   AP's network. Only the token's SHA-256 verifier appears in the command.
3. `aethon setup` generates the TLS key and a self-signed certificate on the AP,
   installs the agent with a restart loop and a Merlin `services-start` hook,
   and prints the certificate's SHA-256. The owner pastes it into Photosphere;
   `helios-ctl aethon pair` with only `pin` takes the address, port and token
   from the pending file, verifies the pin and survey, and stores the pairing.

To pin a new Aethon release, update `RELEASE` and every `RELEASE_ASSETS` hash
together from the release's `SHA256SUMS`, after `gh attestation verify` passes
for each binary.

Manual pairing (Pair manually) still accepts all four values, for an AP set up
by hand with `aethon setup` (which then prints the token once) or `aethon keygen`.
The token goes over stdin to helios-ctl, never argv. Verification pins the exact
certificate before any Authorization header is transmitted, independently on
every request. There are no proxies, redirects or hostname resolution. The exact
leaf pin is the trust anchor, not public CA/name or certificate-expiration
validation. Re-pair explicitly on renewal.

Key exchange: the client uses the system OpenSSL defaults (Python 3.13 with
OpenSSL 3.6 on the pinned nixpkgs), which offer the hybrid post-quantum group
X25519MLKEM768 first and the classical groups after it, over TLS 1.2 or 1.3. An
agent that supports it (built with aws-lc-rs) negotiates the hybrid group; an
agent built with ring negotiates X25519 or P-256. Post-quantum is never
required, there is no plaintext fallback, and the pin check is unchanged.
`tests/test_aethon.py` (`KeyExchangeGroup`) asserts both outcomes against a
stand-in agent. Python 3.13 cannot report the negotiated group to the client, so
it is not in the pairing diagnostics; an older OpenSSL would silently lose the
hybrid group, which that test catches.

Survey shows model, firmware, interfaces, SSID slots, associated MACs,
AP isolation flags, bridges, VLAN links and carrier as observations,
never an instruction or permission. Missing capability keys mean no writes.
Forget deletes the controller copy and any pending setup; remove `/jffs/aethon`
and its services-start line on the AP too.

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
Manual surveys cache sanitized observations privately for five minutes. Stale or failed surveys are not shown as current associations. Desired SSID mappings are ordinary Hardware state, not AP writes. The controller compares each BSS with consistent bridge/member/tagged-link readback; native VLANs and ambiguous paths remain unknown. Matching topology is not proof of dataplane isolation or persistence. For agents with writes, the survey also stores the AP's grants, confirmed assignments (active, drift or error) and any pending change.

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
a hardware decision. Aethon's local grants and typed plan/stage/confirm with
its independent watchdog now carry this over HTTP (next section); mTLS and
hardware qualification of reconcile are still open.

## Owner-granted writes (alpha)

`pkgs/aethon.py` holds the client and every decision; `helios-ctl aethon
plan|stage|check|confirm|rollback|rename ID` reads a JSON body on stdin and
Photosphere only drives these steps.

| Step | Controller | AP |
|---|---|---|
| plan | Maps the HeliOS network to its VLAN, re-reads capabilities, refuses anything not granted. For an agent without `sharedVlans`, also refuses a VLAN another slot holds (`GET /v1/assignments`). | Previews operations, rollback, associated clients, add-on conflicts and whether the slot joins an existing VLAN bridge. Changes nothing. |
| stage | Plans again and refuses on any conflict, then stages with a 120 s window. Records the transaction privately (`ID.json.change`). | Takes the guest BSS down, moves it onto a tagged VLAN bridge, brings it up, arms its watchdog. |
| check | Confirms, rolls back or waits (below). | Reports the transaction; 404 once its watchdog rolled it back. |
| rollback | Operator's undo. | Restores the slot on its main bridge now. |

Verification uses HeliOS's own Kea lease file: confirm only when a station the
AP lists on that slot (`GET /v1/clients`) holds a lease on the target network's
subnet that was granted or renewed after the stage (Kea's lease start, with five
seconds of slack). A lease from before the move, on another subnet or for
another MAC proves nothing. Only stations the AP lists on the staged slot's own
interface count, so on a shared VLAN a station on the other slot (say the other
band) renewing its lease there never confirms the move. If the AP lists no
stations on the slot, the
operator may explicitly keep the change without verification ("Keep without
checking"); if the AP can't list associations at all, there is nothing to
verify and the change is left to roll back. With five seconds or less left
(the earlier of HeliOS's own deadline, counted from before the stage request,
and the AP's `remainingSeconds`), an unverified change is rolled back. A
refused confirm is followed by a rollback. If nobody is watching, the AP's
watchdog rolls back on its own.

Hardware's rows (`aethon.write_slots`) offer, per unassigned slot, the granted
VLANs that are HeliOS networks; each choice lists `sharedWith`, the other slots
already assigned to it. Agents without `sharedVlans` get only choices nobody
else holds; with it, shared choices stay and Photosphere's preview names the
slots the move joins. An assigned slot still moves only after `aethon unassign`.

Grants stay local to the AP. Photosphere's **AP commands** dialog only writes
the SSH commands for the owner to run (`ssh`, `aethon uplink-proof`, `aethon
grant`/`revoke` for a slot→VLAN pair or `--ssid-name`, `aethon unassign`,
`aethon assignments`) and sends nothing. `aethon_status` gives it `apHome` (the
applied network holding the paired address: its VLAN is the management VLAN
for a first grant, and its `.1` is the `uplink-proof` controller address),
`apNetworks` and `knownSlots` (kept from an old survey). It never includes the
token or pin. Free-text fields (login, uplink) must match
`[A-Za-z0-9._-]{1,32}`, or the command shows a placeholder instead.

Renames check the slot is in the AP's `ssidRename` list and that no move is
pending. HeliOS refuses exactly the SSIDs Aethon's `valid_ssid` refuses
(`src/assign.rs`), so both sides accept identical names. An SSID must:

- be 1–32 bytes of UTF-8;
- not start or end with U+0020 (an ordinary space);
- contain none of: Unicode Cc controls (U+0000–U+001F, U+007F–U+009F), U+00A0,
  U+00AD, U+034F, U+061C, U+115F, U+1160, U+1680, U+17B4, U+17B5,
  U+180B–U+180F, U+2000–U+200F, U+2028–U+202F, U+205F–U+206F, U+3000, U+3164,
  U+E000–U+F8FF, U+FE00–U+FE0E (U+FE0F, the emoji selector, stays allowed),
  U+FEFF, U+FFA0, U+FFF0–U+FFFB, U+1BCA0–U+1BCA3, U+1D173–U+1D17A,
  U+E0000–U+E0FFF (all of plane 14) and U+F0000–U+10FFFF.

The rule is an explicit codepoint table (`SSID_REFUSED` in `pkgs/aethon.py`,
mirrored in Photosphere), not `str.isprintable()`, which rejects unassigned
codepoints and allows some of these. A test checks that Photosphere's copy
matches. Photosphere checks a new name before sending it, and shows these
characters in any SSID an AP reports as `⟨U+XXXX⟩` (and a space at either end
as `⟨U+0020⟩`), because a neighbour can broadcast any name. Every radio on
the AP restarts. HeliOS's desired SSID mappings are keyed by SSID name and are
not renamed with it.

AP requests for writes use a 35 s timeout (Aethon asks for at least 30 s), run
outside HeliOS's global lock with a per-AP lock, and are logged to syslog
without credentials. Errors are the AP's own reason, reduced to one printable
line; 403 means not granted, 409 a state conflict, 429 the 60 s cooldown.

## Physical qualification

Qualified on an original RT-AX88U, Merlin 388.13, in AP mode: the eth0 uplink
independently identified; tagged data VLANs with DHCP, gateway, bidirectional
ARP and IPv6 RA/ND; basic isolation of the native network; detached rollback
survived SSH logout. YazFi conflict detection covers stale DHCP, addresses,
iptables and all ebtables tables. The switch carries the native network and
tagged data VLANs over one cable. Manually configured runtime-only SSID
mappings work, but persistent reconciliation and fail-closed wireless restart
behavior remain unqualified. No switch MAC-based VLAN classification is
supported. These observations do not hardcode VLAN IDs into HeliOS.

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
write request validation, JSON POSTs over the pinned transport, and the
stage/verify/confirm/rollback decisions against a fake agent and lease data. The NixOS VM suite runs
the real FreeRADIUS service with two certificate identities, an unknown
identity, revocation, a simulated TLS AP and a NAS sending client-supplied
VLAN attributes. The VM test is wired into CI. This is not a test of Broadcom
forwarding or radio isolation. Before production, run the VM suite and qualify
the exact hardware in a maintenance window.

## Repeatable offline verification

From a HeliOS checkout, without sudo:

```sh
tests/verify-aethon.sh
tests/verify-aethon.sh --strict --full --vm
tests/verify-aethon.sh --browser
```

The first command checks Python and JavaScript syntax, the focused controller
and enrollment tests, deterministic randomized authorization cases, conservative
VLAN observation, the endpoint allowlist, and synthetic demo
identifiers. Strict mode makes skipped focused tests a failure.
Full mode runs the existing controller regression suite; VM mode builds the
isolated NixOS RADIUS/Aethon test without activation. Browser mode needs
Playwright and installed browsers (see `tests/ci/package.json`); use
`NODE_PATH` for an alternate dependency directory and optionally
`AETHON_BROWSER_ENGINES=chromium` for a smaller smoke run. It binds only to an
ephemeral loopback port and removes its temporary demo and screenshots on exit.
No mode targets the live router, AP or switch.
