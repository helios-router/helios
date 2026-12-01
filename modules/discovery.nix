# Discovery: AI log triage (Photosphere → Log AI).
# AI log triage ("logwatch"): a local LLM reads journal warnings on a timer and
# sends anything worrying as a notification (urgent → flare, notable → aurora).
#
# Settings: state.json "logwatch" (Photosphere → Advanced → AI log triage) over
# the defaults in pkgs/logwatch-models.json; site.nix's helios.logwatch.* sets
# the backend/model when Photosphere leaves them on "site".
#
# It must never hurt routing:
#  - runs in helios-ai.slice: low CPU/IO weight, memory capped, first to be
#    killed under memory pressure (systemd-oomd + OOMScoreAdjust)
#  - the model is loaded only for each run (unless keepLoaded)
#  - helios-ai-guard checks CPU/memory pressure every minute and pauses the
#    whole thing for a few hours when the router is struggling
{ config, lib, pkgs, ... }:

let
  cfg = config.helios;
  lw = cfg.logwatch;
  sw = cfg.solarWind;
  catalog = lib.importJSON ../pkgs/logwatch-models.json;
  st = lib.recursiveUpdate catalog.defaults (cfg.state.logwatch or { });
  backend = cfg.internal.logwatchBackend;
  local = backend != "remote";
  # Upstream GHCR manifest indexes for server, server-cuda, server-vulkan and server-rocm.
  llamaDigest = {
    cpu = "sha256:11db9939fa0e13f9710791550f6f1b9601ebb9a4c70d63b6aae828d69bb82e6f";
    cuda = "sha256:4e6f259ed676341a95570fec504ca9d7402ae3fd265c3470afe7f7261112d0bb";
    vulkan = "sha256:7c03885f657cc7a4bdf0202f57fde8d5419ab3f1ce409a3a2d631cd689778660";
    rocm = "sha256:065824e1f5f3f8f259d00f58fcac84c4361cdee1453a6a89d198464e8b2fcc97";
  }.${backend};
  llamaImage = "ghcr.io/ggml-org/llama.cpp@${llamaDigest}";
  podman = lib.getExe config.virtualisation.podman.package;
  nvidiaToolkit = backend == "cuda" && config.hardware.nvidia-container-toolkit.enable;
  preset = catalog.presets.${st.model} or null;
  # Presets live in /var/lib/llm (helios-ctl downloads and verifies them);
  # "custom" uses customPath; "site" keeps site.nix's helios.logwatch.model.
  modelPath = if preset != null then "/var/lib/llm/${preset.file}"
    else if st.model == "custom" && st.customPath != null then st.customPath else lw.model;
  memoryMB = if st.memoryMB != null then st.memoryMB else if preset != null then preset.ramMB else 2560;
  llmUrl = if local then "http://127.0.0.1:8090" else lw.remoteUrl;
  ctl = "${cfg.internal.helios-ctl}/bin/helios-ctl";

  # Lines matching these regexes are dropped before anything else
  noise = [
    "kernel: .*ACPI.*"
    "kernel: .*Spectre.*"
    "avahi-daemon.*: .*"
    "systemd\\[1\\]: .*Configuration file .* is marked executable"
  ];
  # Lines matching these always alert immediately (flare) — no AI involved
  critical = [
    "I/O error" "EXT4-fs error" "Buffer I/O" "SMART" "Out of memory" "oom-kill"
    "segfault" "general protection" "Machine Check" "mce:"
    "trunk0: Link is Down" "r8152.*disconnect" "USB disconnect"
    "nftables.*(error|failed)" "kea-dhcp4.*(ERROR|FATAL)"
    "Failed to start" "entered failed state"
    "Accepted (password|publickey) for"          # any successful SSH login
    "heliopause-trap: "                          # LAN device probing the router's admin ports
  ];
  toFile = name: lines: pkgs.writeText name (lib.concatStringsSep "\n" lines + "\n");

  logwatch = pkgs.writeShellApplication {
    name = "logwatch";
    runtimeInputs = with pkgs; [ jq curl gnugrep gnused gawk coreutils inetutils ];
    text = builtins.readFile ../pkgs/logwatch.sh;
  };
  logwatchTag = builtins.substring 0 16 (builtins.hashString "sha256" (toString logwatch));
  logwatchImage = "localhost/helios-logwatch:${logwatchTag}";
  logwatchImageFile = pkgs.dockerTools.buildLayeredImage {
    name = "localhost/helios-logwatch";
    tag = logwatchTag;
    contents = [ pkgs.cacert ];
    config.Env = [ "SSL_CERT_FILE=/etc/ssl/certs/ca-bundle.crt" ];
    config.Entrypoint = [ (lib.getExe logwatch) ];
  };
  runLlama = pkgs.writeShellApplication {
    name = "helios-run-llama";
    runtimeInputs = [ pkgs.coreutils config.virtualisation.podman.package ];
    text = ''
      devices=()
      ${lib.optionalString (lib.elem backend [ "vulkan" "rocm" ]) ''
        shopt -s nullglob
        render_nodes=(/dev/dri/renderD*)
        if (( ''${#render_nodes[@]} == 0 )); then
          echo "The ${backend} backend needs a GPU render node at /dev/dri/renderD*." >&2
          exit 1
        fi
        for device in "''${render_nodes[@]}" ${lib.optionalString (backend == "rocm") "/dev/kfd"}; do
          if [[ ! -c "$device" ]]; then
            echo "The ${backend} backend needs $device." >&2
            exit 1
          fi
          devices+=(--device "$device" --group-add "$(stat -c %g "$device")")
        done
      ''}
      ${lib.optionalString (backend == "cuda") ''
        devices+=(--device nvidia.com/gpu=all)
      ''}
      exec podman run --rm --replace --name helios-llama --pull=never \
        --network=host --cgroups=disabled --read-only --cap-drop=all \
        --security-opt=no-new-privileges --user "$(id -u llm):$(id -g llm)" \
        "''${devices[@]}" --volume ${lib.escapeShellArg "${modelPath}:/model.gguf:ro"} \
        ${llamaImage} --model /model.gguf --host 127.0.0.1 --port 8090 \
        --jinja -c 4096 -t ${toString st.threads} --parallel 1 ${lib.optionalString (backend != "cpu") "-ngl 99"}
    '';
  };
  runLogwatch = pkgs.writeShellApplication {
    name = "helios-run-logwatch";
    runtimeInputs = [ pkgs.coreutils pkgs.systemd config.virtualisation.podman.package ];
    text = ''
      cursor="$STATE_DIR/journal.cursor"
      if [[ ! -s "$cursor" ]]; then
        journalctl -n 0 --cursor-file="$cursor" >/dev/null
        exit 0
      fi

      if ! podman image exists ${logwatchImage}; then
        podman load --input ${logwatchImageFile}
      fi

      worker="$STATE_DIR/worker"
      mkdir -p "$worker"
      if [[ -f "$STATE_DIR/seen.tsv" && ! -e "$worker/seen.tsv" ]]; then
        cp "$STATE_DIR/seen.tsv" "$worker/seen.tsv"
      fi

      # Keep the host cursor outside the container. A failed Podman start leaves
      # the batch available for the next timer run.
      next_cursor=$(mktemp "$STATE_DIR/cursor.XXXXXX")
      trap 'rm -f "$next_cursor"' EXIT
      cp "$cursor" "$next_cursor"
      # Only pass new warning records, with no host journal mount.
      credentials=()
      if [[ -n "''${CREDENTIALS_DIRECTORY:-}" ]]; then
        credentials=(--volume "$CREDENTIALS_DIRECTORY:/credentials:ro" --env CREDENTIALS_DIRECTORY=/credentials)
      fi
      journalctl -p warning --cursor-file="$next_cursor" -o json --no-pager |
        podman run --rm --interactive --name helios-logwatch --replace --pull=never \
          --network=host --uts=host --cgroups=disabled --read-only --cap-drop=all \
          --security-opt=no-new-privileges \
          --env STATE_DIR=/work --env LLM_URL --env NOISE_FILE --env CRITICAL_FILE \
          --env NTFY_BASE --env TOPIC_FLARE --env TOPIC_AURORA --env MAX_LINES \
          --volume "$worker:/work" --volume "$NOISE_FILE:$NOISE_FILE:ro" \
          --volume "$CRITICAL_FILE:$CRITICAL_FILE:ro" "''${credentials[@]}" ${logwatchImage}
      mv "$next_cursor" "$cursor"
    '';
  };
in
lib.mkMerge [
# Always: a preset can be downloaded before logwatch is switched on. llama-cpp runs as this
# fixed account instead of a DynamicUser, so the models can be its own (0400 files) and
# nobody else's. The folder is root's with group llm (0750): llama-cpp can read it but not
# write it, and systemd-tmpfiles can still fix a root-owned model someone copied in (it
# won't step from a folder an ordinary account owns to a root-owned file inside it).
# z only touches what already exists.
{
  users.users.llm = { isSystemUser = true; group = "llm"; };
  users.groups.llm = { };
  systemd.tmpfiles.rules = [
    "z /var/lib/llm 0750 root llm -"
    "z /var/lib/llm/*.gguf 0400 llm llm -"
  ];
}
(lib.mkIf (cfg.internal.on "logwatch") {
  # helios-ctl only accepts these; this catches a hand-edited state.json
  assertions = [{
    assertion = st.model != "custom" || st.customPath == null
      || builtins.match "/var/lib/llm/[A-Za-z0-9_-][A-Za-z0-9._-]*[.]gguf" st.customPath != null;
    message = "state.json logwatch: customPath must be a .gguf file directly in /var/lib/llm";
  } {
    assertion = !local || !config.services.llama-cpp.enable;
    message = "HeliOS Log AI runs llama.cpp in Podman. Remove the native services.llama-cpp.enable setting.";
  }];
  hardware.graphics.enable = lib.mkIf (lib.elem backend [ "vulkan" "rocm" ]) true;
  hardware.nvidia-container-toolkit.enable = lib.mkIf (backend == "cuda"
    && (config.hardware.nvidia.datacenter.enable || lib.elem "nvidia" config.services.xserver.videoDrivers))
    (lib.mkDefault true);
  # Pull outside the inference unit, whose cgroup allows only loopback.
  systemd.services.llama-cpp-image = lib.mkIf local {
    description = "Cache the llama.cpp ${backend} image";
    after = [ "network-online.target" ];
    wants = [ "network-online.target" ];
    unitConfig.ConditionPathExists = modelPath;
    serviceConfig = {
      Type = "oneshot";
      Slice = "helios-ai.slice";
      Nice = 19;
      ExecCondition = "${ctl} logwatch-guard --check";
      TimeoutStartSec = "15min";
    };
    script = ''
      if ! ${podman} image exists ${llamaImage}; then
        ${podman} pull ${llamaImage}
      fi
    '';
  };
  # Everything AI shares one low-priority slice with a memory ceiling
  systemd.slices.helios-ai = {
    description = "HeliOS AI log triage (lowest priority)";
    sliceConfig = {
      CPUWeight = 10;                  # default is 100: routing always wins
      IOWeight = 10;
      MemoryHigh = "${toString (memoryMB * 9 / 10)}M";   # reclaim/throttle before the hard cap
      MemoryMax = "${toString (memoryMB + 256)}M";
      ManagedOOMMemoryPressure = "kill";                 # systemd-oomd kills here first
      ManagedOOMMemoryPressureLimit = "60%";
    };
  };
  systemd.services.llama-cpp = lib.mkIf local {
    # On demand: started by each logwatch run, stopped after it (unless keepLoaded)
    wantedBy = lib.optional st.keepLoaded "multi-user.target";
    requires = [ "llama-cpp-image.service" ];
    after = [ "llama-cpp-image.service" ] ++ lib.optional nvidiaToolkit "nvidia-container-toolkit-cdi-generator.service";
    wants = lib.optional nvidiaToolkit "nvidia-container-toolkit-cdi-generator.service";
    serviceConfig = {
      Slice = "helios-ai.slice";
      # Podman leaves the container in this cgroup. The model process runs as llm.
      IPAddressDeny = "any";
      IPAddressAllow = "localhost";
      CPUQuota = "${toString st.cpuPercent}%";
      Nice = 19;
      OOMScoreAdjust = 900;
      Restart = lib.mkIf st.keepLoaded "on-failure";
      RestartSec = lib.mkIf st.keepLoaded "10s";
      ExecCondition = "${ctl} logwatch-guard --check";
      ExecStart = lib.getExe runLlama;
      ExecStopPost = "${podman} rm --force --ignore helios-llama";
    };
    unitConfig.ConditionPathExists = modelPath;          # no model yet: don't crash-loop
  };

  systemd.services.logwatch = {
    description = "HeliOS AI triage of journal warnings";
    # A timer job that waits up to 3 minutes for the model: a rebuild must not
    # restart it and sit waiting (the next timer run picks up the new version)
    restartIfChanged = false;
    # No model downloaded yet (Photosphere → Advanced → Log AI): skip, like llama-cpp
    unitConfig.ConditionPathExists = lib.mkIf local modelPath;
    after = lib.optional local "llama-cpp.service" ++ [ "network-online.target" ];
    wants = [ "network-online.target" ] ++ lib.optional local "llama-cpp.service";
    environment = {
      STATE_DIR = "/var/lib/logwatch";
      LLM_URL = llmUrl;
      NOISE_FILE = toString (toFile "logwatch-noise" noise);
      CRITICAL_FILE = toString (toFile "logwatch-critical" critical);
      NTFY_BASE = if cfg.internal.on "notifications" then cfg.internal.solarWindUrl else "";
      TOPIC_FLARE = sw.topics.flare;
      TOPIC_AURORA = sw.topics.aurora;
      MAX_LINES = "60";
    };
    serviceConfig = {
      Type = "oneshot";
      Slice = "helios-ai.slice";
      ExecCondition = "+${ctl} logwatch-guard --check";
      # Wait (up to 3 min) for the model to load when it's started on demand
      ExecStartPre = lib.mkIf local "${pkgs.bash}/bin/bash -c 'for i in $(seq 90); do ${pkgs.curl}/bin/curl -fsS -m 2 ${llmUrl}/health >/dev/null 2>&1 && exit 0; sleep 2; done; echo model did not load; exit 1'";
      ExecStart = lib.getExe runLogwatch;
      ExecStopPost = lib.mkIf (local && !st.keepLoaded) "+${pkgs.systemd}/bin/systemctl stop llama-cpp.service";
      StateDirectory = "logwatch";
      StateDirectoryMode = "0700";
      # Pass the publish token via a read-only systemd credential mount.
      LoadCredential = lib.mkIf (cfg.internal.on "notifications") [ "ntfy-token:${cfg.internal.solarWindTokenFile}" ];
      Nice = 10;
    };
  };
  systemd.timers.logwatch = {
    wantedBy = [ "timers.target" ];
    timerConfig = { OnBootSec = "5min"; OnUnitActiveSec = "${toString st.interval}min"; Persistent = true; };
  };

  # The guard: pauses AI triage when routing is short of CPU or memory
  systemd.services.helios-ai-guard = {
    description = "HeliOS: pause AI log triage when the router is busy";
    serviceConfig = { Type = "oneshot"; ExecStart = "${ctl} logwatch-guard"; };
  };
  systemd.timers.helios-ai-guard = lib.mkIf st.guard.enabled {
    wantedBy = [ "timers.target" ];
    timerConfig = { OnBootSec = "2min"; OnUnitActiveSec = "1min"; AccuracySec = "10s"; };
  };
})
]
