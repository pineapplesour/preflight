#!/usr/bin/env python3
"""Allowlisted fetch relay for Preflight.

Cloudflare Workers egress gets a bot challenge from devpost.com, a 429 from
youtube.com watch pages, and shares an exhausted anonymous GitHub API quota.
This relay fetches only those hosts (GitHub: public /repos/ reads, no token), only with GET,
only for callers that present the shared token, with a small cache and a global
rate limit. It is not a general proxy.
"""
import json, os, re, subprocess, threading, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

TOKEN = os.environ["RELAY_TOKEN"]
PORT = int(os.environ.get("RELAY_PORT", "8897"))
ALLOW = re.compile(r"^(devpost\.com|[a-z0-9-]+\.devpost\.com|www\.youtube\.com|api\.github\.com)$")
GH_PATH = re.compile(r"^/repos/[\w.-]+/[\w.-]+(/(readme|commits|git/trees/[\w.%-]+))?$")
GH_ACCEPT = {"application/vnd.github+json", "application/vnd.github.raw"}
YT_PATH = re.compile(r"^/watch$")
MAX_BYTES = 1_500_000
CACHE_TTL = 600
RATE = 60  # requests per minute, all callers together
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"

_cache, _hits, _lock = {}, [], threading.Lock()


def allowed(u):
    p = urlparse(u)
    if p.scheme != "https" or not ALLOW.match(p.hostname or ""):
        return False
    if p.hostname == "www.youtube.com" and not YT_PATH.match(p.path):
        return False
    if p.hostname == "api.github.com" and not GH_PATH.match(p.path):
        return False
    return True


class H(BaseHTTPRequestHandler):
    def log_message(self, fmt, *a):
        pass

    def reply(self, code, body, ctype="application/json"):
        b = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(code)
        self.send_header("content-type", ctype)
        self.send_header("content-length", str(len(b)))
        self.end_headers()
        self.wfile.write(b)

    def do_GET(self):
        q = urlparse(self.path)
        if q.path == "/health":
            return self.reply(200, {"ok": True})
        if q.path != "/fetch":
            return self.reply(404, {"error": "not found"})
        if self.headers.get("x-relay-token") != TOKEN:
            return self.reply(401, {"error": "bad token"})
        qs = parse_qs(q.query)
        target = (qs.get("url") or [""])[0]
        accept = (qs.get("accept") or [""])[0]
        if not allowed(target):
            return self.reply(403, {"error": "host not allowed"})
        now = time.time()
        with _lock:
            c = _cache.get(target + "|" + accept)
            # GitHub facts change with every push; keep them for a minute only.
            if c and now - c[0] < (60 if "api.github.com" in target else CACHE_TTL):
                return self.reply(200, c[1])
            _hits[:] = [t for t in _hits if now - t < 60]
            if len(_hits) >= RATE:
                return self.reply(429, {"error": "relay rate limit"})
            _hits.append(now)
        # curl, not urllib: Devpost's bot protection challenges Python's TLS fingerprint.
        try:
            p = subprocess.run(
                ["curl", "-sS", "-L", "--max-redirs", "5", "--max-time", "12", "--proto", "=https",
                 "-A", UA, "-H", "accept-language: en-US,en;q=0.9",  # a custom Accept header trips Devpost's challenge
                 *(["-H", f"accept: {accept}", "-H", "x-github-api-version: 2022-11-28"] if "api.github.com" in target and accept in GH_ACCEPT else []),
                 "-w", "%{stderr}\n%{http_code} %{url_effective}\n%header{link}", target],
                capture_output=True, timeout=15)
            lines = p.stderr.decode(errors="replace").split("\n")
            code, _, final = lines[-2].partition(" ")
            body = {"status": int(code), "url": final or target, "link": lines[-1] or None,
                    "text": p.stdout[:MAX_BYTES].decode("utf-8", "replace")}
        except Exception as e:  # network error / timeout
            return self.reply(502, {"error": str(e)[:200]})
        if body["status"] == 200:
            with _lock:
                _cache[target + "|" + accept] = (now, body)
                if len(_cache) > 500:
                    for k in sorted(_cache, key=lambda k: _cache[k][0])[:100]:
                        _cache.pop(k, None)
        self.reply(200, body)


if __name__ == "__main__":
    ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
