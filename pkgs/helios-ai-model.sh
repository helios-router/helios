# Download the Log AI model into /var/lib/llm (helios-ai-model.service).
#
# Environment (set by modules/discovery.nix):
#   MODEL_URL       where to download it from (http or https)
#   MODEL_PATH      where it goes, directly in /var/lib/llm
#   MODEL_SHA256    the pinned sha256 the file must have
#   MODEL_BYTES     its size, for progress and the free-space check (0 = unknown)
#   STATE_DIRECTORY systemd's StateDirectory: remembers which files were verified
#
# Already there and verified: exits at once. A file whose hash doesn't match is
# downloaded again. The download goes to a dot-file next to the model (resumed
# after a failure), is checked, then renamed into place: llama.cpp never sees a
# partial or wrong model. Owner root, group llm, mode 0640.
set -euo pipefail
umask 077

dir=$(dirname "$MODEL_PATH")
file=$(basename "$MODEL_PATH")
part="$dir/.$file.part"
stamp="$STATE_DIRECTORY/$file.verified"
mb() { echo $(( $1 / 1048576 )); }
# Size, mtime and inode: a stamp only vouches for the exact file it was written for
signature() { echo "$MODEL_SHA256 $(stat -c '%s %Y %i' "$1")"; }
install_model() {
  chown root:llm "$1"
  chmod 0640 "$1"
}

if [[ -f "$MODEL_PATH" ]]; then
  if [[ -f "$stamp" && "$(cat "$stamp")" == "$(signature "$MODEL_PATH")" ]]; then
    echo "$file is in place and verified."
    exit 0
  fi
  echo "Checking the sha256 of the $file already in $dir..."
  if [[ "$(sha256sum "$MODEL_PATH" | cut -d' ' -f1)" == "$MODEL_SHA256" ]]; then
    install_model "$MODEL_PATH"
    signature "$MODEL_PATH" > "$stamp"
    echo "$file is in place and verified."
    exit 0
  fi
  echo "$file doesn't match the pinned sha256: downloading it again." >&2
fi

if (( MODEL_BYTES > 0 )); then
  have=$(stat -c %s "$part" 2>/dev/null || echo 0)
  free=$(( $(df --output=avail -B1 "$dir" | tail -n 1) ))
  if (( free + have < MODEL_BYTES + 536870912 )); then
    echo "Not enough space in $dir: $file needs $(mb "$MODEL_BYTES") MB plus 512 MB spare, $(mb "$free") MB free." >&2
    exit 1
  fi
  total=" of $(mb "$MODEL_BYTES") MB"
else
  total=""
fi

# Download (or carry on with) $part. --speed-*: give up on a stalled connection
# (systemd tries again with a growing delay). Progress goes to the journal.
download() {
  curl --fail --location --silent --show-error \
    --proto '=http,https' --proto-redir '=http,https' \
    --connect-timeout 30 --speed-limit 1024 --speed-time 120 \
    --retry 3 --retry-delay 10 "$@" --output "$part" "$MODEL_URL" &
  pid=$!
  trap 'kill "$pid" 2>/dev/null || true' EXIT
  local seconds=0
  while sleep 1 && kill -0 "$pid" 2>/dev/null; do
    if (( ++seconds % 30 == 0 )) && [[ -f "$part" ]]; then
      echo "$(mb "$(stat -c %s "$part")") MB$total downloaded"
    fi
  done
  local rc=0
  wait "$pid" || rc=$?
  trap - EXIT
  return "$rc"
}

echo "Downloading $file from $MODEL_URL"
if (( MODEL_BYTES > 0 )) && [[ "$(stat -c %s "$part" 2>/dev/null)" == "$MODEL_BYTES" ]]; then
  echo "An earlier attempt already downloaded all of it."
elif [[ -s "$part" ]]; then
  echo "Carrying on from the $(mb "$(stat -c %s "$part")") MB an earlier attempt downloaded."
  rc=0
  download --continue-at - || rc=$?
  # 33/36: the server can't resume (no byte ranges); 22: it refused the range (a
  # 416 for a partial file that doesn't fit the file there now): start from scratch
  if (( rc == 22 || rc == 33 || rc == 36 )); then
    echo "Couldn't carry on with the earlier download; starting again." >&2
    rm -f "$part"
    download
  elif (( rc != 0 )); then
    exit "$rc"
  fi
else
  download
fi

echo "Download finished; checking its sha256..."
got=$(sha256sum "$part" | cut -d' ' -f1)
if [[ "$got" != "$MODEL_SHA256" ]]; then
  rm -f "$part"
  echo "Checksum mismatch: got $got, expected $MODEL_SHA256. Deleted the download; it will be tried again." >&2
  exit 1
fi
install_model "$part"
sync "$part"
mv -f "$part" "$MODEL_PATH"
sync "$dir"
signature "$MODEL_PATH" > "$stamp"
echo "$file is in place and verified ($(mb "$(stat -c %s "$MODEL_PATH")") MB)."
