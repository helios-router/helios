# Discovery: AI log triage (Photosphere → Log AI).
# AI log triage ("logwatch"): a local LLM reads journal warnings on a timer and
# sends anything worrying as a notification (urgent → flare, notable → aurora).
#
# Settings: state.json "logwatch" (Photosphere → System → Log AI) over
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
  # Upstream GHCR manifest indexes for server, server-cuda, server-vulkan and server-rocm,
  # pinned to one llama.cpp release in pkgs/llama-cpp.json (tests/update-llama-cpp.sh)
  llamaCpp = lib.importJSON ../pkgs/llama-cpp.json;
  llamaDigest = llamaCpp.digests.${backend};
  llamaImage = "ghcr.io/ggml-org/llama.cpp@${llamaDigest}";
  podman = lib.getExe config.virtualisation.podman.package;
  nvidiaToolkit = backend == "cuda" && config.hardware.nvidia-container-toolkit.enable;
  preset = catalog.presets.${st.model} or null;
  # Presets live in /var/lib/llm (helios-ctl downloads and verifies them);
  # "custom" uses customPath; "site" keeps site.nix's helios.logwatch.model.
  modelPath = if preset != null then "/var/lib/llm/${preset.file}"
    else if st.model == "custom" && st.customPath != null then st.customPath else lw.model;
  # A GPU backend needs more of the router's RAM than the model's own estimate (ramMB:
  # file + KV cache): the GPU driver and its shader compiler, and the weights held in
  # memory while they're uploaded. Measured on an 8 GB, 4-core router with an Intel GPU
  # (i915, Vulkan): 3.7 GB peak for the small preset's 2.5 GB. It's a ceiling, not a
  # reservation: a discrete GPU keeps the weights in its own memory and uses less.
  gpuOverheadMB = if local && backend != "cpu" then 1536 else 0;
  # A model added from a link records its own estimate (customRamMB, from its GGUF header)
  customRamMB = if st.model == "custom" && builtins.isInt (st.customRamMB or null)
    && st.customRamMB >= 256 && st.customRamMB <= 262144 then st.customRamMB else null;
  memoryMB = if st.memoryMB != null then st.memoryMB
    else (if preset != null then preset.ramMB else if customRamMB != null then customRamMB else 2560) + gpuOverheadMB;
  llmUrl = if local then "http://127.0.0.1:8090" else lw.remoteUrl;
  ctl = "${cfg.internal.helios-ctl}/bin/helios-ctl";
  systemctl = "${pkgs.systemd}/bin/systemctl";
  # The daily summary (helios-ctl logwatch-digest): site.nix helios.logwatch.digest.*, then
  # state.json logwatch.digest (Photosphere → Log AI). Only enabled and time shape units;
  # helios-ctl reads the rest (notify, maxTokens, thinking, digestPrompt) each run.
  digest = (catalog.defaults.digest // lib.filterAttrs (_: v: v != null) { enabled = lw.digest.enable; time = lw.digest.time; })
    // (if builtins.isAttrs (cfg.state.logwatch.digest or null) then cfg.state.logwatch.digest else { });
  digestTimeOk = builtins.isString digest.time && builtins.match "([01][0-9]|2[0-3]):[0-5][0-9]" digest.time != null;
  digestOn = (digest.enabled or true) == true;
  # The model is stopped after a run unless the other one (logwatch or the summary) is using it
  # (A oneshot that's running is "activating", which is-active doesn't count: check the state.)
  busy = unit: "case $(${systemctl} show -P ActiveState ${unit}) in active|activating|deactivating) true ;; *) false ;; esac";
  stopLlama = other: "+${pkgs.bash}/bin/bash -c '${busy other} || ${systemctl} stop llama-cpp.service'";

  # helios-ai-model.service downloads the model at runtime (into /var/lib/llm, not the
  # Nix store: a 2-10 GB blob there would be copied by every build, closure copy and
  # installer, and kept by every generation). Source: helios.logwatch.fetch.*, else the
  # selected preset on Hugging Face.
  fetchUrl = if lw.fetch.url != null then lw.fetch.url
    else if preset != null then "${catalog.baseUrl}/${preset.repo}/resolve/main/${preset.file}" else null;
  fetchSha256 = if lw.fetch.sha256 != null then lw.fetch.sha256
    else if preset != null then preset.sha256 else null;
  # The size is only known for an unchanged preset file
  fetchBytes = if preset != null && fetchSha256 == preset.sha256 then preset.bytes else 0;
  fetchOn = local && lw.fetch.enable && fetchUrl != null;
  fetchModel = pkgs.writeShellApplication {
    name = "helios-ai-model";
    runtimeInputs = with pkgs; [ coreutils curl ];
    text = builtins.readFile ../pkgs/helios-ai-model.sh;
  };

  # What logwatch does with a line before the model sees it (pkgs/logwatch-mutes.json):
  # severe lines go to Flare at once; mutes drop a line or send it to Aurora; watch lines
  # skip the model but go through the warm-up. The user's mutes (state.json
  # logwatch.mutes, logwatch.disabledMutes) apply from the next run: helios-run-logwatch
  # asks helios-ctl for the list each time. The list built here is the fallback.
  mutes = import ../pkgs/logwatch-mutes.nix { inherit lib; };
  lwState = cfg.state.logwatch or { };
  userMutes = mutes.userMutes lwState;
  warmup = if builtins.isAttrs st.warmup then st.warmup else catalog.defaults.warmup;  # (asserted below)
  toFile = name: lines: pkgs.writeText name (lib.concatStringsSep "\n" lines + "\n");
  # The model's instructions: state.json logwatch.prompt (Photosphere → Log AI), else the
  # default in pkgs/logwatch-models.json. Same checks as helios-ctl (lw_prompt_problem);
  # a bad one is ignored with a warning. logwatch.sh adds the fixed part.
  promptProblem = v:
    if v == null then null
    else if !builtins.isString v then "prompt must be text"
    else if builtins.stringLength (lib.trim v) < 20 || builtins.stringLength (lib.trim v) > 2000 then "prompt must be 20 to 2000 characters"
    else if builtins.match "[ -~]*" (builtins.replaceStrings [ "\n" "\t" ] [ "" "" ] (lib.trim v)) == null then "prompt must be plain ASCII text (line breaks and tabs allowed)"
    else null;
  promptFile = pkgs.writeText "logwatch-prompt.txt"
    (if (st.prompt or null) != null && promptProblem st.prompt == null then lib.trim st.prompt else catalog.prompt);
  mutesFile = pkgs.writeText "logwatch-mutes.tsv" (mutes.tsv (mutes.effective lwState));
  # Where a Flare's Mute button opens Photosphere: the passkey gate when it's on, else
  # Cockpit on the router's own name (an admin sign-in either way)
  photosphereUrl = if lw.photosphereUrl != null then lw.photosphereUrl
    else if cfg.internal.on "gate" then cfg.internal.gate.url
    else "https://${cfg.hostName}.${cfg.domain}:9090";

  logwatch = pkgs.writeShellApplication {
    name = "logwatch";
    runtimeInputs = with pkgs; [ jq curl gnugrep gnused gawk coreutils inetutils ];
    text = ''
      LOGWATCH_FILTER=${../pkgs/logwatch-filter.jq}
      LOGWATCH_AWK=${../pkgs/logwatch.awk}
    '' + builtins.readFile ../pkgs/logwatch.sh;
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
      # With a GPU, --load-mode none (no mmap; this llama.cpp has no --no-mmap, and
      # rejects it): the weights live only in the GPU's buffers. Mapped (auto), the
      # file stayed in memory as well, and on an integrated GPU (which uses system RAM)
      # that held the model twice: ~4 GB for the 1.8 GB default, over its cap.
      exec podman run --rm --replace --name helios-llama --pull=never \
        --network=host --cgroups=disabled --read-only --cap-drop=all \
        --security-opt=no-new-privileges --user "$(id -u llm):$(id -g llm)" \
        "''${devices[@]}" --volume ${lib.escapeShellArg "${modelPath}:/model.gguf:ro"} \
        ${llamaImage} --model /model.gguf --host 127.0.0.1 --port 8090 \
        --jinja -c 4096 -t ${toString st.threads} --parallel 1 ${lib.optionalString (backend != "cpu") "-ngl 99 --load-mode none"}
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
      # This run's mutes: state.json as it is now (no rebuild needed after a Mute), or
      # the list from the last rebuild if helios-ctl can't say
      if ${ctl} logwatch-mutes --tsv > "$worker/mutes.tsv.new"; then
        mv "$worker/mutes.tsv.new" "$worker/mutes.tsv"
      else
        echo "helios-ctl logwatch-mutes failed; using the mutes from the last rebuild" >&2
        cp "$MUTES_FILE" "$worker/mutes.tsv"
      fi

      # Keep the host cursor outside the container. A failed Podman start leaves
      # the batch available for the next timer run.
      next_cursor=$(mktemp "$STATE_DIR/cursor.XXXXXX")
      # Outside the worker dir, which the container can write: mounted read-only
      batch="$STATE_DIR/batch.json"
      trap 'rm -f "$next_cursor" "$batch"' EXIT
      cp "$cursor" "$next_cursor"
      # Only pass new warning records, with no host journal mount.
      credentials=()
      if [[ -n "''${CREDENTIALS_DIRECTORY:-}" ]]; then
        credentials=(--volume "$CREDENTIALS_DIRECTORY:/credentials:ro" --env CREDENTIALS_DIRECTORY=/credentials)
      fi
      # A file, not a pipe into the container: conmon writes a container's stdin without
      # blocking and drops what doesn't fit ("Failed to write container stdin")
      rm -f "$batch"
      (umask 077; journalctl -p warning --cursor-file="$next_cursor" -o json --no-pager > "$batch")
      podman run --rm --name helios-logwatch --replace --pull=never \
          --volume "$batch:/batch.json:ro" --env LOGWATCH_INPUT=/batch.json \
          --network=host --uts=host --cgroups=disabled --read-only --cap-drop=all \
          --security-opt=no-new-privileges \
          --env STATE_DIR=/work --env LLM_URL --env MUTES_FILE=/work/mutes.tsv --env SEVERE_FILE --env WATCH_FILE \
          --env NTFY_BASE --env TOPIC_FLARE --env TOPIC_AURORA --env MAX_LINES --env MUTE_URL \
          --env WARMUP --env WARMUP_WINDOW --env WARMUP_COUNT --env WARMUP_RUNS --env WARMUP_GROWTH \
          --env SHADOW --env MODEL_NAME --env PROMPT_FILE --volume "$PROMPT_FILE:$PROMPT_FILE:ro" \
          --env DAY="$(date +%F)" --env HOUR="$(date +%-H)" --env MOD="$(( $(date +%-H) * 60 + $(date +%-M) ))" \
          --volume "$worker:/work" --volume "$SEVERE_FILE:$SEVERE_FILE:ro" \
          --volume "$WATCH_FILE:$WATCH_FILE:ro" "''${credentials[@]}" ${logwatchImage}
      mv "$next_cursor" "$cursor"
      rm -f "$batch"
    '';
  };
in
lib.mkMerge [
# Always: a preset can be downloaded before logwatch is switched on. llama-cpp runs as this
# fixed account instead of a DynamicUser, so only it (and root) can read the models. Folder
# and models are root's with group llm (0750 / 0640): llama-cpp can read them but can't
# change, replace or chmod them, and nobody else can read them. systemd-tmpfiles puts a
# model someone copied in back to that. z only touches what already exists.
{
  users.users.llm = { isSystemUser = true; group = "llm"; };
  users.groups.llm = { };
  systemd.tmpfiles.rules = [
    "z /var/lib/llm 0750 root llm -"
    "z /var/lib/llm/*.gguf 0640 root llm -"
  ];
}
(lib.mkIf (cfg.internal.on "logwatch") {
  # helios-ctl only accepts these; this catches a hand-edited state.json
  assertions = [{
    assertion = digestTimeOk;
    message = "state.json logwatch.digest.time must be HH:MM (24-hour), like 10:00";
  } {
    assertion = st.model != "custom" || st.customPath == null
      || builtins.match "/var/lib/llm/[A-Za-z0-9_-][A-Za-z0-9._-]*[.]gguf" st.customPath != null;
    message = "state.json logwatch: customPath must be a .gguf file directly in /var/lib/llm";
  } {
    assertion = mutes.warmupProblems st.warmup == [ ];
    message = "state.json logwatch: ${lib.concatStringsSep "; " (mutes.warmupProblems st.warmup)}";
  } {
    assertion = !local || !config.services.llama-cpp.enable;
    message = "HeliOS Log AI runs llama.cpp in Podman. Remove the native services.llama-cpp.enable setting.";
  } {
    assertion = !fetchOn || fetchSha256 != null;
    message = "helios.logwatch.fetch.url needs helios.logwatch.fetch.sha256 for a model that isn't a Photosphere preset (or set helios.logwatch.fetch.enable = false and copy it in yourself).";
  } {
    assertion = !fetchOn || dirOf modelPath == "/var/lib/llm";
    message = "helios.logwatch.fetch downloads into /var/lib/llm, so the model (${modelPath}) must be a file directly in /var/lib/llm.";
  }];
  # The download needs the folder (z above only fixes one that's there already)
  systemd.tmpfiles.rules = lib.optional fetchOn "d /var/lib/llm 0750 root llm -";
  # A hand-edited mute that helios-ctl would refuse: left out (helios-ctl leaves it out too)
  warnings = map (p: "state.json logwatch.mutes: ${p} (ignored)") userMutes.problems
    ++ lib.optional (promptProblem (st.prompt or null) != null) "state.json logwatch.prompt: ${promptProblem st.prompt} (using the default)"
    ++ lib.optional (local && lw.fetch.enable && !fetchOn)
    "Log AI: nothing downloads ${modelPath}. Copy the model there, or set helios.logwatch.fetch.url and .sha256 (helios.logwatch.fetch.enable = false silences this).";

  # Download the model (once; checked against its pinned sha256), then start Log AI.
  # A timer, not WantedBy=multi-user.target, so a slow download never holds up boot or
  # nixos-rebuild switch; switch starts the new timer, which fires straight away.
  systemd.services.helios-ai-model = lib.mkIf fetchOn {
    description = "Download the HeliOS Log AI model";
    after = [ "network-online.target" ];
    wants = [ "network-online.target" ];
    environment = {
      MODEL_URL = fetchUrl;
      MODEL_PATH = modelPath;
      MODEL_SHA256 = fetchSha256;
      MODEL_BYTES = toString fetchBytes;
    };
    unitConfig.StartLimitIntervalSec = 0;              # keep retrying (with backoff, below)
    serviceConfig = {
      Type = "oneshot";
      Slice = "helios-ai.slice";
      Nice = 19;
      CPUSchedulingPolicy = "idle";
      IOSchedulingClass = "idle";
      OOMScoreAdjust = 900;
      ExecCondition = "${ctl} logwatch-guard --check";  # not while the router is busy
      ExecStart = lib.getExe fetchModel;
      # The model is here: cache the llama.cpp image now (not on the first logwatch
      # run, which only waits 3 minutes for the model to load) and, with keepLoaded,
      # start the server (multi-user.target skipped it at boot: no model then).
      ExecStartPost = "${pkgs.systemd}/bin/systemctl start --no-block llama-cpp-image.service"
        + lib.optionalString st.keepLoaded " llama-cpp.service";
      TimeoutStartSec = "12h";
      # Network down, Hugging Face busy, bad checksum: try again after 1 min, 2, 4...
      # up to an hour between attempts. The partial download is kept and resumed.
      Restart = "on-failure";
      RestartSec = "1min";
      RestartSteps = 6;
      RestartMaxDelaySec = "1h";
      StateDirectory = "helios-ai-model";
      StateDirectoryMode = "0700";
      ReadWritePaths = [ "/var/lib/llm" ];
      ProtectSystem = "strict";
      ProtectHome = true;
      PrivateTmp = true;
      NoNewPrivileges = true;
      CapabilityBoundingSet = [ "CAP_CHOWN" "CAP_FOWNER" "CAP_DAC_OVERRIDE" ];
    };
  };
  systemd.timers.helios-ai-model = lib.mkIf fetchOn {
    description = "Download the HeliOS Log AI model when it's missing";
    wantedBy = [ "timers.target" ];
    # Hourly after that: a quick check of the verified file; downloads again if it was
    # deleted, and carries on after the guard skipped it or the retries were stopped.
    timerConfig = { OnBootSec = "2min"; OnUnitInactiveSec = "1h"; };
  };
  hardware.graphics.enable = lib.mkIf (lib.elem backend [ "vulkan" "rocm" ]) true;
  hardware.nvidia-container-toolkit.enable = lib.mkIf (backend == "cuda"
    && (config.hardware.nvidia.datacenter.enable || lib.elem "nvidia" config.services.xserver.videoDrivers))
    (lib.mkDefault true);
  # Pull outside the inference unit, whose cgroup allows only loopback.
  systemd.services.llama-cpp-image = lib.mkIf local {
    description = "Cache the llama.cpp ${backend} image";
    # Ordered after a download that's under way (so a logwatch run waits for it), but
    # doesn't pull one in: a Wants= here would restart a failed download on every
    # logwatch run and cut short its backoff. helios-ai-model's timer runs it, and it
    # starts this unit itself once the model is in place.
    after = [ "network-online.target" ] ++ lib.optional fetchOn "helios-ai-model.service";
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
      # memoryMB is what the model needs (file + KV cache + overhead): throttling starts
      # above it, not below (at 90% the first load on an 8 GB router stalled until oomd
      # killed it), and the hard cap leaves room for the page cache of reading the file
      MemoryHigh = "${toString (memoryMB + 256)}M";
      MemoryMax = "${toString (memoryMB + 512)}M";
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
      # Stopped after every logwatch run: one clean stop through Podman. Signalled as
      # a group instead (the container runs in this cgroup), Podman got a second
      # interrupt, then failed to pass on SIGCONT to the exited container and exited
      # 1, so every finished run left the unit "failed". mixed: only Podman gets
      # signals after ExecStop. 143: a container that exits on SIGTERM.
      ExecStop = "${podman} stop --ignore --time 10 helios-llama";
      KillMode = "mixed";
      SuccessExitStatus = [ 143 ];
      ExecStopPost = "${podman} rm --force --ignore helios-llama";
    };
    unitConfig.ConditionPathExists = modelPath;          # no model yet: don't crash-loop
  };

  systemd.services.logwatch = {
    description = "HeliOS AI triage of journal warnings";
    # A timer job that waits up to 3 minutes for the model: a rebuild must not
    # restart it and sit waiting (the next timer run picks up the new version)
    restartIfChanged = false;
    after = lib.optional local "llama-cpp.service" ++ [ "network-online.target" ];
    wants = [ "network-online.target" ] ++ lib.optional local "llama-cpp.service";
    environment = {
      STATE_DIR = "/var/lib/logwatch";
      LLM_URL = llmUrl;
      MUTES_FILE = toString mutesFile;
      SEVERE_FILE = toString (toFile "logwatch-severe" mutes.catalog.severe);
      WATCH_FILE = toString (toFile "logwatch-watch" mutes.catalog.watch);
      # Warm-up (state.json logwatch.warmup): a new pattern goes to Aurora; it goes to
      # Flare once it's seen COUNT times, or in RUNS runs, within WINDOW minutes, or a
      # run has GROWTH times as many as the one before
      WARMUP = if warmup.enabled then "on" else "off";
      WARMUP_WINDOW = toString warmup.windowMinutes;
      WARMUP_COUNT = toString warmup.count;
      WARMUP_RUNS = toString warmup.runs;
      WARMUP_GROWTH = toString warmup.growth;
      MUTE_URL = "${photosphereUrl}/photosphere#mutes/";
      # Shadow mode (state.json logwatch.shadow): the same model call also says flare or
      # aurora per pattern; recorded in worker/shadow.jsonl, never acted on
      SHADOW = if (st.shadow or true) == true then "on" else "off";
      MODEL_NAME = if local then baseNameOf modelPath else "remote";
      PROMPT_FILE = toString promptFile;
      NTFY_BASE = if cfg.internal.on "notifications" then cfg.internal.solarWindUrl else "";
      TOPIC_FLARE = sw.topics.flare;
      TOPIC_AURORA = sw.topics.aurora;
      MAX_LINES = "60";
    };
    serviceConfig = {
      Type = "oneshot";
      Slice = "helios-ai.slice";
      # Paused by the guard, or no model yet (helios-ai-model is downloading it): skip.
      # An ExecCondition, not ConditionPathExists: a unit skipped by a Condition never
      # starts, so the timer's OnUnitActiveSec has nothing to count from and the timer
      # can stop for good. A skipped ExecCondition still counts as a run.
      # Not while the daily summary runs either: on a small GPU it can take many minutes,
      # and a check alongside it would load the model's memory and CPU twice over. The
      # skipped run's journal lines stay for the next one (the cursor only moves on a run).
      # And only inside the schedule set in Photosphere (state.json logwatch.schedule, read
      # each run: no Apply needed). Outside it the lines wait for the first run inside.
      ExecCondition = [ "+${ctl} logwatch-guard --check" "+${ctl} logwatch-schedule --check"
        "+${pkgs.bash}/bin/bash -c '! { ${busy "helios-logwatch-digest.service"}; }'" ]
        ++ lib.optional local "${pkgs.coreutils}/bin/test -e ${lib.escapeShellArg modelPath}";
      # Wait (up to 3 min) for the model to load when it's started on demand
      ExecStartPre = lib.mkIf local "${pkgs.bash}/bin/bash -c 'for i in $(seq 90); do ${pkgs.curl}/bin/curl -fsS -m 2 ${llmUrl}/health >/dev/null 2>&1 && exit 0; sleep 2; done; echo model did not load; exit 1'";
      ExecStart = lib.getExe runLogwatch;
      # Unload the model, then post the run's verdict (or why there was none) to the
      # admin-only Log AI topic. ExecStopPost also runs after a skipped ExecCondition
      # ($SERVICE_RESULT=exec-condition) or a failed run, so every timer run gets one line.
      # With notifications off it only logs the line to the journal.
      ExecStopPost = lib.optional (local && !st.keepLoaded) (stopLlama "helios-logwatch-digest.service")
        ++ lib.optional st.verdicts "-${ctl} logwatch-report";
      StateDirectory = "logwatch";
      StateDirectoryMode = "0700";
      # Pass the publish token via a read-only systemd credential mount.
      LoadCredential = lib.mkIf (cfg.internal.on "notifications") [ "ntfy-token:${cfg.internal.solarWindTokenFile}" ];
      Nice = 10;
    };
  };
  systemd.timers.logwatch = {
    wantedBy = [ "timers.target" ];
    # OnActiveSec: a run 2 minutes after the timer itself starts (boot, or the switch
    # that turns Log AI on). Without it, a timer started when boot+5min is long past
    # and logwatch hasn't run yet this boot has nothing to schedule: OnUnitActiveSec
    # counts from logwatch's last run, and a timer that has fired before (systemd
    # remembered that through Persistent=) treats the past OnBootSec as done. No
    # Persistent: it only catches up missed OnCalendar times, and this timer has none.
    timerConfig = {
      OnBootSec = "5min";
      OnActiveSec = "2min";
      OnUnitActiveSec = "${toString st.interval}min";
    };
  };

  # The daily summary: one thinking pass over the day before, at a quiet hour. Same slice,
  # guard and model as logwatch; logwatch's runs wait (ExecCondition above) while it goes.
  # Without the model it still sends the part code works out.
  systemd.services.helios-logwatch-digest = {
    description = "HeliOS Log AI daily summary";
    restartIfChanged = false;
    after = lib.optional local "llama-cpp.service" ++ [ "network-online.target" ];
    wants = [ "network-online.target" ];
    environment = {
      STATE_DIR = "/var/lib/logwatch";
      LLM_URL = llmUrl;
    };
    serviceConfig = {
      Type = "oneshot";
      Slice = "helios-ai.slice";
      # Not paused; and a day the summary is on (logwatch.digest.days; Run now always goes)
      ExecCondition = [ "${ctl} logwatch-guard --check" "${ctl} logwatch-schedule --check --digest" ];
      # Waits for a running logwatch, starts the model, waits up to 3 min for it to load
      ExecStart = "${ctl} logwatch-digest";
      ExecStopPost = lib.optional (local && !st.keepLoaded) (stopLlama "logwatch.service");
      TimeoutStartSec = "45min";
      Nice = 10;
      StateDirectory = "logwatch";
      StateDirectoryMode = "0700";
      ProtectSystem = "strict";
      ReadWritePaths = [ "/var/lib/logwatch" "/var/lib/helios" ];
      ProtectHome = true;
      PrivateTmp = true;
      NoNewPrivileges = true;
    };
  };
  systemd.timers.helios-logwatch-digest = lib.mkIf (digestOn && digestTimeOk) {
    wantedBy = [ "timers.target" ];
    timerConfig = {
      OnCalendar = "*-*-* ${digest.time}:00";
      RandomizedDelaySec = "20min";
      Persistent = true;          # a router that was off at that time sends it when it's back (Flare only by day)
    };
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
