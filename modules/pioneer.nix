# Pioneer: CUPS in Podman, with host-side IPP-over-USB and Avahi discovery.
{ config, lib, pkgs, ... }:

let
  cfg = config.helios;
  p = cfg.printing;
  st = { drivers = [ ]; printers = [ ]; } // (cfg.state.printing or { });
  catalog = (lib.importJSON ../pkgs/printing.json).drivers;
  selected = lib.unique (builtins.filter (id: catalog ? ${id}) st.drivers);
  canon = {
    canon-ufr2 = pkgs.callPackage ../pkgs/canon-cups-driver.nix { variant = "ufr2"; };
    canon-ufr2lt = pkgs.callPackage ../pkgs/canon-cups-driver.nix { variant = "ufr2lt"; };
  };
  canonDrivers = map (id: canon.${id}) (builtins.filter (id: canon ? ${id}) selected);
  hostUdevDrivers = p.drivers ++ map (id: pkgs.${catalog.${id}.attr})
    (builtins.filter (id: !(canon ? ${id})) selected);
  drivers = hostUdevDrivers ++ canonDrivers;
  unfreeDrivers = p.unfreeDrivers ++ map (id: catalog.${id}.attr)
    (builtins.filter (id: catalog.${id}.unfree or false) selected);
  # Canon's filters use absolute /usr paths for their bundled helper programs and data.
  canonRuntime = pkgs.buildEnv {
    name = "helios-cups-canon-runtime";
    paths = canonDrivers;
    pathsToLink = [ "/bin" "/lib" "/share" ];
  };
  canonRoot = pkgs.runCommand "helios-cups-canon-root" { } ''
    mkdir -p "$out"
    ln -s ${canonRuntime} "$out/usr"
  '';
  default = lib.findFirst (x: x.default or false) null st.printers;
  cups = pkgs.cups.out;
  additionalBackends = pkgs.runCommand "helios-cups-backends" { } ''
    mkdir -p "$out/lib/cups/backend"
    ln -s ${pkgs.samba}/bin/smbspool "$out/lib/cups/backend/smb"
    if [ ! -e ${cups}/lib/cups/backend/https ]; then
      ln -s ${cups}/lib/cups/backend/ipp "$out/lib/cups/backend/https"
    fi
  '';
  tools = pkgs.buildEnv {
    name = "helios-cups-programs";
    paths = [ cups pkgs.libcupsfilters pkgs.cups-filters pkgs.ghostscript additionalBackends ] ++ drivers;
    pathsToLink = [ "/lib" "/bin" "/share/cups" ];
    ignoreCollisions = true;
    # cups-deviced runs every backend on each scan, and driverless-fax exits
    # with status 2 there. HeliOS sets up no fax queues.
    postBuild = ''
      rm -f "$out/lib/cups/backend/driverless-fax"
    '';
  };
  printerConfig = pkgs.writeTextDir "etc/cups/cupsd.conf" ''
    Listen *:631
    Listen /run/cups/cups.sock
    ServerAlias *
    Browsing Yes
    BrowseLocalProtocols dnssd
    DefaultShared Yes
    WebInterface Yes
    DefaultAuthType Basic

    # Heliopause checks the ingress network, including for IPv6.
    <Location />
      Order deny,allow
      Allow all
    </Location>
    <Location /admin>
      AuthType Default
      Require user @SYSTEM
    </Location>
    <Location /admin/conf>
      AuthType Default
      Require user @SYSTEM
    </Location>
    <Policy default>
      JobPrivateAccess default
      JobPrivateValues default
      SubscriptionPrivateAccess default
      SubscriptionPrivateValues default
      <Limit Cancel-Jobs CUPS-Add-Modify-Printer CUPS-Delete-Printer CUPS-Add-Modify-Class CUPS-Delete-Class CUPS-Set-Default CUPS-Accept-Jobs CUPS-Reject-Jobs Pause-Printer Resume-Printer Enable-Printer Disable-Printer Pause-Printer-After-Current-Job Hold-New-Jobs Release-Held-New-Jobs Deactivate-Printer Activate-Printer Restart-Printer Shutdown-Printer Startup-Printer Set-Printer-Attributes Promote-Job Schedule-Job-After>
        AuthType Default
        Require user @SYSTEM
      </Limit>
      <Limit Create-Job Print-Job Print-URI Validate-Job>
        Order deny,allow
      </Limit>
      <Limit Send-Document Send-URI Hold-Job Release-Job Restart-Job Purge-Jobs Set-Job-Attributes Cancel-Job Cancel-My-Jobs Close-Job CUPS-Get-Document Cancel-Current-Job Suspend-Current-Job Resume-Job Reprocess-Job CUPS-Authenticate-Job CUPS-Move-Job>
        Require user @OWNER @SYSTEM
      </Limit>
      <Limit All>
        Order deny,allow
      </Limit>
    </Policy>
  '';
  filesConfig = pkgs.writeTextDir "etc/cups/cups-files.conf" ''
    SystemGroup root print-admin
    User cups
    Group lp
    ServerRoot /var/lib/cups
    StateDir /run/cups
    CacheDir /var/cache/cups
    Printcap /run/cups/printcap
    PeerCred root-only
    SetEnv DBUS_SYSTEM_BUS_ADDRESS unix:path=/run/cups-avahi-worker/bus
    RequestRoot /var/spool/cups
    ServerBin ${tools}/lib/cups
    DataDir ${tools}/share/cups
    DocumentRoot ${cups}/share/doc/cups
    SetEnv PATH ${tools}/lib/cups/filter:${tools}/bin:${pkgs.coreutils}/bin
    AccessLog stderr
    ErrorLog stderr
    PageLog stderr
  '';
  accounts = pkgs.runCommand "helios-cups-accounts" { } ''
    mkdir -p $out/etc/pam.d
    cat > "$out/etc/passwd" <<'PASSWD'
    root:x:0:0:root:/root:/sbin/nologin
    cups:x:${toString config.ids.uids.cups}:${toString config.ids.gids.lp}:CUPS:/var/lib/cups:/sbin/nologin
    print-admin:x:1000:1000:CUPS administrator:/var/lib/cups:/sbin/nologin
    PASSWD
    cat > "$out/etc/group" <<'GROUP'
    root:x:0:
    lp:x:${toString config.ids.gids.lp}:cups
    print-admin:x:1000:
    GROUP
    cat > "$out/etc/pam.d/cups" <<'PAM'
    auth required ${pkgs.pam}/lib/security/pam_unix.so
    account required ${pkgs.pam}/lib/security/pam_unix.so
    PAM
  '';
  entrypoint = pkgs.writeShellScript "helios-cupsd" ''
    set -eu
    cupsd=${cups}/bin/cupsd
    if [ ! -x "$cupsd" ]; then cupsd=${cups}/sbin/cupsd; fi
    ${pkgs.coreutils}/bin/install -D -m 0644 /etc/cups/cupsd.conf /run/cups-config/cupsd.conf
    ${pkgs.coreutils}/bin/install -D -m 0644 /etc/cups/cups-files.conf /run/cups-config/cups-files.conf
    ${lib.optionalString (lib.elem "canon-ufr2lt" selected) ''
      # Canon's filters run as cups:lp. Give them every level of this tmpfs,
      # not only the leaf, so no root-owned parent blocks a write.
      ${pkgs.coreutils}/bin/install -d -o cups -g lp -m 0755 /var/cache/Canon \
        /var/cache/Canon/CUPS_SFPR /var/cache/Canon/CUPS_SFPR/PrinterInfo
    ''}
    exec "$cupsd" -f -c /run/cups-config/cupsd.conf -s /run/cups-config/cups-files.conf
  '';
  tag = builtins.substring 0 16 (builtins.hashString "sha256" (toString tools + toString printerConfig + toString filesConfig + toString accounts + toString entrypoint
    + lib.optionalString (canonDrivers != [ ]) (toString canonRoot)));
  imageFile = pkgs.dockerTools.buildLayeredImage {
    name = "localhost/helios-cups";
    inherit tag;
    contents = [ accounts filesConfig printerConfig pkgs.cacert ] ++ lib.optional (canonDrivers != [ ]) canonRoot;
    config.Entrypoint = [ entrypoint ];
    config.Env = [ "PATH=${tools}/bin:${pkgs.coreutils}/bin" ];
  };
  prepare = pkgs.writeShellApplication {
    name = "helios-cups-prepare";
    runtimeInputs = [ pkgs.coreutils pkgs.openssl ];
    text = ''
      umask 077
      password=/var/lib/helios/cups-password
      if [ ! -s "$password" ]; then
        openssl rand -hex 24 > "$password.tmp"
        mv "$password.tmp" "$password"
      fi
      hash=$(openssl passwd -6 -stdin < "$password")
      day=$(( $(date +%s) / 86400 ))
      printf 'root:!:1:0:99999:7:::\nprint-admin:%s:%s:0:99999:7:::\n' "$hash" "$day" > /run/helios-cups/shadow
    '';
  };
  avahiProxy = user: directory: {
    description = "CUPS Avahi D-Bus proxy for ${user}";
    wants = [ "avahi-daemon.service" ];
    after = [ "dbus.service" "avahi-daemon.service" ];
    serviceConfig = {
      User = user;
      RuntimeDirectory = directory;
      UMask = "0077";
      ExecStart = "${lib.getExe pkgs.xdg-dbus-proxy} unix:path=/run/dbus/system_bus_socket /run/${directory}/bus --filter --talk=org.freedesktop.Avahi";
      ExecStartPost = "${pkgs.bash}/bin/bash -c 'for _ in {1..50}; do test -S /run/${directory}/bus && exit 0; sleep 0.1; done; exit 1'";
      Restart = "on-failure";
    };
  };
  avahiUnits = [ "helios-cups-avahi.service" "helios-cups-avahi-worker.service" ];
  # Restart CUPS for a new USB printer, but not under a job that is printing.
  usbRestart = pkgs.writeShellApplication {
    name = "helios-cups-usb-restart";
    runtimeInputs = [ cups pkgs.coreutils pkgs.gawk config.systemd.package ];
    text = ''
      export CUPS_SERVER=/run/cups/cups.sock LC_ALL=C
      # A job is healthy if its printer is printing and the USB backend is not
      # still looking for, or opening, the device.
      busy() {
        status=$(timeout 10 lpstat -l -p) || return 1
        awk '
          function check() { if (printing && !hung) busy = 1 }
          /^printer / { check(); printing = / now printing /; hung = 0 }
          /Waiting for printer to become available|connecting-to-device/ { hung = 1 }
          END { check(); exit !busy }
        ' <<<"$status"
      }
      # Give a job already waiting for this printer time to find it.
      sleep 15
      # Wait up to 30 minutes, so a stuck job cannot block detection for good.
      for _ in $(seq 180); do
        busy || break
        sleep 10
      done
      # try-restart: a stopped print server stays stopped.
      systemctl --no-block try-restart cups.service
    '';
  };
  argsFor = x: [
    "-p" x.name "-E" "-v" x.deviceUri "-m" x.model
    "-D" (x.description or x.name) "-L" (x.location or "") "-o" "printer-is-shared=true"
  ] ++ lib.concatLists (lib.mapAttrsToList (key: value: [ "-o" "${key}=${value}" ]) (x.options or { }));
  ensurePrinters = pkgs.writeShellApplication {
    name = "helios-ensure-printers";
    runtimeInputs = [ cups pkgs.coreutils ];
    text = ''
      export CUPS_SERVER=/run/cups/cups.sock LC_ALL=C
      for attempt in $(seq 20); do
        if [[ "$(timeout 2 lpstat -r)" == "scheduler is running" ]]; then
          break
        fi
        if [[ "$attempt" == 20 ]]; then
          echo "CUPS scheduler did not become ready" >&2
          exit 1
        fi
        sleep 1
      done
      result=0
      ${lib.concatMapStringsSep "\n" (x: "timeout 30 lpadmin " + lib.escapeShellArgs (argsFor x) + " || result=1") st.printers}
      ${lib.optionalString (default != null) "timeout 30 lpadmin -d ${lib.escapeShellArg default.name} || result=1"}
      exit "$result"
    '';
  };
in
lib.mkMerge [ (lib.mkIf (cfg.internal.on "printing") {
  assertions = [{
    assertion = !config.services.printing.enable;
    message = "HeliOS runs CUPS in Podman. Remove the native services.printing.enable setting.";
  }];
  # The ipp-usb module also enables the native scheduler by default.
  services.printing.enable = false;
  services.ipp-usb.enable = p.ippUsb;
  services.avahi.publish = { enable = true; userServices = true; };
  services.udev.packages = hostUdevDrivers;
  # CUPS in the container can miss a USB printer switched on after it started.
  # Restart it from the host when one appears (USB printer class 07/01).
  # SYSTEMD_WANTS fires when the device shows up, not when udev rules reload.
  services.udev.extraRules = ''
    ACTION=="add", SUBSYSTEM=="usb", ENV{DEVTYPE}=="usb_device", ENV{ID_USB_INTERFACES}=="*:0701*", TAG+="systemd", ENV{SYSTEMD_WANTS}+="helios-cups-usb.service"
  '';
  systemd.services.helios-cups-usb = {
    description = "Restart CUPS for a new USB printer";
    after = [ "cups.service" ];
    serviceConfig = { Type = "oneshot"; ExecStart = lib.getExe usbRestart; };
  };
  users.users.cups = {
    isSystemUser = true;
    uid = config.ids.uids.cups;
    group = "lp";
  };
  boot.blacklistedKernelModules = [ "usblp" ];
  environment.systemPackages = [ cups pkgs.cups-filters ];
  environment.sessionVariables.CUPS_SERVER = "/run/cups/cups.sock";
  # The standard CUPS layout. cupsd runs as root in the container, but its
  # filters and backends run as User cups / Group lp (cups-files.conf), so they
  # need group access to the spool, its tmp dir, the cache and the PPDs. The
  # container's lp group has the same gid. "d" also corrects the mode and owner
  # of directories an earlier version created as 0700 root:root.
  systemd.tmpfiles.rules = let lp = toString config.ids.gids.lp; in [
    "d /var/lib/cups 0755 root ${lp} -"
    "d /var/lib/cups/ppd 0755 root ${lp} -"
    "d /var/lib/cups/ssl 0700 root ${lp} -"
    "d /var/spool/cups 0710 root ${lp} -"
    "d /var/spool/cups/tmp 1770 root ${lp} -"
    "d /var/cache/cups 0770 root ${lp} -"
    "d /dev/bus/usb 0755 root root -"
  ];

  virtualisation.oci-containers.containers.helios-cups = {
    inherit imageFile;
    image = "localhost/helios-cups:${tag}";
    serviceName = "cups";
    pull = "never";
    extraOptions = [
      "--network=host" "--uts=host" "--read-only" "--no-hosts" "--passwd=false"
      "--security-opt=no-new-privileges" "--device-cgroup-rule=c 189:* rw"
    ] ++ lib.optional (lib.elem "canon-ufr2lt" selected) "--tmpfs=/var/cache/Canon:mode=0755";
    environment.DBUS_SYSTEM_BUS_ADDRESS = "unix:path=/run/cups-avahi/bus";
    volumes = [
      "/run/cups:/run/cups"
      "/run/helios-cups/shadow:/etc/shadow:ro"
      # Nixpkgs PAM calls this path for shadow passwords. The scheduler
      # runs as root and can invoke the package binary without a setuid wrapper.
      "${pkgs.pam}/bin/unix_chkpwd:/run/wrappers/bin/unix_chkpwd:ro"
      "/run/cups-avahi:/run/cups-avahi:ro"
      "/run/cups-avahi-worker:/run/cups-avahi-worker:ro"
      "/var/lib/cups:/var/lib/cups"
      "/var/spool/cups:/var/spool/cups"
      "/var/cache/cups:/var/cache/cups"
      "/dev/bus/usb:/dev/bus/usb"
      "/etc/hosts:/etc/hosts:ro"
    ];
  };
  systemd.services.cups = {
    requires = [ "nftables.service" ] ++ avahiUnits;
    partOf = [ "nftables.service" ];
    after = [ "nftables.service" "systemd-tmpfiles-setup.service" ] ++ avahiUnits;
    serviceConfig = {
      RuntimeDirectory = lib.mkForce "helios-cups cups";
      ExecStartPre = lib.mkBefore [ (lib.getExe prepare) ];
      Restart = lib.mkForce "on-failure";
    };
  };
  # D-Bus EXTERNAL authenticates the peer UID. CUPS advertises as root and
  # its discovery backends use the cups account.
  systemd.services.helios-cups-avahi = avahiProxy "root" "cups-avahi";
  systemd.services.helios-cups-avahi-worker = avahiProxy "cups" "cups-avahi-worker";
  systemd.services.helios-ensure-printers = lib.mkIf (st.printers != [ ]) {
    description = "Apply HeliOS printer queues";
    wantedBy = [ "multi-user.target" ];
    requires = [ "cups.service" ];
    after = [ "cups.service" ];
    partOf = [ "cups.service" ];
    serviceConfig = { Type = "oneshot"; RemainAfterExit = true; ExecStart = lib.getExe ensurePrinters; };
  };
}) (lib.mkIf (cfg.internal.on "printing" && unfreeDrivers != [ ]) {
  nixpkgs.config.allowUnfreePredicate = pkg: builtins.elem (lib.getName pkg) unfreeDrivers;
}) ]
