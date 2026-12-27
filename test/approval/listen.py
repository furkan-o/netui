#!/usr/bin/env python3
# listen.py <port>...        accept TCP on these ports (and answer)
# listen.py --connect ip p   print "open" or "refused-or-blocked"
import socket, sys, threading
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
