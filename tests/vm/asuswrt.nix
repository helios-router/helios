{ pkgs, ... }:
let
  driver = ../../pkgs/ap-drivers/asuswrt.py;
  device = ../../tests/fixtures/asuswrt/device.json;
  nvram = pkgs.writeShellScriptBin "nvram" ''
    [ "$1" = get ] || exit 1
    case "$2" in
      productid) echo RT-AX88U ;;
      firmver) echo 3.0.0.4 ;;
      buildno) echo 388 ;;
      sw_mode) cat /run/ap-mode ;;
      wl_ifnames) echo 'eth6 eth7' ;;
    esac
  '';
in {
  name = "asuswrt-ap-discovery";
  nodes.router = { ... }: {
    environment.systemPackages = [ pkgs.openssh pkgs.python3 pkgs.jq ];
  };
  nodes.ap = { ... }: {
    services.openssh.enable = true;
    services.openssh.settings.PermitRootLogin = "prohibit-password";
    environment.systemPackages = [ nvram pkgs.bridge-utils ];
  };
  testScript = ''
    import json
    import shlex
    start_all()
    ap.wait_for_unit("sshd.service")
    router.wait_for_unit("multi-user.target")
    ap.succeed("echo 3 > /run/ap-mode")
    router.succeed('ssh-keygen -q -N "" -t ed25519 -f /tmp/client')
    public = router.succeed("cat /tmp/client.pub").strip()
    ap.succeed("install -dm700 /root/.ssh && echo " + shlex.quote(public) + " > /root/.ssh/authorized_keys")
    address = router.succeed("getent ahostsv4 ap | awk 'NR==1 {print $1}'").strip()
    hostkey = ap.succeed("cut -d' ' -f1,2 /etc/ssh/ssh_host_ed25519_key.pub").strip()
    pin = ap.succeed("ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub | cut -d' ' -f2").strip()
    entry = json.loads(router.succeed("cat ${device}"))
    entry.update(ssh=dict(host=address, user="root", port=22), hostKey=pin)
    router.succeed("echo " + shlex.quote(json.dumps(entry)) + " > /tmp/device")
    router.succeed("echo " + shlex.quote(address + " " + hostkey) + " > /tmp/known")
    cli = "python3 ${driver} /tmp/device"
    read = cli + " --read-only --identity /tmp/client --known-hosts /tmp/known > /tmp/observed"
    with subtest("Pinned discovery and offline preview"):
        router.succeed(read)
        result = json.loads(router.succeed(cli + " /tmp/observed"))
        assert result["model"] == "RT-AX88U"
        assert not result["applySupported"]
        assert any(c["key"] == "wl0.1_closed" for c in result["changes"])
    with subtest("Router mode refused"):
        ap.succeed("echo 1 > /run/ap-mode")
        router.succeed(read)
        router.fail(cli + " /tmp/observed")
    with subtest("Changed AP host key refused on reconnect"):
        ap.succeed("rm /etc/ssh/ssh_host_ed25519_key{,.pub} && systemctl restart sshd")
        ap.wait_for_open_port(22)
        router.fail(read)
  '';
}
