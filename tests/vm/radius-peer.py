"""Simulated NAS + EAP-TLS station, using actual RADIUS packets in the VM."""
import hashlib
import hmac
import os
import socket
import ssl
import struct
import sys

address, secret_file, ca, cert, key, expected = sys.argv[1:]
with open(secret_file, "rb") as f:
    secret = f.read().strip()


def attr(kind, value):
    return bytes([kind, len(value) + 2]) + value


def attributes(body):
    result = {}
    while body:
        kind, size = body[:2]
        assert 2 <= size <= len(body)
        result.setdefault(kind, []).append(body[2:size])
        body = body[size:]
    return result


def eap(ident, data):
    return struct.pack("!BBH", 2, ident, len(data) + 4) + data


state = []
sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
sock.settimeout(5)
sock.connect((address, 1812))


def exchange(message, index):
    global state
    auth = os.urandom(16)
    # Deliberately request trusted VLAN and spoof a station MAC; server must ignore both.
    body = attr(1, b"untrusted-outer-name") + attr(31, b"00-00-00-00-00-03") + attr(81, b"20")
    body += b"".join(attr(24, x) for x in state)
    body += b"".join(attr(79, message[i:i+253]) for i in range(0, len(message), 253))
    body += attr(80, bytes(16))
    header = struct.pack("!BBH", 1, index, 20 + len(body))
    packet = header + auth + body
    packet = packet[:-16] + hmac.digest(secret, packet, "md5")
    sock.send(packet)
    reply = sock.recv(4096)
    code, rid, length = struct.unpack("!BBH", reply[:4])
    assert rid == index and length == len(reply)
    assert hmac.compare_digest(reply[4:20], hashlib.md5(reply[:4] + auth + reply[20:] + secret).digest())
    attrs = attributes(reply[20:])
    state = attrs.get(24, [])
    return code, attrs


context = ssl.create_default_context(cafile=ca)
context.minimum_version = context.maximum_version = ssl.TLSVersion.TLSv1_2
context.load_cert_chain(cert, key)
incoming, outgoing = ssl.MemoryBIO(), ssl.MemoryBIO()
tls = context.wrap_bio(incoming, outgoing, server_hostname="radius.test")
message = eap(0, b"\x01untrusted-outer-name")
pending = b""
server_fragments = b""
for index in range(1, 100):
    code, attrs = exchange(message, index)
    if code == 2:
        assert expected != "reject", "unexpected Access-Accept"
        # RADIUS tunnel attributes may include a leading tag (zero).
        assert attrs[81][0].lstrip(b"\0") == expected.encode(), attrs[81]
        assert int.from_bytes(attrs[64][0], "big") == 13
        assert int.from_bytes(attrs[65][0], "big") == 6
        break
    if code == 3:
        assert expected == "reject", "unexpected Access-Reject"
        break
    assert code == 11
    challenge = b"".join(attrs[79])
    assert challenge[0] == 1 and challenge[4] == 13, challenge
    ident, flags = challenge[1], challenge[5]
    payload = challenge[6:]
    if flags & 0x80:
        payload = payload[4:]
    server_fragments += payload
    if flags & 0x40:
        message = eap(ident, b"\x0d\0")
        continue
    if server_fragments:
        incoming.write(server_fragments)
        server_fragments = b""
    if not pending:
        try:
            tls.do_handshake()
        except ssl.SSLWantReadError:
            # Handshake needs more data from the server.
            pass
        except ssl.SSLError:
            assert expected == "reject"
        pending = outgoing.read()
        total = len(pending)
        first = True
    chunk, pending = pending[:900], pending[900:]
    if pending and first:
        data = bytes([13, 0xc0]) + struct.pack("!I", total) + chunk
    else:
        data = bytes([13, 0x40 if pending else 0]) + chunk
    first = False
    message = eap(ident, data)
else:
    raise AssertionError("EAP exchange did not finish")
