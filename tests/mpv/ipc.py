"""One synchronous IINA-style property/command call against the actual mpv."""
import json
import socket
import sys

with socket.socket(socket.AF_UNIX) as client:
    client.settimeout(5)
    client.connect(sys.argv[1])
    client.sendall((json.dumps({"command": json.loads(sys.argv[2]), "request_id": 1}) + "\n").encode())
    for line in client.makefile("rb"):
        reply = json.loads(line)
        if reply.get("request_id") == 1:
            print(line.decode(), end="")
            break
