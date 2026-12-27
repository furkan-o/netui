#!/usr/bin/env python3
# A tiny multicast DNS responder and querier for scripts/test-discovery.sh.
#
#   mdns.py serve <ip> <type> [<type> ...]   answer PTR questions for these
#                                            service types (one instance each)
#   mdns.py ask <type>                       ask once, print the instance
#                                            names that answer within 3 s
import socket, struct, sys, time

GROUP, PORT = "224.0.0.251", 5353

def name(n):
    out = b""
    for label in n.rstrip(".").split("."):
        out += bytes([len(label)]) + label.encode()
    return out + b"\0"

def read_name(buf, i):
    labels, jumped, end = [], False, None
    while True:
        n = buf[i]
        if n == 0:
            i += 1
            break
        if n & 0xC0 == 0xC0:
            if not jumped: end = i + 2
            i, jumped = ((n & 0x3F) << 8) | buf[i + 1], True
            continue
        labels.append(buf[i + 1:i + 1 + n].decode(errors="replace"))
        i += 1 + n
    return ".".join(labels) + ".", (end if jumped else i)

def records(buf):
    """(questions, answers): names and types, PTR answers with their target."""
    _, flags, qd, an, ns, ar = struct.unpack("!6H", buf[:12])
    i, qs, ans = 12, [], []
    for _ in range(qd):
        n, i = read_name(buf, i)
        t, _ = struct.unpack("!2H", buf[i:i + 4]); i += 4
        qs.append((n, t))
    for _ in range(an + ns + ar):
        n, i = read_name(buf, i)
        t, _, _, l = struct.unpack("!2HIH", buf[i:i + 10]); i += 10
        target = read_name(buf, i)[0] if t == 12 else None
        ans.append((n, t, target)); i += l
    return flags, qs, ans

def rr(n, t, data, ttl=120, flush=False):
    return name(n) + struct.pack("!2HIH", t, (0x8001 if flush else 1), ttl, len(data)) + data

def sock(ip=None):
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind(("", PORT))
    mreq = socket.inet_aton(GROUP) + socket.inet_aton(ip or "0.0.0.0")
    s.setsockopt(socket.IPPROTO_IP, socket.IP_ADD_MEMBERSHIP, mreq)
    s.setsockopt(socket.IPPROTO_IP, socket.IP_MULTICAST_TTL, 255)
    return s

def serve(ip, types):
    s = sock(ip)
    host = "testhost.local."
    print("ready", flush=True)
    while True:
        buf, _ = s.recvfrom(9000)
        try: flags, qs, _ = records(buf)
        except Exception: continue
        if flags & 0x8000: continue  # a response
        for qn, qt in qs:
            for t in types:
                svc = f"{t}.local."
                if qn.lower() != svc.lower() or qt not in (12, 255): continue
                inst = f"Test Device.{svc}"
                body = rr(svc, 12, name(inst))
                extra = (rr(inst, 33, struct.pack("!3H", 0, 0, 631) + name(host), flush=True)
                         + rr(inst, 16, b"\x05txt=1", flush=True)
                         + rr(host, 1, socket.inet_aton(ip), flush=True))
                pkt = struct.pack("!6H", 0, 0x8400, 0, 1, 0, 3) + body + extra
                s.sendto(pkt, (GROUP, PORT))

def ask(t):
    s = sock()
    svc = f"{t}.local."
    q = struct.pack("!6H", 0, 0, 1, 0, 0, 0) + name(svc) + struct.pack("!2H", 12, 1)
    found, end = set(), time.time() + 3
    s.sendto(q, (GROUP, PORT))
    s.settimeout(0.3)
    resent = False
    while time.time() < end:
        if not resent and time.time() > end - 2:
            s.sendto(q, (GROUP, PORT)); resent = True
        try: buf, _ = s.recvfrom(9000)
        except socket.timeout: continue
        try: flags, _, ans = records(buf)
        except Exception: continue
        if not flags & 0x8000: continue
        for n, rt, target in ans:
            if rt == 12 and n.lower() == svc.lower(): found.add(target)
    print(",".join(sorted(found)))

if __name__ == "__main__":
    if sys.argv[1] == "serve": serve(sys.argv[2], sys.argv[3:])
    else: ask(sys.argv[2])
