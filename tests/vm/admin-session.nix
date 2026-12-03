# Admin sessions (modules/admin-session.nix), with only Cockpit and that module
# on the machine:
#  - inside a Cockpit sign-in, helios-admin runs the configured command as root
#    (arguments and stdin passed through) and helios-session-left reports the
#    time left; the same account outside Cockpit, and root, are refused (126);
#  - a signed-in session that stays active is ended at the maximum length,
#    cleanly (its cockpit-session@ unit isn't left failed);
#  - a fresh sign-in afterwards works; Cockpit gets the idle timeout.
{ self }:

let
  client = ''
    import base64, json, sys, time, urllib.request, websocket
    url = "127.0.0.1:9090"
    auth = base64.b64encode(b"admin:test-password").decode()
    login = urllib.request.urlopen(urllib.request.Request(f"http://{url}/cockpit/login", headers={"Authorization": "Basic " + auth}))
    cookie = login.headers["Set-Cookie"].split(";")[0]
    ws = websocket.create_connection(f"ws://{url}/cockpit/socket", cookie=cookie, origin=f"http://{url}", subprotocol=["cockpit1"])
    def control(**msg):
        ws.send("\n" + json.dumps(msg))
    def recv():
        channel, _, body = ws.recv().partition("\n")
        return channel, body
    while recv()[0] != "":    # the bridge's init
        pass
    control(command="init", version=1, host="localhost")
    def spawn(n, argv, stdin=None):
        """Run argv inside this sign-in, as the signed-in account: (stdout, exit status)"""
        ch = str(n)
        control(command="open", channel=ch, payload="stream", spawn=argv)
        if stdin is not None:
            ws.send(ch + "\n" + stdin)
        control(command="done", channel=ch)
        out = ""
        while True:
            channel, body = recv()
            if channel == ch:
                out += body
            elif channel == "":
                msg = json.loads(body)
                if msg.get("command") == "close" and msg.get("channel") == ch:
                    return out, msg.get("exit-status")
    bin = "/run/current-system/sw/bin/"
    print("left", spawn(1, [bin + "helios-session-left"])[0].strip(), flush=True)
    args = sys.argv[2:] if sys.argv[1:2] == ["call"] else ["hello", "two words"]
    out, status = spawn(2, [bin + "helios-admin", *args], "from stdin")
    print("admin", json.dumps({"out": out, "status": status}), flush=True)
    if sys.argv[1:2] == ["call"]:
        # the same sign-in, again
        out, status = spawn(3, [bin + "helios-admin", "hello"], "")
        print("again", json.dumps({"out": out, "status": status}), flush=True)
    if sys.argv[1:] == ["stay"]:
        start = time.time()
        ws.settimeout(5)
        try:
            while True:
                control(command="ping")
                try:
                    recv()
                except websocket.WebSocketTimeoutException:
                    pass
        except Exception as e:
            print(f"closed after {int(time.time() - start)} s ({type(e).__name__})", flush=True)
  '';
in
{
  name = "helios-admin-session";

  nodes.machine = { pkgs, ... }: {
    imports = [ ../../modules/admin-session.nix ];
    services.cockpit = { enable = true; port = 9090; allowed-origins = [ "http://127.0.0.1:9090" ]; };   # the test client speaks plain HTTP
    helios.admin.session = {
      idleMinutes = 10;
      maxMinutes = 2;
      user = "admin";
      # Stands in for helios-ctl: shows who ran it, with what ("slow" takes a while)
      command = toString (pkgs.writeShellScript "fake-helios-ctl" ''
        if [ "$1" = slow ]; then sleep 45; fi
        printf '{"ok": true, "uid": %s, "args": "%s", "stdin": "%s", "generation": "%s"}' \
          "$(id -u)" "$*" "$(cat)" "''${HELIOS_TEST_GENERATION:-1}"
      '');
    };
    users.users.admin = { isNormalUser = true; password = "test-password"; extraGroups = [ "wheel" ]; };
    environment.systemPackages = [ (pkgs.python3.withPackages (ps: [ ps.websocket-client ])) ];
    environment.etc."session-client.py".text = client;
    # Sends a request and leaves without waiting for the answer
    environment.etc."gone-client.py".text = ''
      import socket
      s = socket.socket(socket.AF_UNIX)
      s.connect("/run/helios-admin.sock")
      s.sendall(b'{"args": ["hello"]}\n')
      s.close()
    '';
    # The same system with changed helios-admin@ and cockpit-session@ units, as an
    # update would bring
    specialisation.updated.configuration.systemd.services = {
      "helios-admin@".environment.HELIOS_TEST_GENERATION = "2";
      "cockpit-session@".environment.HELIOS_TEST_GENERATION = "2";
    };
  };

  testScript = ''
    import json, re

    machine.wait_for_unit("multi-user.target")
    machine.wait_for_open_port(9090)

    with subtest("Cockpit gets the idle timeout"):
        machine.succeed("grep -Eq '^IdleTimeout *= *10$' /etc/cockpit/cockpit.conf")

    with subtest("outside a Cockpit sign-in, helios-admin is refused"):
        status, out = machine.execute("su admin -c 'helios-admin hello' < /dev/null 2>&1")
        assert status == 126 and "not signed in to Cockpit" in out, (status, out)
        status, out = machine.execute("helios-admin hello < /dev/null 2>&1")
        assert status == 126 and "is not the admin account" in out, (status, out)
        out = json.loads(machine.succeed("helios-session-left"))
        assert out["remaining"] is None, out

    with subtest("inside a sign-in: root helios-ctl and the time left"):
        machine.succeed("(python3 /etc/session-client.py stay > /tmp/stay.log 2>&1 &)")
        try:
            machine.wait_until_succeeds("grep -q '^admin ' /tmp/stay.log", timeout=60)
        except Exception:
            print(machine.succeed("cat /tmp/stay.log; journalctl -b --no-pager | grep -i 'cockpit\\|helios' | tail -20"))
            raise
        left = json.loads(machine.succeed("sed -n 's/^left //p' /tmp/stay.log"))
        assert left["maxMinutes"] == 2 and 90 <= left["remaining"] <= 120, left
        admin = json.loads(machine.succeed("sed -n 's/^admin //p' /tmp/stay.log"))
        assert admin["status"] == 0, admin
        ran = json.loads(admin["out"])
        assert ran == {"ok": True, "uid": 0, "args": "hello two words", "stdin": "from stdin", "generation": "1"}, ran

    with subtest("an active session is ended at the maximum"):
        machine.succeed("pgrep -x cockpit-session")
        machine.wait_until_succeeds("grep -q '^closed after' /tmp/stay.log", timeout=300)
        found = re.search(r"closed after (\d+)", machine.succeed("cat /tmp/stay.log"))
        assert found, "session end not logged"
        closed = int(found.group(1))
        # ended at the limit (2 min, minus the time to sign in), within a timer tick
        assert 80 <= closed <= 150, f"session ended after {closed} s"
        machine.wait_until_fails("pgrep -x cockpit-session", timeout=30)
        machine.succeed("journalctl -t helios-session-limit | grep -q 'ending admin session'")
        # An intended end, not a failure: the sign-in's unit isn't left failed and
        # systemd logs no failure for it (Log AI would report that as a crash)
        print(machine.succeed("journalctl -t helios-session-limit --no-pager"))
        failed = machine.succeed("systemctl list-units --all --state=failed --no-legend --plain 'cockpit-session@*'").strip()
        assert failed == "", f"cockpit-session unit left failed: {failed}"
        machine.fail("journalctl -b --no-pager | grep \"cockpit-session@.*Failed with result\"")

    with subtest("a fresh sign-in after the cutoff works and starts a new clock"):
        out = machine.succeed("python3 /etc/session-client.py")
        left = json.loads(out.split("left ", 1)[1].split("\n", 1)[0])
        assert 100 <= left["remaining"] <= 120, left

    with subtest("an update doesn't restart a request in flight, or the sign-in"):
        # switch-to-configuration used to stop the running helios-admin@ instance
        # (killing the request) and start it again with no connection, which
        # systemd 258 logs as "Failed at step SUCCESS spawning … Invalid argument"
        machine.succeed("(python3 /etc/session-client.py call slow > /tmp/slow.log 2>&1 &)")
        machine.wait_until_succeeds("systemctl list-units --no-legend --state=active 'helios-admin@*.service' | grep -q .", timeout=60)
        machine.succeed("/run/booted-system/specialisation/updated/bin/switch-to-configuration test")
        machine.wait_until_succeeds("grep -q '^admin ' /tmp/slow.log", timeout=120)
        admin = json.loads(machine.succeed("sed -n 's/^admin //p' /tmp/slow.log"))
        assert admin["status"] == 0, admin
        assert json.loads(admin["out"])["generation"] == "1", admin
        # the sign-in survived the update: helios-admin still answers it (a
        # restarted cockpit-session@ left the bridge orphaned, refused with 126)
        machine.wait_until_succeeds("grep -q '^again ' /tmp/slow.log", timeout=60)
        again = json.loads(machine.succeed("sed -n 's/^again //p' /tmp/slow.log"))
        assert again["status"] == 0, again
        # the next request runs the updated unit
        out = machine.succeed("python3 /etc/session-client.py")
        ran = json.loads(json.loads(out.split("admin ", 1)[1].split("\n", 1)[0])["out"])
        assert ran["uid"] == 0 and ran["generation"] == "2", ran

    with subtest("a caller that leaves before the answer isn't a service failure"):
        for _ in range(3):
            machine.succeed("su admin -c 'python3 /etc/gone-client.py'")
        machine.wait_until_succeeds("journalctl -b --no-pager | grep -q 'caller went away'", timeout=30)
        machine.wait_until_fails("systemctl list-units --no-legend --state=active 'helios-admin@*.service' | grep -q .", timeout=30)
        machine.fail("journalctl -b --no-pager -u 'helios-admin@*' | grep -E 'Failed with result|Traceback'")

    with subtest("no helios-admin@ or cockpit-session@ instance failed to spawn"):
        machine.fail("journalctl -b --no-pager | grep -E 'Got no socket|Failed at step .* spawning'")
        failed = machine.succeed("systemctl list-units --all --state=failed --no-legend --plain 'helios-admin@*'").strip()
        assert failed == "", f"helios-admin instance failed: {failed}"
        failed = machine.succeed("systemctl list-units --all --state=failed --no-legend --plain 'cockpit-session@*'").strip()
        assert failed == "", f"cockpit-session instance failed: {failed}"
  '';
}
