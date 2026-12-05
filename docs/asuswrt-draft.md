# Asuswrt AP driver — preview prototype

This branch contains an isolated phase-1 prototype and the shared hidden SSID
setting. It is **not** a managed driver yet: it is not registered as available
in the driver catalog, installed on the router, or invoked by Photosphere
Apply. No remote mutation is implemented. Packaging remains undecided
(see [drivers.md](drivers.md)).

## Try a preview offline

Use a device JSON matching the draft design (SSH endpoint, hostKey, uplink,
ports, ssids with slots, manage). Do not put credentials in it. Capture or
construct a discovery JSON with the fixed NVRAM keys in the Python module.

    python3 pkgs/ap-drivers/asuswrt.py device.json observed.json

Optionally supply --previous with previously applied owned key/value pairs
to see drift. Changes are informational only; all port and Wi-Fi network
assignments remain on the checklist. A paused or released device produces
no automated changes. The hidden key is explicitly marked unverified.

## Read-only hardware survey (only after owner approval)

The prototype can also make a single pinned SSH connection using an
already-provisioned key and a dedicated known_hosts file containing exactly
one confirmed entry. It does not install keys or collect passwords.

    python3 pkgs/ap-drivers/asuswrt.py device.json --read-only \
        --known-hosts /path/to/confirmed-known-hosts \
        --identity /path/to/existing-key > observed.json

The output is a fixed allowlist, encoded in transit to prevent forged record
boundaries; no password keys or password hashes are collected. SSH disables
shared configuration, password authentication, agent use and forwarding.
This development CLI is not a substitute for the proposed isolated helper.
Run only against an authorized AP on a management LAN.

## Gates before live Apply

- Validate firmware identity, AP mode, radio/guest slot discovery, carrier and
  bridge layout against stock and Merlin 388 hardware. Verify closed,
  persistent NVRAM behavior, restart semantics and rollback after reboot.
- Implement the credential-isolated helper, socket authorization and
  configured destination allowlist. Add bootstrap, host-key confirmation,
  encrypted secret handling, pinned reconnect, and host-key-change events.
- Validate device schema in the core, management bridge protection, network
  mapping and actual port groups before allowing any bridge changes. Do not
  infer port order from interface names or arrange multiple live uplinks.
- Implement a transaction that arms independent rollback **before** any
  mutation, checks observed state and reachability, and coordinates router
  confirmation with AP confirmation. Verify failure and reboot scenarios.
- Keep tagged uplinks, Guest Network Pro and Merlin bridge hooks disabled
  until tested. Preserve existing user hook files and keys on release.
- Add Photosphere connect, capability-aware editing, drift resolution and
  Apply preview only after the helper and rollback are ready. No background
  enforcement or live writes from UI page loads.

## Tests

    python3 tests/test_asuswrt_draft.py
    python3 tests/test_helios_ctl.py HeliosCtl.test_hidden_ssid_checklist

No real AP, router or SSH connection is used by these tests.
