#!/usr/bin/env python3
"""Open the reader in headless Chrome and assert it boots."""

import base64
import json
import os
import re
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parents[1]
INCLUDE = re.compile(r"<\?!=\s*include\('([^']+)'\);\s*\?>")

BOOT_EXPR = """
(() => {
  const title = document.getElementById('startup-title');
  const modal = document.getElementById('folder-modal');
  const fab = document.getElementById('menu-fab');
  const log = document.getElementById('boot-log');
  return {
    title: title ? title.textContent : null,
    modalOpen: !!(modal && modal.classList.contains('open')),
    hasFab: !!fab,
    bootLog: log ? log.textContent : ''
  };
})()
"""


def assert_serves_index():
    source = (ROOT / "src" / "code.gs").read_text(encoding="utf-8")
    match = re.search(r"function doGet\s*\([^)]*\)\s*\{", source)
    if not match:
        raise SystemExit("code.gs has no doGet")
    rest = source[match.end() :]
    next_fn = re.search(r"\nfunction ", rest)
    body = rest if next_fn is None else rest[: next_fn.start()]
    loaders = (
        "createHtmlOutputFromFile('index')",
        'createHtmlOutputFromFile("index")',
        "createTemplateFromFile('index')",
        'createTemplateFromFile("index")',
    )
    if not any(loader in body for loader in loaders):
        raise SystemExit("doGet does not load the index HTML file")


def assemble_index():
    """Expand Apps Script include() calls the way doGet's template does."""

    def replace(match):
        name = match.group(1)
        path = ROOT / "src" / f"{name}.html"
        if not path.is_file():
            raise SystemExit(f"src/index.html includes missing file {path.name}")
        return path.read_text(encoding="utf-8")

    page = (ROOT / "src" / "index.html").read_text(encoding="utf-8")
    rendered = INCLUDE.sub(replace, page)
    if "<?" in rendered:
        raise SystemExit("index.html has an Apps Script tag the smoke test did not expand")
    return rendered.encode("utf-8")


class QuietHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def do_GET(self):
        path, _, query = self.path.partition("?")
        if path in ("/", "/index.html"):
            body = assemble_index()
            if "hang-persist=1" in query:
                # A storage request that never settles. Boot must continue without it.
                inject = b"""<head>
<script>
navigator.storage.persist = function () { return new Promise(function () {}); };
</script>
"""
                body = body.replace(b"<head>", inject, 1)
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()

    def log_message(self, format, *args):
        return


def free_port():
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def recv_exact(sock, count):
    buf = b""
    while len(buf) < count:
        chunk = sock.recv(count - len(buf))
        if not chunk:
            raise EOFError("chrome debugger closed the connection")
        buf += chunk
    return buf


def ws_connect(ws_url):
    parsed = urlparse(ws_url)
    sock = socket.create_connection((parsed.hostname, parsed.port))
    key = base64.b64encode(os.urandom(16)).decode()
    request = (
        f"GET {parsed.path} HTTP/1.1\r\n"
        f"Host: {parsed.hostname}:{parsed.port}\r\n"
        "Upgrade: websocket\r\n"
        "Connection: Upgrade\r\n"
        f"Origin: http://{parsed.hostname}:{parsed.port}\r\n"
        f"Sec-WebSocket-Key: {key}\r\n"
        "Sec-WebSocket-Version: 13\r\n\r\n"
    )
    sock.sendall(request.encode())
    buf = b""
    while b"\r\n\r\n" not in buf:
        buf += sock.recv(4096)
    status = buf.split(b"\r\n", 1)[0]
    if b" 101 " not in status:
        raise SystemExit(f"debugger handshake failed: {status.decode()}")
    return sock


def ws_send(sock, text):
    data = text.encode()
    mask = os.urandom(4)
    header = bytearray([0x81])
    length = len(data)
    if length < 126:
        header.append(0x80 | length)
    elif length < 65536:
        header.append(0x80 | 126)
        header.extend(struct.pack(">H", length))
    else:
        header.append(0x80 | 127)
        header.extend(struct.pack(">Q", length))
    header.extend(mask)
    masked = bytes(byte ^ mask[index % 4] for index, byte in enumerate(data))
    sock.sendall(header + masked)


def ws_recv(sock):
    first, second = recv_exact(sock, 2)
    opcode = first & 0x0F
    length = second & 0x7F
    if length == 126:
        length = struct.unpack(">H", recv_exact(sock, 2))[0]
    elif length == 127:
        length = struct.unpack(">Q", recv_exact(sock, 8))[0]
    if second & 0x80:
        mask = recv_exact(sock, 4)
        data = bytes(byte ^ mask[index % 4] for index, byte in enumerate(recv_exact(sock, length)))
    else:
        data = recv_exact(sock, length)
    if opcode == 8:
        raise EOFError("chrome debugger closed the connection")
    if opcode == 9:
        return ws_recv(sock)
    return data.decode()


def cdp(sock, message_id, method, params=None):
    payload = {"id": message_id, "method": method}
    if params:
        payload["params"] = params
    ws_send(sock, json.dumps(payload))
    while True:
        message = json.loads(ws_recv(sock))
        if message.get("id") == message_id:
            if "error" in message:
                raise SystemExit(f"{method} failed: {message['error']}")
            return message.get("result", {})


def wait_for_json(url, timeout):
    deadline = time.time() + timeout
    last_error = None
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=1) as response:
                return json.load(response)
        except (OSError, json.JSONDecodeError) as err:
            last_error = err
            time.sleep(0.1)
    raise SystemExit(f"chrome debugger did not start: {last_error}")


def boot_state(page_url):
    debug_port = free_port()
    with tempfile.TemporaryDirectory(
        prefix="gdrive-webreader-chrome-", ignore_cleanup_errors=True
    ) as profile:
        chrome = subprocess.Popen(
            [
                "google-chrome",
                "--headless=new",
                "--disable-gpu",
                "--no-sandbox",
                "--disable-dev-shm-usage",
                f"--user-data-dir={profile}",
                f"--remote-debugging-port={debug_port}",
                "--remote-allow-origins=*",
                "about:blank",
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        try:
            targets = wait_for_json(f"http://127.0.0.1:{debug_port}/json/list", 10)
            page = next(target for target in targets if target.get("type") == "page")
            sock = ws_connect(page["webSocketDebuggerUrl"])
            try:
                cdp(sock, 1, "Page.enable")
                cdp(sock, 2, "Page.navigate", {"url": page_url})
                deadline = time.time() + 20
                state = None
                message_id = 3
                while time.time() < deadline:
                    result = cdp(
                        sock,
                        message_id,
                        "Runtime.evaluate",
                        {"expression": BOOT_EXPR, "returnByValue": True},
                    )
                    message_id += 1
                    state = result.get("result", {}).get("value")
                    if state and (
                        state.get("title") == "Welcome to Drive Web Reader" or state.get("title") == "Startup Error"
                    ):
                        return state
                    time.sleep(0.25)
                return state
            finally:
                sock.close()
        finally:
            chrome.terminate()
            try:
                chrome.wait(timeout=5)
            except subprocess.TimeoutExpired:
                chrome.kill()


def assert_booted(state, label):
    errors = []
    if not state:
        errors.append(f"{label}: page did not report a startup state")
        return errors
    if state.get("title") != "Welcome to Drive Web Reader":
        errors.append(f"{label}: startup title is {state.get('title')!r}")
    if not state.get("modalOpen"):
        errors.append(f"{label}: folder modal did not open")
    if not state.get("hasFab"):
        errors.append(f"{label}: menu button is missing")
    log = state.get("bootLog") or ""
    if "Local database is open." not in log:
        errors.append(f"{label}: boot log did not open the database:\n{log}")
    if "Opening the folder picker." not in log:
        errors.append(f"{label}: boot log did not reach the folder picker:\n{log}")
    return errors


def main():
    assert_serves_index()
    port = free_port()
    server = ThreadingHTTPServer(("127.0.0.1", port), QuietHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        state = boot_state(f"http://127.0.0.1:{port}/index.html")
        hung = boot_state(f"http://127.0.0.1:{port}/index.html?hang-persist=1")
    finally:
        server.shutdown()

    errors = assert_booted(state, "boot")
    errors.extend(assert_booted(hung, "hanging storage request"))
    hung_log = (hung or {}).get("bootLog") or ""
    if "Browser did not answer the storage request; continuing." not in hung_log:
        errors.append("hanging storage request: boot log did not record the timeout:\n" + hung_log)
    if errors:
        print("\n".join(errors), file=sys.stderr)
        raise SystemExit(1)
    print("smoke: reader opened and showed the library folder picker")
    print("smoke: boot continued when the browser storage request never answered")


if __name__ == "__main__":
    main()
