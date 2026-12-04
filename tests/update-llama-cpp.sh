#!/usr/bin/env bash
# Pin Log AI's llama.cpp to a release: pkgs/llama-cpp.json gets the four server images'
# manifest-index digests and the architectures that release knows.
#   tests/update-llama-cpp.sh v1.1.1
# Needs gh (or curl), skopeo, jq. Review the diff, then run the shipped presets once on a
# router (Photosphere → Log AI → Test) before merging.
set -euo pipefail
ver="${1:?usage: $0 <release tag, e.g. v1.1.1>}"
[[ "$ver" =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "expected a release tag like v1.1.1" >&2; exit 1; }
out="$(dirname "$0")/../pkgs/llama-cpp.json"
commit="$(gh api "repos/ggml-org/llama.cpp/commits/$ver" -q .sha)"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
declare -A tag=([cpu]=server [vulkan]=server-vulkan [cuda]=server-cuda [rocm]=server-rocm)
digests="{}"
for b in cpu vulkan cuda rocm; do
  skopeo inspect --raw "docker://ghcr.io/ggml-org/llama.cpp:${tag[$b]}-$ver" > "$tmp/$b.json"
  d="sha256:$(sha256sum < "$tmp/$b.json" | cut -d' ' -f1)"
  digests="$(jq -c --arg b "$b" --arg d "$d" '.[$b] = $d' <<<"$digests")"
done
curl -fsSL "https://raw.githubusercontent.com/ggml-org/llama.cpp/$commit/src/llama-arch.cpp" \
  | awk '/LLM_ARCH_NAMES = \{/,/^\};/' | grep -o '"[^"]*"' | tr -d '"' | grep -v -x unknown | sort -u > "$tmp/archs"
[[ -s "$tmp/archs" ]] || { echo "no architectures found" >&2; exit 1; }
jq --arg v "$ver" --arg c "$commit" --argjson d "$digests" --rawfile a "$tmp/archs" \
  '.version = $v | .commit = $c | .digests = $d | .architectures = ($a | split("\n") | map(select(length > 0)))' "$out" > "$tmp/out"
mv "$tmp/out" "$out"
echo "pinned llama.cpp $ver ($commit): $(jq '.architectures | length' "$out") architectures"
