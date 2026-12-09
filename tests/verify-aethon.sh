#!/usr/bin/env bash
# Local-only verification. No sudo, router/AP access, deployment or live configuration.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
usage() {
  echo "Usage: $0 [--full] [--vm] [--browser] [--strict]"
  echo "Default: focused unit, adversarial, demo privacy and syntax tests."
  echo "--full: all controller tests (requires local sockets and test dependencies)."
  echo "--vm: build the isolated NixOS Aethon VM test (requires Nix/KVM)."
  echo "--browser: run browser checks against a temporary loopback-only demo."
  echo "--strict: fail if focused tests report any skips."
}
full=0 vm=0 browser=0 strict=0
for arg in "$@"; do
  case "$arg" in
    --full) full=1 ;;
    --vm) vm=1 ;;
    --browser) browser=1 ;;
    --strict) strict=1 ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; exit 2 ;;
  esac
done
for dep in python3 openssl node; do
  command -v "$dep" >/dev/null || { echo "Missing prerequisite: $dep" >&2; exit 2; }
done
work=$(mktemp -d)
pid=""
cleanup() {
  if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
  rm -rf -- "$work"
}
trap cleanup EXIT
export PYTHONPYCACHEPREFIX="$work/pycache"
echo "== Python and JavaScript syntax =="
python3 -m py_compile pkgs/aethon.py pkgs/radius-policy.py pkgs/helios-ctl.py tests/test_aethon.py tests/test_aethon_invariants.py
for file in pkgs/photosphere/photosphere.js tests/mock/base1/cockpit.js tests/browsers.cjs; do node --check "$file"; done
echo "== Focused tests =="
python3 tests/test_aethon.py -v 2>&1 | tee "$work/focused.log"
python3 tests/test_aethon_invariants.py -v
if (( strict )) && grep -Eq 'skipped=[1-9]' "$work/focused.log"; then
  echo "Strict mode: focused tests were skipped." >&2
  exit 1
fi
if (( full )); then
  python3 tests/test_helios_ctl.py
fi
if (( vm )); then
  command -v nix >/dev/null || { echo "Nix is required for --vm" >&2; exit 2; }
  nix build .#vmTests.aethon --print-build-logs --no-link
fi
if (( browser )); then
  # Allocate an ephemeral port on loopback and serve only the demo tree.
  # Start a one-process temporary server rather than the live Cockpit instance.
  mkdir -p "$work/web"
  ln -s "$PWD/pkgs/photosphere" "$work/web/photosphere"
  ln -s "$PWD/tests/mock/base1" "$work/web/base1"
  for catalog in networks profiles services logwatch-models logwatch-mutes drivers firewall-catalog; do
    ln -s "$PWD/pkgs/$catalog.json" "$work/web/$catalog.json"
  done
  python3 - "$work" >"$work/demo.log" 2>&1 <<'PYSERVER' &
import functools, http.server, pathlib, sys
root = pathlib.Path(sys.argv[1])
handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=root / "web")
with http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler) as server:
    (root / "port").write_text(str(server.server_port))
    server.serve_forever()
PYSERVER
  pid=$!
  for _ in {1..30}; do
    [[ -s "$work/port" ]] && break
    kill -0 "$pid"
    sleep 0.2
  done
  [[ -s "$work/port" ]] || { echo "Demo server failed to start" >&2; exit 1; }
  port=$(cat "$work/port")
  NODE_PATH="${NODE_PATH:-$PWD/tests/ci/node_modules}" node tests/browsers.cjs "http://127.0.0.1:$port/photosphere/index.html" "$work/shots" "${AETHON_BROWSER_ENGINES:-firefox,webkit,chromium}"
fi
echo "Requested checks completed; see any skips above."
