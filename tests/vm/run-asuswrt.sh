#!/usr/bin/env bash
# Run the committed draft in Podman and capture diagnostics, including setup failures.
set -uo pipefail
repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd) || exit 1
umask 077
log=$(mktemp "${TMPDIR:-/tmp}/helios-asuswrt-vm-$(date +%Y%m%d-%H%M%S)-XXXXXX.log") || exit 1
printf 'VM test log: %s\n' "$log"
run_vm() {
    local rev
    rev=$(git -C "$repo" rev-parse HEAD) || return
    printf 'Commit: %s\nStarted: %s\n' "$rev" "$(date -Is)"
    podman version || return
    if [[ ! -e /dev/kvm ]]; then
        echo 'Missing /dev/kvm. Run on the Linux host with KVM enabled.'
        return 1
    fi
    git -C "$repo" archive "$rev" | podman run --rm -i \
        --device /dev/kvm --group-add keep-groups --security-opt label=disable \
        --volume helios-asuswrt-vm-nix:/nix \
        --entrypoint /bin/sh docker.io/nixos/nix:latest -ec '
            mkdir -p /tmp/helios
            cd /tmp/helios
            tar -xf -
            exec nix --extra-experimental-features "nix-command flakes" \
                build --option sandbox false --option system-features "kvm nixos-test big-parallel" \
                --no-link -L path:.#vmTests.asuswrt
        '
}
{
    run_vm
    result=$?
    printf 'Finished: %s\nExit status: %d\nLog: %s\n' "$(date -Is)" "$result" "$log"
    exit "$result"
} 2>&1 | tee "$log"
exit $?
