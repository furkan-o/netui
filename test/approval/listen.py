#!/usr/bin/env python3
# listen.py <port>...        accept TCP on these ports (and answer)
# listen.py --connect ip p   print "open" or "refused-or-blocked"
# listen.py --sink port file            append every UDP datagram's text to file
# listen.py --send ip port text [dev]   one UDP datagram, out of dev if given
import socket, sys, threading
if sys.argv[1] == "--sink":
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind(("", int(sys.argv[2])))
    while True:
        data, _ = s.recvfrom(2000)
        with open(sys.argv[3], "a") as f: f.write(data.decode(errors="replace") + "\n")
if sys.argv[1] == "--send":
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    if len(sys.argv) > 5: s.setsockopt(socket.SOL_SOCKET, socket.SO_BINDTODEVICE, sys.argv[5].encode())
    try: s.sendto(sys.argv[4].encode(), (sys.argv[2], int(sys.argv[3])))
    except OSError: pass
    sys.exit(0)
if sys.argv[1] == "--connect":
    s = socket.socket(); s.settimeout(1.5)
    try:
        s.connect((sys.argv[2], int(sys.argv[3]))); print("open")
    except Exception:
        print("refused-or-blocked")
    sys.exit(0)
def serve(port):
    s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    s.bind(("", port)); s.listen(16)
    while True:
        c, _ = s.accept(); c.close()
for p in sys.argv[1:]:
    threading.Thread(target=serve, args=(int(p),), daemon=True).start()
threading.Event().wait()
