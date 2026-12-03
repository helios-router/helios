# Admin sessions: how long a Cockpit sign-in lasts, and helios-ctl as root for
# as long as it does.
#
# Time limits: a sign-in ends after a period without activity (Cockpit's idle
# timeout, and Authelia's when the gate is on) and, however busy, after a
# maximum length. Cockpit has no maximum of its own, so a timer ends each
# sign-in's login session once its cockpit-session is older than the limit
# (every process in it goes, Cockpit's administrative access included): SIGTERM
# first, a clean sign-out, then SIGKILL for anything still there after 10 s.
#
# helios-ctl while signed in: Photosphere runs `helios-admin <args>`, which asks
# a root service to run helios-ctl. The service only answers the admin account,
# from a process inside a live Cockpit sign-in that is within its time limit, so
# signing in (password + code) is what grants it, and it ends with the sign-in.
# The same account over SSH gets nothing. Anything else is refused with exit 126,
# and Photosphere falls back to Cockpit's own administrative access.
{ config, lib, pkgs, ... }:

let
  s = config.helios.admin.session;
  maxSeconds = s.maxMinutes * 60;
  socketPath = "/run/helios-admin.sock";

  # The nearest cockpit-session among a process's ancestors, and its age
  sessionOf = ''
    def cockpit_session(pid):
        while pid > 1:
            with open(f"/proc/{pid}/stat") as f:
                stat = f.read()
            comm = stat[stat.index("(") + 1:stat.rindex(")")]
            fields = stat[stat.rindex(")") + 2:].split()
            if comm == "cockpit-session":
                with open("/proc/uptime") as f:
                    uptime = float(f.read().split()[0])
                return pid, int(uptime - int(fields[19]) / os.sysconf("SC_CLK_TCK"))
            pid = int(fields[1])
        return None, None
  '';

  sessionLeft = pkgs.writeScriptBin "helios-session-left" ''
    #!${pkgs.python3}/bin/python3 -I
    # Seconds this Cockpit sign-in has left (null outside Cockpit)
    import json, os
    ${sessionOf}
    _, age = cockpit_session(os.getpid())
    print(json.dumps({"remaining": None if age is None else ${toString maxSeconds} - age, "maxMinutes": ${toString s.maxMinutes}}))
  '';

  client = pkgs.writeScriptBin "helios-admin" ''
    #!${pkgs.python3}/bin/python3 -I
    # Run helios-ctl as root through the admin session service (exit 126: refused)
    import json, socket, sys
    try:
        sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        sock.connect("${socketPath}")
    except OSError as e:
        print(json.dumps({"ok": False, "error": f"admin session service unavailable: {e}"}), file=sys.stderr)
        sys.exit(126)
    sock.sendall(json.dumps({"args": sys.argv[1:]}).encode() + b"\n" + sys.stdin.buffer.read())
    sock.shutdown(socket.SHUT_WR)
    data = b"".join(iter(lambda: sock.recv(65536), b""))
    reply = json.loads(data or b'{"code": 126, "stdout": "", "stderr": "no answer"}')
    sys.stdout.write(reply["stdout"])
    sys.stderr.write(reply["stderr"])
    sys.exit(reply["code"])
  '';

  server = pkgs.writeScript "helios-admin-session" ''
    #!${pkgs.python3}/bin/python3 -I
    import json, os, pwd, socket, struct, subprocess, sys, syslog
    ${sessionOf}
    sock = socket.socket(fileno=0)
    # Exits 0 for every expected outcome (answered, refused, caller gone), so the
    # unit only fails on a real error (a traceback in its journal)
    def gone(why):
        # The caller ended first (page closed, sign-in ended): nobody to answer
        syslog.syslog(syslog.LOG_INFO, f"caller went away: {why}")
        sys.exit(0)
    def reply(code, out="", err=""):
        try:
            sock.sendall(json.dumps({"code": code, "stdout": out, "stderr": err}).encode())
        except (BrokenPipeError, ConnectionResetError) as e:
            gone(f"no one to answer ({e.strerror})")
        sys.exit(0)
    def refuse(why):
        syslog.syslog(syslog.LOG_WARNING, f"refused: {why}")
        reply(126, err=json.dumps({"ok": False, "error": why}))
    pid, uid, _ = struct.unpack("3i", sock.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
    # Read the request first: closing with it unread resets the connection, and the
    # caller would never see the refusal
    try:
        data = b"".join(iter(lambda: sock.recv(65536), b""))
    except ConnectionResetError:
        gone("connection reset")
    try:
        admin = pwd.getpwnam("${s.user}").pw_uid
    except KeyError:
        refuse("no admin account")
    if uid != admin:
        refuse(f"uid {uid} is not the admin account")
    try:
        session, age = cockpit_session(pid)
    except (FileNotFoundError, ProcessLookupError):
        # A process on the way up ended mid-check: no proof of a sign-in
        if not os.path.exists(f"/proc/{pid}"):
            gone("ended before it could be checked")
        session = None
    if session is None:
        refuse("not signed in to Cockpit")
    if age >= ${toString maxSeconds}:
        refuse("the sign-in has expired")
    header, _, stdin = data.partition(b"\n")
    try:
        args = json.loads(header).get("args")
    except (ValueError, AttributeError):
        args = None
    if not isinstance(args, list) or not all(isinstance(a, str) for a in args):
        refuse("bad request")
    syslog.syslog(f"helios-ctl {args[0] if args else '''} for Cockpit session {session}")
    r = subprocess.run(["${s.command}", *args], input=stdin, capture_output=True)
    reply(r.returncode, r.stdout.decode(errors="replace"), r.stderr.decode(errors="replace"))
  '';
in
{
  options.helios.admin.session = {
    idleMinutes = lib.mkOption {
      type = lib.types.ints.between 1 1440;
      default = 15;
      description = "Sign the admin out of Photosphere/Cockpit after this many minutes without activity.";
    };
    maxMinutes = lib.mkOption {
      type = lib.types.ints.between 1 1440;
      default = 60;
      description = "Sign the admin out after this many minutes, active or not. Staged changes are kept.";
    };
    user = lib.mkOption { type = lib.types.nullOr lib.types.str; default = null; internal = true;
      description = "Account the admin session service answers (helios.admin.user)."; };
    command = lib.mkOption { type = lib.types.nullOr lib.types.str; default = null; internal = true;
      description = "Program the admin session service runs as root (helios-ctl)."; };
  };

  config = lib.mkMerge [
    {
      services.cockpit.settings.Session.IdleTimeout = s.idleMinutes;
      environment.systemPackages = [ sessionLeft ];
      # Processes of one account can't attach to each other (an SSH session can't
      # take over the Cockpit sign-in's processes, which the service trusts)
      boot.kernel.sysctl."kernel.yama.ptrace_scope" = lib.mkDefault 1;

      systemd.services.helios-session-limit = {
        description = "HeliOS: end admin sessions past their maximum length";
        path = [ pkgs.procps pkgs.util-linux config.systemd.package ];
        serviceConfig.Type = "oneshot";
        script = ''
          for pid in $(pgrep -x cockpit-session || true); do
            age=$(ps -o etimes= -p "$pid" | tr -d ' ')
            if [ -n "$age" ] && [ "$age" -ge ${toString maxSeconds} ]; then
              logger -t helios-session-limit "ending admin session $pid after $age s (limit ${toString s.maxMinutes} min)"
              # A clean sign-out first: SIGTERM to the login session (bridge, admin
              # access, and cockpit-session, which pam_systemd put there too).
              # cockpit-session hands it to the bridge, closes the PAM session and
              # exits on the same signal, so its cockpit-session@ unit ends cleanly.
              session=$(ps -o lsession= -p "$pid" | tr -d ' ')
              if [ -n "$session" ] && [ "$session" != - ]; then
                loginctl terminate-session "$session" || true
              fi
              kill -TERM "$pid" 2>/dev/null || true
              for _ in $(seq 20); do
                kill -0 "$pid" 2>/dev/null || break
                sleep 0.5
              done
              # Still there after 10 s: the limit wins
              if kill -0 "$pid" 2>/dev/null; then
                logger -t helios-session-limit "admin session $pid did not stop; killing it"
                if [ -n "$session" ] && [ "$session" != - ]; then
                  loginctl kill-session --signal=SIGKILL "$session" || true
                fi
                kill -KILL "$pid" 2>/dev/null || true
              fi
            fi
          done
        '';
      };
      # Ending a sign-in at its limit is not a failure. Without this, the SIGKILL
      # fallback above left cockpit-session@….service "failed with result 'signal'",
      # a warning that Log AI reported as a crashing service (flare). Crashes
      # (SIGSEGV, SIGABRT) and error exits still fail the unit.
      systemd.services."cockpit-session@" = {
        serviceConfig.SuccessExitStatus = [ "KILL" ];
        # Each instance is one live sign-in (Accept=yes, like helios-admin@ below).
        # An update must not restart it: switch-to-configuration would stop the
        # sign-in (its bridge can outlive cockpit-session, so the page keeps working
        # but helios-admin refuses it as "not signed in" and the session limit no
        # longer sees it) and start the instance again with no connection, which
        # systemd refuses ("Failed at step SUCCESS spawning … Invalid argument").
        restartIfChanged = false;
      };
      # Cockpit's other per-connection unit (one per new HTTPS connection): the same
      # applies, so a Cockpit update can't leave one restarted with no connection
      systemd.services."cockpit-wsinstance-https-factory@".restartIfChanged = false;
      systemd.timers.helios-session-limit = {
        wantedBy = [ "timers.target" ];
        timerConfig = { OnBootSec = "1min"; OnUnitActiveSec = "15s"; AccuracySec = "1s"; };
      };
    }
    (lib.mkIf (s.user != null && s.command != null) {
      environment.systemPackages = [ client ];
      systemd.sockets.helios-admin = {
        wantedBy = [ "sockets.target" ];
        socketConfig = {
          ListenStream = socketPath;
          SocketUser = s.user;
          SocketMode = "0600";
          Accept = true;
          MaxConnections = 16;
        };
      };
      systemd.services."helios-admin@" = {
        description = "HeliOS: helios-ctl for a signed-in admin";
        # Each instance is one connection. An update (switch-to-configuration) must
        # not restart a running one: it doesn't see these as socket-activated (no
        # helios-admin@.socket), so it would stop the request in flight and start
        # the instance again with no connection, which systemd refuses ("Got no
        # socket", logged as "Failed at step SUCCESS spawning … Invalid argument").
        # A request in flight finishes on the old code; the next uses the new.
        restartIfChanged = false;
        serviceConfig = {
          ExecStart = server;
          StandardInput = "socket";
          StandardOutput = "journal";
          RuntimeMaxSec = 600;
        };
      };
    })
  ];
}
