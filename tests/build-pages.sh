#!/usr/bin/env bash
# Build the static Photosphere demo (UI + mock backend + catalogs, sample data
# only) into a directory, ready for GitHub Pages:
#   tests/build-pages.sh <out-dir>
# The gh-pages branch holds exactly this output. .github/workflows/pages.yml
# refreshes it on every push to main that changes the demo.
set -euo pipefail

out="${1:?usage: $0 <out-dir>}"
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
mkdir -p "$out"

# Real files, not symlinks: Pages serves what's committed
rm -rf "$out/photosphere" "$out/base1"
cp -r "$repo/pkgs/photosphere" "$out/photosphere"
cp -r "$repo/tests/mock/base1" "$out/base1"
# Photosphere inside a stand-in for Cockpit's shell, as it looks on a router
cp "$repo/tests/mock/shell.html" "$out/shell.html"
for f in networks profiles services logwatch-models logwatch-mutes drivers firewall-catalog discovery-relay; do
  cp "$repo/pkgs/$f.json" "$out/$f.json"
done

# Say clearly that this is a demo with made-up data: a strip across the top
# (the bottom belongs to the phone tab bar). On its own page Photosphere shows
# it too, unless it is inside the shell, which already does.
banner='<div id="demo-banner" style="padding:6px 12px;font:13px system-ui,sans-serif;text-align:center;background:#f2a600;color:#1b1b1b">HeliOS demo · everything here is sample data and nothing is saved · <a href="https://github.com/helios-router/helios" style="color:inherit">source</a></div>'
python3 - "$out" "$banner" <<'PY'
import sys
out, banner = sys.argv[1], sys.argv[2]
shell = open(f"{out}/shell.html").read()
assert '<div id="demo-slot"></div>' in shell
open(f"{out}/shell.html", "w").write(shell.replace('<div id="demo-slot"></div>', banner, 1))
page = open(f"{out}/photosphere/index.html").read()
if 'id="demo-banner"' not in page:
    page = page.replace("<body>", "<body>\n" + banner + '\n<script>if (window.top !== window) document.getElementById("demo-banner").remove();</script>', 1)
open(f"{out}/photosphere/index.html", "w").write(page)
PY

# Landing page → the demo; no Jekyll processing
cat > "$out/index.html" <<'HTML'
<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>HeliOS demo</title>
<meta http-equiv="refresh" content="0; url=shell.html#overview">
</head><body><p><a href="shell.html#overview">Open the HeliOS demo</a></p></body></html>
HTML
touch "$out/.nojekyll"
cat > "$out/README.md" <<'MD'
# HeliOS demo (GitHub Pages)

The Photosphere web UI running against a mock backend with sample data, so
anyone can click through it. Built by `tests/build-pages.sh` from the main
branch by .github/workflows/pages.yml; don't edit this branch by hand.
MD
echo "Built demo in $out"
