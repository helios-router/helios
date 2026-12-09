{ self }:
let
  common = import ./common.nix;
in {
  name = "helios-aethon";
  nodes = {
    # Provide the template router its expected WAN DHCP lease, entirely in the lab.
    isp = common.isp;
    router = { pkgs, lib, ... }: {
      imports = [ (common.router self) ];
      environment.systemPackages = [ pkgs.python3 pkgs.openssl pkgs.freeradius ];
      helios.radius = {
        enable = true;
        clients."10.99.0.2" = true;
        qualifiedDataVlans = [ 30 40 ];
        grants = {
          client-one = { mac = "02:00:00:00:00:01"; networks = { family = 30; iot = 40; }; };
          client-two = { mac = "02:00:00:00:00:02"; networks.iot = 40; };
        };
      };
      helios.state = lib.mkForce {
        devices = [
          { name = "one"; mac = "02:00:00:00:00:01"; vlan = "family"; ip = "10.30.0.20"; }
          { name = "two"; mac = "02:00:00:00:00:02"; vlan = "iot"; ip = "10.40.0.20"; }
        ];
      };
      # Credentials are generated in the VM, never put in the store.
      systemd.services.helios-radius.wantedBy = lib.mkForce [];
    };
    ap = common.vlanHost 99 {
      address = [ "10.99.0.2/24" ];
      networkConfig = { LinkLocalAddressing = "no"; };
    };
  };
  testScript = ''
    start_all()
    isp.wait_for_unit("internet.service")
    router.wait_for_unit("multi-user.target", timeout=180)
    ap.wait_until_succeeds("ip -4 addr show vlan99 | grep -F 10.99.0.2", timeout=120)
    router.wait_until_succeeds("ip -4 addr show mgmt | grep -F 10.99.0.1", timeout=120)
    router.succeed("python3 ${self}/tests/test_aethon.py -v")
    router.succeed("umask 077; cd /var/lib/helios/radius; openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=TestCA -addext 'basicConstraints=critical,CA:TRUE' -addext 'keyUsage=critical,keyCertSign,cRLSign' -addext 'subjectKeyIdentifier=hash' -keyout ca.key -out client-ca.pem")
    router.succeed("cd /var/lib/helios/radius; umask 077; openssl req -new -newkey rsa:2048 -nodes -subj /CN=radius.test -keyout server.key -out server.csr; printf 'subjectAltName=DNS:radius.test\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid,issuer\n' > server.ext; openssl x509 -req -in server.csr -CA client-ca.pem -CAkey ca.key -CAcreateserial -days 1 -extfile server.ext -out server.pem")
    for identity in ["client-one", "client-two", "unknown"]:
        router.succeed(f"cd /var/lib/helios/radius; umask 077; openssl req -new -newkey rsa:2048 -nodes -subj /CN={identity} -keyout {identity}.key -out {identity}.csr; printf 'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=clientAuth\nsubjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid,issuer\n' > client.ext; openssl x509 -req -in {identity}.csr -CA client-ca.pem -CAkey ca.key -CAcreateserial -days 1 -extfile client.ext -out {identity}.pem")
    secret = "a" * 64 # test fixture only
    router.succeed(f"umask 077; echo '{{\"10.99.0.2\":\"{secret}\"}}' > /var/lib/helios/radius/clients.json")
    # Transfer only fixture credentials via the test driver, not the production API.
    for filename in ["client-ca.pem", "client-one.pem", "client-one.key", "client-two.pem", "client-two.key", "unknown.pem", "unknown.key"]:
        data = router.succeed(f"base64 -w0 /var/lib/helios/radius/{filename}")
        ap.succeed(f"umask 077; echo {data} | base64 -d > /tmp/{filename}")
    ap.succeed(f"umask 077; echo {secret} > /tmp/radius-secret")
    def radius_ready():
        try:
            router.wait_until_succeeds("systemctl is-active --quiet helios-radius && ss -H -lun 'sport = :1812' | grep -F 10.99.0.1", timeout=30)
        except Exception:
            print(router.succeed("journalctl -u helios-radius --no-pager -n 80"))
            raise

    try:
        for identity in ["client-one", "client-two"]:
            router.succeed(f"helios-ctl radius-enroll {identity} < /var/lib/helios/radius/{identity}.pem")
        router.succeed("systemctl start helios-radius")
        radius_ready()
    except Exception:
        print(router.succeed("journalctl -u helios-radius --no-pager -n 80"))
        raise
    def authenticate(identity, expected):
        ap.succeed(f"python3 ${self}/tests/vm/radius-peer.py 10.99.0.1 /tmp/radius-secret /tmp/client-ca.pem /tmp/{identity}.pem /tmp/{identity}.key {expected}")
    authenticate("client-one", "30")
    authenticate("client-two", "40")
    authenticate("unknown", "reject")
    router.succeed("helios-ctl radius-revoke client-one")
    radius_ready()
    authenticate("client-one", "reject")
    authenticate("client-two", "40")
  '';
}
